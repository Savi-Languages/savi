import AVFoundation
import CoreMedia
import XCTest

@testable import SaviCaptureKit

final class ConverterTests: XCTestCase {
  func packet(rate: Double, frames: Int, channels: UInt32, offset: Int = 0) throws -> CMSampleBuffer
  {
    let format = try XCTUnwrap(
      AVAudioFormat(
        commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: channels, interleaved: false))
    let pcm = try XCTUnwrap(
      AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)))
    pcm.frameLength = AVAudioFrameCount(frames)
    for c in 0..<Int(channels) {
      for i in 0..<frames {
        pcm.floatChannelData![c][i] = Float(sin(Double(i + offset) * 2 * .pi * 440 / rate) * 0.4)
      }
    }
    var timing = CMSampleTimingInfo(
      duration: CMTime(value: 1, timescale: Int32(rate)),
      presentationTimeStamp: CMTime(value: Int64(offset), timescale: Int32(rate)),
      decodeTimeStamp: .invalid)
    var sample: CMSampleBuffer?
    XCTAssertEqual(
      CMSampleBufferCreate(
        allocator: kCFAllocatorDefault, dataBuffer: nil, dataReady: false,
        makeDataReadyCallback: nil, refcon: nil, formatDescription: format.formatDescription,
        sampleCount: frames, sampleTimingEntryCount: 1, sampleTimingArray: &timing,
        sampleSizeEntryCount: 0, sampleSizeArray: nil, sampleBufferOut: &sample), noErr)
    let result = try XCTUnwrap(sample)
    XCTAssertEqual(
      CMSampleBufferSetDataBufferFromAudioBufferList(
        result, blockBufferAllocator: kCFAllocatorDefault,
        blockBufferMemoryAllocator: kCFAllocatorDefault, flags: 0, bufferList: pcm.audioBufferList),
      noErr)
    XCTAssertEqual(CMSampleBufferSetDataReady(result), noErr)
    return result
  }
  func testStereo48kStreamingProducesAudibleMono16kWithoutPacketGaps() throws {
    let converter = CaptureConverter()
    var samples: [Int16] = []
    for offset in stride(from: 0, to: 48000, by: 480) {
      samples += try converter.convert(
        packet(rate: 48000, frames: 480, channels: 2, offset: offset))
    }
    samples += try converter.finish()
    XCTAssertEqual(samples.count, 16000, accuracy: 16)
    XCTAssertGreaterThan(samples.map { abs(Int($0)) }.max() ?? 0, 10000)
    // Filtering must not introduce packet-sized silent holes.
    for offset in stride(from: 200, to: samples.count - 200, by: 160) {
      XCTAssertGreaterThan(samples[offset..<(offset + 160)].reduce(0) { $0 + abs(Int($1)) }, 500000)
    }
  }
  func testFormatChangeFlushesOldConverterAndKeepsBothDurations() throws {
    let converter = CaptureConverter()
    var samples = try converter.convert(packet(rate: 44100, frames: 4410, channels: 2))
    samples += try converter.convert(packet(rate: 16000, frames: 1600, channels: 1))
    samples += try converter.finish()
    XCTAssertEqual(samples.count, 3200, accuracy: 32)
  }
  func testOversizedCallbackIsRejectedBeforeAllocation() throws {
    let converter = CaptureConverter()
    XCTAssertThrowsError(try converter.convert(packet(rate: 8000, frames: 24000, channels: 1)))
  }
}
