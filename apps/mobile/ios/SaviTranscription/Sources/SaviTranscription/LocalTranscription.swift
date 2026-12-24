import Foundation
import whisper

public enum TranscriptionFailure: Error { case invalidAudio, invalidModel, unavailable, cancelled }
public final class TranscriptionCancellation: @unchecked Sendable {
  private let lock = NSLock()
  private var stopped = false
  public init() {}
  public func cancel() { lock.lock(); stopped = true; lock.unlock() }
  public var isCancelled: Bool { lock.lock(); defer { lock.unlock() }; return stopped }
}
public struct TranscriptSegment {
  public let text: String
  public let startMs: Int64
  public let endMs: Int64
}

/** No network or personal event storage. Call from a worker, one inference at a time. */
public enum LocalTranscription {
  public static func transcribe(model: String, wav: URL, language: String,
                                cancellation: TranscriptionCancellation) throws -> [TranscriptSegment] {
    let data = try Data(contentsOf: wav, options: .mappedIfSafe)
    guard data.count >= 44, data.count <= 28_800_044,
          String(data: data[0..<4], encoding: .ascii) == "RIFF",
          String(data: data[8..<12], encoding: .ascii) == "WAVE" else { throw TranscriptionFailure.invalidAudio }
    func u16(_ offset: Int) -> Int { Int(data[offset]) | Int(data[offset+1]) << 8 }
    func u32(_ offset: Int) -> Int { u16(offset) | u16(offset+2) << 16 }
    var offset = 12, formatOK = false, pcm: Range<Int>?
    while offset + 8 <= data.count {
      let length = u32(offset+4), start = offset+8
      guard length <= data.count-start else { throw TranscriptionFailure.invalidAudio }
      let name = String(data: data[offset..<offset+4], encoding: .ascii)
      if name == "fmt ", length >= 16 { formatOK = u16(start)==1 && u16(start+2)==1 && u32(start+4)==16000 && u16(start+14)==16 }
      if name == "data" { pcm = start..<start+length }
      offset = start+length+(length % 2)
    }
    guard formatOK, let pcm, pcm.count >= 3200, pcm.count % 2 == 0 else { throw TranscriptionFailure.invalidAudio }
    if cancellation.isCancelled { throw TranscriptionFailure.cancelled }
    let samples: [Float] = stride(from: pcm.lowerBound, to: pcm.upperBound, by: 2).map { Float(Int16(bitPattern: UInt16(u16($0)))) / 32768 }
    guard language.withCString({ whisper_lang_id($0) }) >= 0 else { throw TranscriptionFailure.unavailable }
    whisper_log_set({ _, _, _ in }, nil)
    var options = whisper_context_default_params()
    #if targetEnvironment(simulator)
    options.use_gpu = false
    #endif
    guard let context = whisper_init_from_file_with_params(model, options) else { throw TranscriptionFailure.invalidModel }
    defer { whisper_free(context) }
    var params = whisper_full_default_params(WHISPER_SAMPLING_GREEDY)
    params.n_threads = 2
    params.translate = false
    params.no_context = true
    params.print_realtime = false
    params.print_progress = false
    params.print_timestamps = false
    params.print_special = false
    params.abort_callback = { pointer in
      guard let pointer else { return true }
      return Unmanaged<TranscriptionCancellation>.fromOpaque(pointer).takeUnretainedValue().isCancelled
    }
    params.abort_callback_user_data = Unmanaged.passUnretained(cancellation).toOpaque()
    let status = language.withCString { lang in
      params.language = lang
      return samples.withUnsafeBufferPointer { buffer in whisper_full(context, params, buffer.baseAddress, Int32(buffer.count)) }
    }
    if cancellation.isCancelled { throw TranscriptionFailure.cancelled }
    guard status == 0 else { throw TranscriptionFailure.unavailable }
    return (0..<whisper_full_n_segments(context)).compactMap { i in
      guard let value = whisper_full_get_segment_text(context, i) else { return nil }
      let text = String(cString: value).trimmingCharacters(in: .whitespacesAndNewlines)
      guard !text.isEmpty else { return nil }
      return TranscriptSegment(text: text, startMs: whisper_full_get_segment_t0(context, i)*10,
                               endMs: min(Int64(samples.count)*1000/16000, whisper_full_get_segment_t1(context, i)*10))
    }
  }
}
