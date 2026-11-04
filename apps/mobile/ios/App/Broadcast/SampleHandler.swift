import ReplayKit
import SaviCaptureKit

final class SampleHandler: RPBroadcastSampleHandler {
  private let worker = DispatchQueue(label: "savi.capture.broadcast")
  private var session: CaptureSession?
  private var converter = CaptureConverter()
  private var timer: DispatchSourceTimer?
  private var paused = false

  override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
    worker.sync {
      do {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "SaviCaptureGroup") as? String,
          let root = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
        else {
          throw CaptureError.message("Recording storage is not enabled in this installation")
        }
        let store = try CaptureStore(
          root: root.appendingPathComponent("recordings", isDirectory: true))
        session = try CaptureSession(store: store)
        let timer = DispatchSource.makeTimerSource(queue: worker)
        timer.schedule(deadline: .now() + 1, repeating: 1)
        timer.setEventHandler { [weak self] in
          guard let self, let session = self.session else { return }
          do { if try !session.isAllowed() { self.end("Recording stopped", failure: false) } } catch
          { self.end("Recording storage could not be accessed", failure: true) }
        }
        self.timer = timer
        timer.resume()
      } catch { end(error.localizedDescription, failure: true) }
    }
  }
  override func processSampleBuffer(
    _ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType
  ) {
    // ReplayKit offers screen and microphone buffers as well. Drop those without
    // retaining, converting, persisting, or transmitting any of their contents.
    guard sampleBufferType == .audioApp else { return }
    worker.sync {
      guard let session, !paused else { return }
      do {
        guard try session.isAllowed() else {
          end("Recording stopped", failure: false)
          return
        }
        let samples = try converter.convert(sampleBuffer)
        if !samples.isEmpty { try session.append(samples) }
        if session.reachedLimit { end("The four-hour recording limit was reached", failure: false) }
      } catch {
        if (try? session.isAllowed()) == false {
          end("Recording stopped", failure: false)
        } else {
          end(error.localizedDescription, failure: true)
        }
      }
    }
  }
  override func broadcastPaused() { worker.sync { paused = true } }
  override func broadcastResumed() { worker.sync { paused = false } }
  override func broadcastFinished() { worker.sync { finalize() } }

  private func finalize(error: String = "") {
    timer?.cancel()
    timer = nil
    guard let session else { return }
    self.session = nil
    do { try session.finish(buffered: converter.finish(), error: error) } catch {
      try? session.finish(
        error: "Recording could not finish. Recoverable audio remains on this device.")
    }
    converter = CaptureConverter()
  }
  private func end(_ message: String, failure: Bool) {
    finalize(error: failure ? message : "")
    DispatchQueue.main.async { [weak self] in
      self?.finishBroadcastWithError(
        NSError(
          domain: "SaviCapture", code: failure ? 1 : 0,
          userInfo: [NSLocalizedDescriptionKey: message]))
    }
  }
}
