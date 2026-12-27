import CryptoKit
import os
import AVFoundation
import Capacitor
import MediaPlayer
import Security
import SaviTranscription

class SaviBridge: CAPBridgeViewController {
  override func capacitorDidLoad() {
    bridge?.registerPluginInstance(SaviCredentials())
    bridge?.registerPluginInstance(SaviPlayback())
    bridge?.registerPluginInstance(SaviMedia())
    bridge?.registerPluginInstance(SaviSpeech())
    bridge?.registerPluginInstance(SaviLocalTranscription())
    bridge?.registerPluginInstance(SaviCapture())
    // Native AVPlayer owns audio in the foreground and background.
    try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
    try? AVAudioSession.sharedInstance().setActive(true)
  }
}
@objc(SaviLocalTranscription) public class SaviLocalTranscription: CAPPlugin, CAPBridgedPlugin {
  public let identifier = "SaviLocalTranscription"
  public let jsName = "SaviTranscription"
  public let pluginMethods: [CAPPluginMethod] = ["transcribe", "cancel", "verifyModel", "ensureCapacity"].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }
  private var running: TranscriptionCancellation?
  public override func load() {
    NotificationCenter.default.addObserver(self, selector: #selector(pauseTranscription), name: UIApplication.didEnterBackgroundNotification, object: nil)
  }
  @objc private func pauseTranscription() { running?.cancel() }
  deinit { NotificationCenter.default.removeObserver(self) }
  private func local(_ raw: String?) -> URL? {
    guard let raw, let url = URL(string: raw), url.isFileURL else { return nil }
    let path = url.resolvingSymlinksInPath().standardizedFileURL.path
    let root = URL(fileURLWithPath: NSHomeDirectory()).resolvingSymlinksInPath().standardizedFileURL.path + "/"
    return path.hasPrefix(root) ? URL(fileURLWithPath: path) : nil
  }
  private func availableTranscriptionMemory() -> UInt64 {
    #if targetEnvironment(simulator)
    // Simulator processes have no iOS jetsam budget: os_proc_available_memory()
    // returns zero. Count free + reclaimable inactive host pages, not total RAM.
    var stats = vm_statistics64_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<vm_statistics64_data_t>.size / MemoryLayout<integer_t>.size)
    let result = withUnsafeMutablePointer(to: &stats) { pointer in
      pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
        host_statistics64(mach_host_self(), HOST_VM_INFO64, $0, &count)
      }
    }
    guard result == KERN_SUCCESS else { return 0 }
    return (UInt64(stats.free_count) + UInt64(stats.inactive_count)) * UInt64(vm_page_size)
    #else
    return UInt64(os_proc_available_memory())
    #endif
  }
  private func capacity(_ modelId: String, download: Bool) throws {
    let root = URL(fileURLWithPath: NSHomeDirectory())
    let values = try root.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
    let disk = UInt64(max(0, values.volumeAvailableCapacityForImportantUsage ?? 0))
    try ModelVerification.requireCapacity(modelId, memory: availableTranscriptionMemory(), disk: disk, download: download)
  }
  @objc func ensureCapacity(_ call: CAPPluginCall) {
    do { try capacity(call.getString("modelId") ?? "native-tiny", download: call.getBool("download") ?? false); call.resolve() }
    catch { call.reject(error.localizedDescription) }
  }
  @objc func transcribe(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      guard self.running == nil else { call.reject("A transcription is already running"); return }
      guard let model = self.local(call.getString("modelUrl")), let audio = self.local(call.getString("audioUrl")),
            let lang = call.getString("lang"), lang.range(of: "^[a-z]{2,3}$", options: .regularExpression) != nil
      else { call.reject("Choose valid downloaded audio, model and language"); return }
      let modelId = call.getString("modelId") ?? "native-tiny"
      do { try self.capacity(modelId, download: false) } catch { call.reject(error.localizedDescription); return }
      let token = TranscriptionCancellation(); self.running = token
      DispatchQueue.global(qos: .userInitiated).async {
        do {
          guard try ModelVerification.valid(model, modelId: modelId) else { throw TranscriptionFailure.invalidModel }
          let segments = try LocalTranscription.transcribe(model: model.path, wav: audio, language: lang, cancellation: token)
          call.resolve(["segments": segments.map { ["text": $0.text, "startMs": $0.startMs, "endMs": $0.endMs] as [String: Any] }])
        } catch { call.reject(token.isCancelled ? "Transcription cancelled" : "Local transcription failed. Check the audio and downloaded model.") }
        DispatchQueue.main.async { self.running = nil }
      }
    }
  }
  @objc func verifyModel(_ call: CAPPluginCall) {
    guard let model = local(call.getString("modelUrl")) else { call.resolve(["valid": false]); return }
    let modelId = call.getString("modelId") ?? "native-tiny"
    DispatchQueue.global(qos: .utility).async {
      var modelFile = model
      var values = URLResourceValues(); values.isExcludedFromBackup = true
      try? modelFile.setResourceValues(values)
      call.resolve(["valid": (try? ModelVerification.valid(model, modelId: modelId)) ?? false])
    }
  }
  @objc func cancel(_ call: CAPPluginCall) { DispatchQueue.main.async { self.running?.cancel(); call.resolve() } }
}
@objc(SaviCredentials) public class SaviCredentials: CAPPlugin, CAPBridgedPlugin {
  public let identifier = "SaviCredentials"
  public let jsName = "SaviCredentials"
  public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
  ]
  private func query(_ key: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "com.savilanguages.mobile.session", kSecAttrAccount as String: key,
    ]
  }
  @objc func get(_ call: CAPPluginCall) {
    guard let key = call.getString("key") else {
      call.reject("Missing key")
      return
    }
    var q = query(key)
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    let status = SecItemCopyMatching(q as CFDictionary, &result)
    if status == errSecItemNotFound {
      call.resolve(["value": NSNull()])
      return
    }
    guard status == errSecSuccess, let data = result as? Data,
      let value = String(data: data, encoding: .utf8)
    else {
      call.reject("Secure session could not be read")
      return
    }
    call.resolve(["value": value])
  }
  @objc func set(_ call: CAPPluginCall) {
    guard let key = call.getString("key"), let value = call.getString("value") else {
      call.reject("Missing value")
      return
    }
    let q = query(key)
    let data = Data(value.utf8)
    var status = SecItemUpdate(q as CFDictionary, [kSecValueData as String: data] as CFDictionary)
    if status == errSecItemNotFound {
      var insert = q
      insert[kSecValueData as String] = data
      insert[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
      status = SecItemAdd(insert as CFDictionary, nil)
    }
    guard status == errSecSuccess else {
      call.reject("Secure session could not be saved (OSStatus \(status))")
      return
    }
    call.resolve()
  }
  @objc func remove(_ call: CAPPluginCall) {
    guard let key = call.getString("key") else {
      call.reject("Missing key")
      return
    }
    let status = SecItemDelete(query(key) as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      call.reject("Secure session could not be removed")
      return
    }
    call.resolve()
  }
}

