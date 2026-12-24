import AVFoundation
import Capacitor
import ReplayKit
import SaviCaptureKit

@objc(SaviCapture) public final class SaviCapture: CAPPlugin, CAPBridgedPlugin {
  public let identifier = "SaviCapture"
  public let jsName = "SaviCapture"
  public var pluginMethods: [CAPPluginMethod] {
    var names = ["selectOwner", "start", "stop", "status", "audio", "remove"]
    #if SAVI_QA
      names.append("qaFixture")
    #endif
    return names.map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }
  }
  private let files = DispatchQueue(label: "savi.capture.files")
  private var owner = ""
  static func store() throws -> CaptureStore {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "SaviCaptureGroup") as? String,
      let root = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
    else {
      throw CaptureError.message("Recording storage is not enabled in this installation")
    }
    return try CaptureStore(root: root.appendingPathComponent("recordings", isDirectory: true))
  }
  /// Fail closed before producing audio if capture control storage cannot be read.
  static func beforePlayback() throws {
    guard Bundle.main.object(forInfoDictionaryKey: "SaviCaptureGroup") is String else { return }
    try store().stopBeforePlayback()
  }
  private func run(
    _ call: CAPPluginCall, _ action: @escaping (CaptureStore, String) throws -> [String: Any]
  ) {
    files.async {
      do {
        guard !self.owner.isEmpty, call.getString("owner") == self.owner else {
          throw CaptureError.message("Account changed")
        }
        call.resolve(try action(Self.store(), self.owner))
      } catch { call.reject(error.localizedDescription) }
    }
  }
  @objc func selectOwner(_ call: CAPPluginCall) {
    files.async {
      do {
        let next = call.getString("owner") ?? ""
        try Self.store().selectOwner(next)
        if self.owner != next {
          let copies = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("capture-review")
          if FileManager.default.fileExists(atPath: copies.path) {
            try FileManager.default.removeItem(at: copies)
          }
        }
        self.owner = next
        call.resolve()
      } catch {
        self.owner = ""
        call.reject(error.localizedDescription)
      }
    }
  }
  @objc func start(_ call: CAPPluginCall) {
    #if targetEnvironment(simulator) && !SAVI_QA
      call.reject(
        "Record other apps on a physical iPhone or iPad. Audio-file import is available here.")
      return
    #endif
    DispatchQueue.main.async {
      // Pause existing app audio before the OS starts its three-second countdown.
      SaviPlayback.pauseForSpeech()
      SaviSpeech.pauseForCapture()
      self.files.async {
        do {
          guard !self.owner.isEmpty, call.getString("owner") == self.owner else {
            throw CaptureError.message("Account changed")
          }
          try Self.store().arm(owner: self.owner)
          DispatchQueue.main.async {
            guard let host = self.bridge?.viewController, host.presentedViewController == nil else {
              self.run(call) { store, owner in
                try store.stop(owner: owner)
                throw CaptureError.message("Close the other dialog and try again")
              }
              return
            }
            let picker = CapturePickerController()
            picker.modalPresentationStyle = .formSheet
            host.present(picker, animated: true) { call.resolve() }
          }
        } catch { call.reject(error.localizedDescription) }
      }
    }
  }
  @objc func stop(_ call: CAPPluginCall) {
    run(call) { store, owner in
      try store.stop(owner: owner)
      return [:]
    }
  }
  @objc func status(_ call: CAPPluginCall) {
    run(call) { store, owner in
      var value = try store.status(owner: owner)
      #if targetEnvironment(simulator) && !SAVI_QA
        value.supported = false
        value.error =
          "Record other apps on a physical iPhone or iPad. Audio-file import is available here."
      #endif
      return try JSONSerialization.jsonObject(with: JSONEncoder().encode(value)) as? [String: Any]
        ?? [:]
    }
  }
  @objc func audio(_ call: CAPPluginCall) {
    run(call) { store, owner in
      let id = call.getString("id") ?? ""
      let source = try store.audio(owner: owner, id: id)
      // Return an app-private URL supported by Capacitor and AVPlayer. No shared
      // container path or account credential is exposed to another app.
      let folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("capture-review/" + CaptureStore.ownerKey(owner), isDirectory: true)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let target = folder.appendingPathComponent(id + ".wav")
      if FileManager.default.fileExists(atPath: target.path) {
        try FileManager.default.removeItem(at: target)
      }
      try FileManager.default.copyItem(at: source, to: target)
      return ["url": target.absoluteString]
    }
  }
  #if SAVI_QA
    /// Isolated native integration fixture; unavailable to normal bundle identities.
    /// It tests conversion/storage/review, not ReplayKit or cross-app capture.
    @objc func qaFixture(_ call: CAPPluginCall) {
      run(call) { store, owner in
        guard Bundle.main.bundleIdentifier == "com.savilanguages.mobile.qa",
          owner == "dev:mobile-qa",
          let url = Bundle.main.url(
            forResource: "qa-audio", withExtension: "m4a", subdirectory: "public")
        else {
          throw CaptureError.message("QA fixture is unavailable")
        }
        let asset = AVURLAsset(url: url)
        guard let track = asset.tracks(withMediaType: .audio).first else {
          throw CaptureError.message("Original fixture audio is missing")
        }
        let reader = try AVAssetReader(asset: asset)
        let output = AVAssetReaderTrackOutput(
          track: track,
          outputSettings: [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsNonInterleaved: false,
          ])
        reader.add(output)
        guard reader.startReading() else {
          throw CaptureError.message("Original fixture could not be opened")
        }
        defer { reader.cancelReading() }
        try store.arm(owner: owner)
        let session = try CaptureSession(store: store, partSamples: 160000)
        let converter = CaptureConverter()
        do {
          while let packet = output.copyNextSampleBuffer() {
            try session.append(converter.convert(packet))
          }
          guard reader.status == .completed else {
            throw CaptureError.message("Original fixture could not be decoded")
          }
          try session.finish(buffered: converter.finish())
          return ["sessionId": session.sessionId, "durationMs": session.durationMs]
        } catch {
          try? session.finish(error: "QA fixture failed")
          throw error
        }
      }
    }

  #endif

  @objc func remove(_ call: CAPPluginCall) {
    run(call) { store, owner in
      let id = call.getString("id") ?? ""
      try store.remove(owner: owner, id: id)
      let copy = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        .appendingPathComponent(
          "capture-review/" + CaptureStore.ownerKey(owner) + "/" + id + ".wav")
      if FileManager.default.fileExists(atPath: copy.path) {
        try FileManager.default.removeItem(at: copy)
      }
      return [:]
    }
  }
}

