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
