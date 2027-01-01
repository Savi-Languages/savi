import AVFoundation
import Capacitor
import Foundation
import MediaPlayer
import SaviCaptureKit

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
  private var mixWindow: MixPlaybackWindow?
  private var mixSeek = 0
  private var pendingMixSeek: UUID?
  private var canResumeMix: Bool {
    guard let window = mixWindow else { return true }
    guard ready, !ended, let position = player?.currentTime().seconds
    else { return false }
    return window.canResume(position)
  }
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
      if (self.player?.rate ?? 0) > 0 {
        self.player?.pause()
      } else {
        guard self.canResumeMix else { return .commandFailed }
        do { try SaviCapture.beforePlayback() } catch { return .commandFailed }
        self.player?.rate = self.speed
      }
      self.publish();return .success
    }
    MPRemoteCommandCenter.shared().playCommand.addTarget { [weak self] _ in
      guard self?.canResumeMix == true else { return .commandFailed }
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
      // Foreground refresh must not pair a new cursor with the old counter.
      // The seek completion publishes both, including any intervening pause.
      guard pendingMixSeek == nil else {
        call.reject("Waiting for the mix seek", "SEEK_PENDING")
        return
      }
      call.resolve(snapshot())
    }
  }
  private func snapshot() -> [String: Any] {
    let pos = player?.currentTime().seconds ?? 0
    let duration = player?.currentItem?.duration.seconds ?? 0
    var data: [String: Any] = [
      "id": id, "position": pos.isFinite ? pos : 0, "duration": duration.isFinite ? duration : 0,
      "playing": (player?.rate ?? 0) > 0, "ended": ended, "ready": ready,
    ]
    if mixWindow != nil { data["mixSeek"] = mixSeek }
    return data
  }
  private func publish(_ error: String? = nil) {
    if pendingMixSeek != nil && error == nil { return }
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
    pendingMixSeek = nil
    mixWindow = nil
    mixSeek = 0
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
      if let first = call.getDouble("mixStartMs") {
        guard let end = call.getDouble("endMs"),
          let window = MixPlaybackWindow(startMs: first, endMs: end)
        else {
          call.reject("Invalid mix bounds")
          return
        }
        mixWindow = window
      }
      if let end = call.getDouble("endMs") {
        item.forwardPlaybackEndTime = CMTime(seconds: end / 1000, preferredTimescale: 1000)
      }
      let p = AVPlayer(playerItem: item)
      player = p
      Self.active=self
      let cursor = call.getDouble("startMs") ?? 0
      let start = mixWindow.map {
        $0.seek(cursor / 1000, duration: .nan) * 1000
      } ?? cursor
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
    if let window = mixWindow, let player {
      // Send the new position and its seek counter together. A delayed
      // callback for a previous scrub must not claim the current position.
      let request = UUID()
      pendingMixSeek = request
      ended = false
      let position = window.seek(seconds, duration: duration)
      player.seek(to: CMTime(seconds: position, preferredTimescale: 1000),
                  toleranceBefore: .zero, toleranceAfter: .zero) {
        [weak self] finished in
        DispatchQueue.main.async {
          guard let self, self.pendingMixSeek == request else { return }
          self.pendingMixSeek = nil
          if finished { self.mixSeek += 1 }
          self.publish()
        }
      }
      return
    }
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
      self.pendingMixSeek = nil
      self.ended = false
      let requested = max(0, call.getDouble("position") ?? 0)
      let duration = self.player?.currentItem?.duration.seconds ?? .nan
      let target = self.mixWindow?.seek(requested, duration: duration)
        ?? requested
      self.player?.seek(
        to: CMTime(seconds: target, preferredTimescale: 1000),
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