/// The public picker is shown directly; no private UIKit traversal or simulated taps.
private final class CapturePickerController: UIViewController {
  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    let title = UILabel()
    title.text = "Record device audio"
    title.font = .preferredFont(forTextStyle: .title2)
    title.numberOfLines = 0
    title.adjustsFontForContentSizeCategory = true
    let instructions = UILabel()
    instructions.text =
      "Tap the broadcast button, choose Start Broadcast, then switch to the app you want to listen to. Only permitted app audio is saved locally. Screen video and microphone audio are not saved."
    instructions.numberOfLines = 0
    instructions.font = .preferredFont(forTextStyle: .body)
    instructions.adjustsFontForContentSizeCategory = true
    let picker = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 64, height: 64))
    picker.preferredExtension = (Bundle.main.bundleIdentifier ?? "") + ".broadcast"
    picker.showsMicrophoneButton = false
    picker.accessibilityLabel = "Open iOS broadcast consent"
    picker.heightAnchor.constraint(equalToConstant: 64).isActive = true
    picker.widthAnchor.constraint(equalToConstant: 64).isActive = true
    let done = UIButton(type: .system)
    done.setTitle("Return to Savi", for: .normal)
    done.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    done.addTarget(self, action: #selector(close), for: .touchUpInside)
    let stack = UIStackView(arrangedSubviews: [title, instructions, picker, done])
    stack.axis = .vertical
    stack.alignment = .center
    stack.spacing = 24
    stack.translatesAutoresizingMaskIntoConstraints = false
    let scroll = UIScrollView()
    scroll.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(scroll)
    scroll.addSubview(stack)
    NSLayoutConstraint.activate([
      scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
      scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
      scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      scroll.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
      stack.leadingAnchor.constraint(
        equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 24),
      stack.trailingAnchor.constraint(
        equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -24),
      stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 32),
      stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -24),
      stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -48),
    ])
  }
  @objc private func close() { dismiss(animated: true) }
}