@objc(SaviPlayback) public class SaviPlayback: CAPPlugin, CAPBridgedPlugin {
  public let identifier = "SaviPlayback"
  public let jsName = "SaviPlayback"
  public let pluginMethods: [CAPPluginMethod] = [
    "load", "play", "pause", "seek", "rate", "stop", "boundary", "sleep", "info", "next", "previous",
    "status", "stopCurrent",
  ]
  .map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }
  private var player: AVPlayer?
  private var id = ""
  private var tick: Any?
  private var observation: NSKeyValueObservation?
  private var ended = false
  private var speed: Float = 1
  private var ready = false
  private var sleepWork: DispatchWorkItem?
  private static weak var active:SaviPlayback?
  static func pauseForSpeech(){active?.player?.pause();active?.publish()}
  private var title="Soak"
  private var artist="Soak"
  private var lineStarts:[Double]=[]
  public override func load() {
    NotificationCenter.default.addObserver(
      self, selector: #selector(interrupted), name: AVAudioSession.interruptionNotification,
      object: nil)
    NotificationCenter.default.addObserver(
      self, selector: #selector(routeChanged), name: AVAudioSession.routeChangeNotification,
      object: nil)
    NotificationCenter.default.addObserver(
      self, selector: #selector(didEnd), name: .AVPlayerItemDidPlayToEndTime, object: nil)
    let remote=MPRemoteCommandCenter.shared()
    remote.changePlaybackPositionCommand.addTarget { [weak self] event in
      guard let self,let event=event as? MPChangePlaybackPositionCommandEvent,self.ready else {return .commandFailed}
      self.seekPosition(event.positionTime);return .success
    }
    remote.nextTrackCommand.addTarget { [weak self] _ in self?.navigate(true);return .success }
    remote.previousTrackCommand.addTarget { [weak self] _ in self?.navigate(false);return .success }
    remote.skipForwardCommand.preferredIntervals=[10]
    remote.skipBackwardCommand.preferredIntervals=[10]
    remote.skipForwardCommand.addTarget { [weak self] event in
      guard let self,let event=event as? MPSkipIntervalCommandEvent else {return .commandFailed}
      self.seekPosition((self.player?.currentTime().seconds ?? 0)+event.interval);return .success
    }
    remote.skipBackwardCommand.addTarget { [weak self] event in
      guard let self,let event=event as? MPSkipIntervalCommandEvent else {return .commandFailed}
      self.seekPosition((self.player?.currentTime().seconds ?? 0)-event.interval);return .success
    }
    remote.togglePlayPauseCommand.addTarget { [weak self] _ in
      guard let self,self.ready else {return .commandFailed}
      if (self.player?.rate ?? 0)>0 {self.player?.pause()} else {do {try SaviCapture.beforePlayback()} catch {return .commandFailed};self.player?.rate=self.speed}
      self.publish();return .success
    }
    MPRemoteCommandCenter.shared().playCommand.addTarget { [weak self] _ in
      do {try SaviCapture.beforePlayback()} catch {return .commandFailed}
      self?.player?.rate = self?.speed ?? 1
      self?.publish()
      return .success
    }
    MPRemoteCommandCenter.shared().pauseCommand.addTarget { [weak self] _ in
      self?.player?.pause()
      self?.publish()
      return .success
    }
  }
  @objc private func interrupted(_ notification: Notification) {
    if let type = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
      type == AVAudioSession.InterruptionType.began.rawValue
    {
      player?.pause()
      publish()
    }
  }
  @objc private func routeChanged(_ notification: Notification) {
    if let reason = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
      reason == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue
    {
      player?.pause()
      publish()
    }
  }
  @objc private func didEnd(_ notification: Notification) {
    guard let item = notification.object as? AVPlayerItem, item === player?.currentItem else {
      return
    }
    ended = true
    publish()
  }
  @objc func status(_ call: CAPPluginCall) {
    DispatchQueue.main.async { [self] in
      guard player != nil, call.getString("id") == id else {
        call.reject("Native playback is not available", "PLAYER_UNAVAILABLE")
        return
      }
      call.resolve(snapshot())
    }
  }
  private func snapshot() -> [String: Any] {
    let pos = player?.currentTime().seconds ?? 0
    let duration = player?.currentItem?.duration.seconds ?? 0
    return [
      "id": id, "position": pos.isFinite ? pos : 0, "duration": duration.isFinite ? duration : 0,
      "playing": (player?.rate ?? 0) > 0, "ended": ended, "ready": ready,
    ]
  }
  private func publish(_ error: String? = nil) {
    var data = snapshot()
    if let error = error { data["error"] = error }
    notifyListeners("state", data: data)
    MPNowPlayingInfoCenter.default().nowPlayingInfo = [
      MPMediaItemPropertyTitle: title,
      MPMediaItemPropertyArtist: artist,
      MPNowPlayingInfoPropertyElapsedPlaybackTime: data["position"] ?? 0,
      MPMediaItemPropertyPlaybackDuration: data["duration"] ?? 0,
      MPNowPlayingInfoPropertyPlaybackRate: player?.rate ?? 0,
    ]
  }
  private func clear() {
    sleepWork?.cancel()
    sleepWork = nil
    if let tick = tick { player?.removeTimeObserver(tick) }
    tick = nil
    observation = nil
    player?.pause()
    player = nil
    ready = false
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
  }
  @objc func load(_ call: CAPPluginCall) {
    DispatchQueue.main.async { [self] in
      guard let next = call.getString("id"), let raw = call.getString("url"),
        let input = URL(string: raw)
      else {
        call.reject("Invalid recording")
        return
      }
      let url: URL
      if let r = raw.range(of: "/_capacitor_file_") {
        url = URL(fileURLWithPath: String(raw[r.upperBound...]).removingPercentEncoding ?? "")
      } else if input.isFileURL {
        url = input
      } else if input.path == "/qa-audio.m4a",
        let bundled = Bundle.main.url(
          forResource: "qa-audio", withExtension: "m4a", subdirectory: "public")
      {
        url = bundled
      } else {
        call.reject("Download this recording before playback")
        return
      }
      let path = url.standardizedFileURL.path
      guard path.hasPrefix(NSHomeDirectory() + "/") || path.hasPrefix(Bundle.main.bundlePath + "/")
      else {
        call.reject("Recording is outside this app")
        return
      }
      clear()
      id = next
      title="Soak";artist="Soak";lineStarts=[]
      ended = false
      let item = AVPlayerItem(url: url)
      if let end = call.getDouble("endMs") {
        item.forwardPlaybackEndTime = CMTime(seconds: end / 1000, preferredTimescale: 1000)
      }
      let p = AVPlayer(playerItem: item)
      player = p
      Self.active=self
      let start = call.getDouble("startMs") ?? 0
      observation = item.observe(\.status, options: [.new]) { [weak self] item, _ in
        DispatchQueue.main.async {
          guard let self = self, self.player?.currentItem === item else { return }
          if item.status == .readyToPlay {
            p.seek(
              to: CMTime(seconds: start / 1000, preferredTimescale: 1000), toleranceBefore: .zero,
              toleranceAfter: .zero
            ) { _ in
              guard self.player?.currentItem === item else { return }
              self.ready = true
              self.publish()
            }
          } else if item.status == .failed {
            self.publish("Recording could not be decoded")
          }
        }
      }
      tick = p.addPeriodicTimeObserver(
        forInterval: CMTime(seconds: 0.1, preferredTimescale: 1000), queue: .main
      ) { [weak self] _ in self?.publish() }
      call.resolve()
    }
  }
  private func run(
    _ call: CAPPluginCall,
    requirePlayer: Bool = false,
    _ action: @escaping () throws -> Void
  ) {
    DispatchQueue.main.async {
      if requirePlayer && (self.player == nil || call.getString("id") != self.id) {
        call.reject("Native playback is not available", "PLAYER_UNAVAILABLE")
        return
      }
      guard call.getString("id") == self.id else {
        call.resolve()
        return
      }
      do { try action() } catch { call.reject(error.localizedDescription); return }
      self.publish()
      call.resolve()
    }
  }
  private func seekPosition(_ seconds:Double) {
    guard ready,seconds.isFinite else {return}
    let duration=player?.currentItem?.duration.seconds ?? seconds
    let target=duration.isFinite ? min(duration,max(0,seconds)) : max(0,seconds)
    ended=false
    player?.seek(to:CMTime(seconds:target,preferredTimescale:1000),toleranceBefore:.zero,toleranceAfter:.zero)
  }
  private func navigate(_ next:Bool) {
    guard ready,let position=player?.currentTime().seconds,position.isFinite else {return}
    let ms=position*1000
    if next {if let target=lineStarts.first(where:{$0>ms}) {seekPosition(target/1000)}}
    else if let index=lineStarts.lastIndex(where:{$0<ms}) {
      let target=ms-lineStarts[index]<=800 && index>0 ? lineStarts[index-1] : lineStarts[index]
      seekPosition(target/1000)
    }
  }
  @objc func info(_ call:CAPPluginCall) {
    run(call) {
      self.title=call.getString("title") ?? "Soak"
      let show=call.getString("artist") ?? ""
      self.artist=show.isEmpty ? "Soak" : show
      self.lineStarts=Array(Set((call.getArray("lineStartsMs",Double.self) ?? []).prefix(10000).filter {$0.isFinite && $0>=0})).sorted()
    }
  }
  @objc func next(_ call:CAPPluginCall) {run(call){self.navigate(true)}}
  @objc func previous(_ call:CAPPluginCall) {run(call){self.navigate(false)}}
  @objc func play(_ call: CAPPluginCall) {
    run(call, requirePlayer: true) {
      try SaviCapture.beforePlayback()
      try? AVAudioSession.sharedInstance().setActive(true)
      self.ended = false
      self.player?.rate = self.speed
    }
  }
  @objc func pause(_ call: CAPPluginCall) { run(call) { self.player?.pause() } }
  @objc func seek(_ call: CAPPluginCall) {
    run(call) {
      self.ended = false
      self.player?.seek(
        to: CMTime(seconds: max(0, call.getDouble("position") ?? 0), preferredTimescale: 1000),
        toleranceBefore: .zero, toleranceAfter: .zero)
    }
  }
  @objc func rate(_ call: CAPPluginCall) {
    run(call) {
      self.speed = Float(min(2, max(0.25, call.getDouble("value") ?? 1)))
      if (self.player?.rate ?? 0) > 0 { self.player?.rate = self.speed }
    }
  }
  @objc func boundary(_ call: CAPPluginCall) {
    run(call) {
      let end = call.getDouble("endMs") ?? -1
      self.player?.currentItem?.forwardPlaybackEndTime =
        end >= 0 ? CMTime(seconds: end / 1000, preferredTimescale: 1000) : .invalid
    }
  }
  @objc func sleep(_ call: CAPPluginCall) {
    run(call) {
      self.sleepWork?.cancel()
      self.sleepWork = nil
      let deadline = call.getDouble("deadline") ?? -1
      guard deadline >= 0 else { return }
      let work = DispatchWorkItem { [weak self] in
        self?.player?.pause()
        self?.publish()
      }
      self.sleepWork = work
      DispatchQueue.main.asyncAfter(
        deadline: .now() + max(0, deadline / 1000 - Date().timeIntervalSince1970), execute: work)
    }
  }
  @objc func stop(_ call: CAPPluginCall) { run(call) { self.clear() } }
  @objc func stopCurrent(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      self.clear()
      call.resolve()
    }
  }
}

