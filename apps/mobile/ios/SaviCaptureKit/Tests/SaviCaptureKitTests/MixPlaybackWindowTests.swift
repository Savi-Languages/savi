import XCTest
@testable import SaviCaptureKit

final class MixPlaybackWindowTests: XCTestCase {
  func testSystemScrubbingPreservesTheClipAfterResume() throws {
    let window = try XCTUnwrap(MixPlaybackWindow(startMs: 5500, endMs: 9000))
    for duration in [30.0, Double.nan, 0.0] {
      XCTAssertEqual(window.seek(6 - 10, duration: duration), 5.5)
      XCTAssertEqual(window.seek(6.7, duration: duration), 6.7)
      XCTAssertEqual(window.seek(6 + 10, duration: duration), 8.999,
                     accuracy: 0.00001)
    }
    XCTAssertEqual(window.seek(7, duration: 6.5), 6.5)
    XCTAssertTrue(window.canResume(5.5))
    XCTAssertTrue(window.canResume(8.999))
    XCTAssertFalse(window.canResume(5.499))
    XCTAssertFalse(window.canResume(9))
    XCTAssertFalse(window.canResume(.nan))
  }

  func testInvalidBoundsAndFirstMillisecond() throws {
    XCTAssertNil(MixPlaybackWindow(startMs: -1, endMs: 1))
    XCTAssertNil(MixPlaybackWindow(startMs: 2, endMs: 2))
    XCTAssertNil(MixPlaybackWindow(startMs: 2, endMs: .infinity))
    let window = try XCTUnwrap(MixPlaybackWindow(startMs: 0, endMs: 1))
    XCTAssertEqual(window.seek(10, duration: 15), 0)
  }
}
