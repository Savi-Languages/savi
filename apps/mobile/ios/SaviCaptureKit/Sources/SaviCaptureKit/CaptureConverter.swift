import AVFoundation
import CoreMedia

/// A streaming converter: preserves resampling state across ReplayKit callbacks.
/// Only audioApp buffers reach this class; neither video nor microphone is retained.
public final class CaptureConverter {
  private var converter: AVAudioConverter?
  private var format: AVAudioFormat?
  private let output = AVAudioFormat(
    commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: false)!
  public init() {}
  public func convert(_ sample: CMSampleBuffer) throws -> [Int16] {
    guard CMSampleBufferDataIsReady(sample),
      let description = CMSampleBufferGetFormatDescription(sample),
      CMFormatDescriptionGetMediaType(description) == kCMMediaType_Audio
    else { throw CaptureError.message("Audio buffer is unavailable") }
    let inputFormat = AVAudioFormat(cmAudioFormatDescription: description)
    let frames = CMSampleBufferGetNumSamples(sample)
    guard inputFormat.sampleRate >= 8000, inputFormat.sampleRate <= 192000,
      inputFormat.channelCount >= 1, inputFormat.channelCount <= 8,
      frames > 0, Double(frames) <= inputFormat.sampleRate * 2
    else {
      throw CaptureError.message("Audio format is not supported for recording")
    }
    var prefix: [Int16] = []
    if format != inputFormat {
      prefix = try finish()
      guard let next = AVAudioConverter(from: inputFormat, to: output) else {
        throw CaptureError.message("Audio could not be converted")
      }
      converter = next
      format = inputFormat
    }
    guard
      let buffer = AVAudioPCMBuffer(
        pcmFormat: inputFormat, frameCapacity: AVAudioFrameCount(frames))
    else { throw CaptureError.message("Audio buffer could not be allocated") }
    buffer.frameLength = AVAudioFrameCount(frames)
    guard
      CMSampleBufferCopyPCMDataIntoAudioBufferList(
        sample, at: 0, frameCount: Int32(frames), into: buffer.mutableAudioBufferList) == noErr
    else {
      throw CaptureError.message("Audio buffer could not be read")
    }
    return prefix + (try drain(buffer, ending: false))
  }
  public func finish() throws -> [Int16] {
    defer {
      converter = nil
      format = nil
    }
    return try drain(nil, ending: true)
  }
  private func drain(_ input: AVAudioPCMBuffer?, ending: Bool) throws -> [Int16] {
    guard let converter else { return [] }
    var supplied = false
    var samples: [Int16] = []
    // At most two seconds of input plus converter latency, bounded independently
    // of hostile/malformed buffer metadata or an unexpectedly looping converter.
    for _ in 0..<8 {
      guard let buffer = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: 16000) else {
        throw CaptureError.message("Audio buffer could not be allocated")
      }
      var failure: NSError?
      let result = converter.convert(to: buffer, error: &failure) { _, status in
        if !supplied, let input {
          supplied = true
          status.pointee = .haveData
          return input
        }
        status.pointee = ending ? .endOfStream : .noDataNow
        return nil
      }
      if let failure { throw failure }
      if let pointer = buffer.int16ChannelData?[0] {
        samples.append(
          contentsOf: UnsafeBufferPointer(start: pointer, count: Int(buffer.frameLength)))
      }
      if result == .inputRanDry || result == .endOfStream { return samples }
      if result == .error { throw CaptureError.message("Audio conversion failed") }
    }
    throw CaptureError.message("Audio conversion exceeded its buffer limit")
  }
}