@objc(SaviMedia) public class SaviMedia: CAPPlugin, CAPBridgedPlugin {
  public let identifier = "SaviMedia"
  public let jsName = "SaviMedia"
  public let pluginMethods: [CAPPluginMethod] = ["buildReel","inspectFile"].map {CAPPluginMethod(name:$0,returnType:CAPPluginReturnPromise)}
  @objc func inspectFile(_ call: CAPPluginCall) {
    DispatchQueue.global(qos:.utility).async {
      do {
        guard let raw=call.getString("url"),let url=URL(string:raw),url.isFileURL else {throw NSError(domain:"Savi",code:1)}
        let path=url.resolvingSymlinksInPath().standardizedFileURL.path
        let root=URL(fileURLWithPath:NSHomeDirectory()).resolvingSymlinksInPath().standardizedFileURL.path+"/"
        guard path.hasPrefix(root) else {throw NSError(domain:"Savi",code:2)}
        let file=try FileHandle(forReadingFrom:URL(fileURLWithPath:path));defer {try? file.close()}
        var hash=Insecure.MD5(),bytes=0
        while let chunk=try file.read(upToCount:65536),!chunk.isEmpty {hash.update(data:chunk);bytes+=chunk.count}
        call.resolve(["bytes":bytes,"md5":hash.finalize().map{String(format:"%02x",$0)}.joined()])
      } catch {call.reject("The downloaded file could not be verified")}
    }
  }
  private var busy = false
  @objc func buildReel(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      guard !self.busy else {call.reject("A recap is already being built");return}
      guard let raw=call.getString("url"), let input=URL(string:raw),
        let segments=call.getArray("segments",JSObject.self), !segments.isEmpty,segments.count<=128
      else {call.reject("Missing recap audio or segments");return}
      var source=input
      if let range=raw.range(of:"/_capacitor_file_") {
        source=URL(fileURLWithPath:String(raw[range.upperBound...]).removingPercentEncoding ?? "")
      }
      let path=source.resolvingSymlinksInPath().standardizedFileURL.path
      let root=URL(fileURLWithPath:NSHomeDirectory()).resolvingSymlinksInPath().standardizedFileURL.path+"/"
      guard source.isFileURL,path.hasPrefix(root) else {call.reject("Use downloaded audio");return}
      self.busy=true
      Task { @MainActor in
        var output:URL?
        defer {self.busy=false}
        do {
          let asset=AVURLAsset(url:source)
          guard let sourceTrack=try await asset.loadTracks(withMediaType:.audio).first else {throw NSError(domain:"Savi",code:1)}
          let duration=try await asset.load(.duration).seconds*1000
          let composition=AVMutableComposition()
          guard let track=composition.addMutableTrack(withMediaType:.audio,preferredTrackID:kCMPersistentTrackID_Invalid) else {throw NSError(domain:"Savi",code:2)}
          var cursor=CMTime.zero
          var clips=0
          for segment in segments {
            if let gap=segment["silenceMs"] as? Double {
              guard gap.isFinite,gap>0,gap<=10000 else {throw NSError(domain:"Savi",code:3)}
              let time=CMTime(seconds:gap/1000,preferredTimescale:44100)
              track.insertEmptyTimeRange(CMTimeRange(start:cursor,duration:time))
              cursor=cursor+time
            } else {
              guard let start=segment["startMs"] as? Double,let end=segment["endMs"] as? Double,
                start.isFinite,end.isFinite,start>=0,end>start,end<=duration+50 else {throw NSError(domain:"Savi",code:4)}
              let range=CMTimeRange(start:CMTime(seconds:start/1000,preferredTimescale:44100),duration:CMTime(seconds:(end-start)/1000,preferredTimescale:44100))
              try track.insertTimeRange(range,of:sourceTrack,at:cursor)
              cursor=cursor+range.duration;clips+=1
            }
            guard cursor.seconds<=900 else {throw NSError(domain:"Savi",code:5)}
          }
          guard clips>0 else {throw NSError(domain:"Savi",code:6)}
          let dir=FileManager.default.temporaryDirectory.appendingPathComponent("recaps",isDirectory:true)
          try FileManager.default.createDirectory(at:dir,withIntermediateDirectories:true)
          let target=dir.appendingPathComponent(UUID().uuidString+".m4a");output=target
          guard let exporter=AVAssetExportSession(asset:composition,presetName:AVAssetExportPresetAppleM4A) else {throw NSError(domain:"Savi",code:7)}
          exporter.outputURL=target;exporter.outputFileType = .m4a
          await exporter.export()
          guard exporter.status == .completed else {throw exporter.error ?? NSError(domain:"Savi",code:8)}
          call.resolve(["url":target.absoluteString,"durationMs":cursor.seconds*1000])
        } catch {
          if let output {try? FileManager.default.removeItem(at:output)}
          call.reject("Recap audio could not be built")
        }
      }
    }
  }
}


