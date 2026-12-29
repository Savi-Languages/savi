import Capacitor
import Darwin
import Foundation
import os
import SaviTranscription
import UIKit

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
