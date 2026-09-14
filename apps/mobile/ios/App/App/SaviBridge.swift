import AVFoundation
import Capacitor
import MediaPlayer
import Security

class SaviBridge: CAPBridgeViewController {
  override func capacitorDidLoad() {
    bridge?.registerPluginInstance(SaviCredentials())
    bridge?.registerPluginInstance(SaviPlayback())
    // Native AVPlayer owns audio in the foreground and background.
    try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
    try? AVAudioSession.sharedInstance().setActive(true)
  }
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
    "load", "play", "pause", "seek", "rate", "stop", "boundary", "sleep",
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
  public override func load() {
    NotificationCenter.default.addObserver(
      self, selector: #selector(interrupted), name: AVAudioSession.interruptionNotification,
      object: nil)
    NotificationCenter.default.addObserver(
      self, selector: #selector(routeChanged), name: AVAudioSession.routeChangeNotification,
      object: nil)
    NotificationCenter.default.addObserver(
      self, selector: #selector(didEnd), name: .AVPlayerItemDidPlayToEndTime, object: nil)
    MPRemoteCommandCenter.shared().playCommand.addTarget { [weak self] _ in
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
  private func publish(_ error: String? = nil) {
    let pos = player?.currentTime().seconds ?? 0
    let duration = player?.currentItem?.duration.seconds ?? 0
    var data: [String: Any] = [
      "id": id, "position": pos.isFinite ? pos : 0, "duration": duration.isFinite ? duration : 0,
      "playing": (player?.rate ?? 0) > 0, "ended": ended, "ready": ready,
    ]
    if let error = error { data["error"] = error }
    notifyListeners("state", data: data)
    MPNowPlayingInfoCenter.default().nowPlayingInfo = [
      MPMediaItemPropertyTitle: "Savi",
      MPNowPlayingInfoPropertyElapsedPlaybackTime: pos.isFinite ? pos : 0,
      MPMediaItemPropertyPlaybackDuration: duration.isFinite ? duration : 0,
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
      ended = false
      let item = AVPlayerItem(url: url)
      if let end = call.getDouble("endMs") {
        item.forwardPlaybackEndTime = CMTime(seconds: end / 1000, preferredTimescale: 1000)
      }
      let p = AVPlayer(playerItem: item)
      player = p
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
  private func run(_ call: CAPPluginCall, _ action: @escaping () -> Void) {
    DispatchQueue.main.async {
      guard call.getString("id") == self.id else {
        call.resolve()
        return
      }
      action()
      self.publish()
      call.resolve()
    }
  }
  @objc func play(_ call: CAPPluginCall) {
    run(call) {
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
}