@objc(SaviSpeech) public class SaviSpeech:CAPPlugin,CAPBridgedPlugin,AVSpeechSynthesizerDelegate {
 public let identifier="SaviSpeech"
 public let jsName="SaviSpeech"
 public let pluginMethods:[CAPPluginMethod]=["voices","speak","stop"].map{CAPPluginMethod(name:$0,returnType:CAPPluginReturnPromise)}
 private static weak var active:SaviSpeech?
 static func pauseForCapture(){active?.cancel()}
 private let synth=AVSpeechSynthesizer()
 private var pending:CAPPluginCall?
 private var current:AVSpeechUtterance?
 private var started = false
 @objc func voices(_ call:CAPPluginCall) {
  DispatchQueue.main.async {
   call.resolve(["voices":AVSpeechSynthesisVoice.speechVoices().map{["lang":$0.language,"name":$0.name,"localService":true] as [String:Any]}])
  }
 }
 private func cancel() {
  let call = pending
  pending = nil
  current = nil
  synth.stopSpeaking(at: .immediate)
  call?.resolve(["started": started])
 }
 @objc func speak(_ call:CAPPluginCall) {
  DispatchQueue.main.async { [self] in
   let text=call.getString("text") ?? "",lang=call.getString("lang") ?? ""
   guard !text.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,text.count<=4000 else {call.reject("Speech text is empty or too long");return}
   let voices=AVSpeechSynthesisVoice.speechVoices()
   let voice=voices.first{$0.language.caseInsensitiveCompare(lang) == .orderedSame} ?? voices.first{$0.language.split(separator:"-").first?.lowercased()==lang.split(separator:"-").first?.lowercased()}
   guard let voice else {call.reject("No installed voice for this language");return}
   do {try SaviCapture.beforePlayback()} catch {call.reject(error.localizedDescription);return}
   Self.active=self
   cancel();SaviPlayback.pauseForSpeech();synth.delegate=self
   try? AVAudioSession.sharedInstance().setActive(true)
   let utterance=AVSpeechUtterance(string:text);utterance.voice=voice
   current=utterance;pending=call;started=false;synth.speak(utterance)
  }
 }
 @objc func stop(_ call:CAPPluginCall){DispatchQueue.main.async{self.cancel();call.resolve()}}
 public func speechSynthesizer(
  _ synthesizer: AVSpeechSynthesizer, didStart utterance: AVSpeechUtterance
 ) {
  guard current === utterance else { return }
  started = true
  if let id = pending?.getString("requestId") {
   notifyListeners("speechStarted", data: ["requestId": id])
  }
 }
 private func finish(_ utterance: AVSpeechUtterance) {
  guard current === utterance else { return }
  let call = pending
  pending = nil
  current = nil
  call?.resolve(["started": started])
 }
 public func speechSynthesizer(
  _ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance
 ) { finish(utterance) }
 public func speechSynthesizer(
  _ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance
 ) { finish(utterance) }
}
