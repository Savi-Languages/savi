import Foundation
import XCTest
@testable import SaviTranscription
final class InputTests: XCTestCase {
  func testRejectsTruncatedAudioBeforeLoadingAModel() throws {
    let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString+".wav")
    defer { try? FileManager.default.removeItem(at: file) }
    try Data("RIFF".utf8).write(to: file)
    XCTAssertThrowsError(try LocalTranscription.transcribe(model: "/missing", wav: file, language: "en", cancellation: TranscriptionCancellation())) { error in
      guard case TranscriptionFailure.invalidAudio = error else { return XCTFail("Unexpected error") }
    }
  }
  func testInsufficientModelResources() throws {
    XCTAssertThrowsError(try ModelVerification.spec("../../model"))
    XCTAssertThrowsError(try ModelVerification.requireCapacity("native-medium", memory: 1024, disk: .max, download: false))
    XCTAssertThrowsError(try ModelVerification.requireCapacity("native-small", memory: .max, disk: 1024, download: true))
    XCTAssertNoThrow(try ModelVerification.requireCapacity("native-small", memory: .max, disk: 0, download: false))
  }
  func testCorruptModelIsRejected() throws {
    let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: file) }
    try Data("not a model".utf8).write(to: file)
    XCTAssertFalse(try ModelVerification.valid(file))
  }
  func testCancellationStateIsRetained() {
    let token = TranscriptionCancellation()
    XCTAssertFalse(token.isCancelled); token.cancel(); XCTAssertTrue(token.isCancelled)
  }
}
