import AVFoundation
import XCTest

@testable import SaviCaptureKit

final class CaptureTests: XCTestCase {
  var root: URL!
  var store: CaptureStore!
  override func setUpWithError() throws {
    root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    store = try CaptureStore(root: root)
    try store.selectOwner("alice")
  }
  override func tearDownWithError() throws { try FileManager.default.removeItem(at: root) }
  func start(partSamples: Int = 16000, maxSamples: Int = 64000) throws -> CaptureSession {
    try store.arm(owner: "alice", now: 100)
    return try CaptureSession(
      store: store, now: 101, partSamples: partSamples, maxSamples: maxSamples)
  }
  func testFreshConsentIsRequiredAndCanOnlyBeConsumedOnce() throws {
    XCTAssertThrowsError(try CaptureSession(store: store, now: 101))
    try store.arm(owner: "alice", now: 100)
    XCTAssertThrowsError(try CaptureSession(store: store, now: 401))
    let session = try start()
    XCTAssertThrowsError(try CaptureSession(store: store, now: 102))
    try session.finish()
    XCTAssertThrowsError(try CaptureSession(store: store, now: 103))
  }
  func testPartsPreserveEverySampleAndNoEmptyTail() throws {
    let session = try start()
    let input = (0..<32000).map { Int16($0 % 2000 - 1000) }
    try session.append(input, now: 102)
    try session.finish()
    let entries = try store.entries(owner: "alice").sorted { $0.partNumber < $1.partNumber }
    XCTAssertEqual(entries.map(\.partNumber), [1, 2])
    XCTAssertEqual(entries.map(\.durationMs), [1000, 1000])
    XCTAssertEqual(Set(entries.map(\.sessionId)).count, 1)
    var output: [Int16] = []
    for entry in entries {
      let data = try Data(contentsOf: store.audio(owner: "alice", id: entry.id))
      XCTAssertEqual(data.count, 32044)
      XCTAssertEqual(String(data: data.prefix(4), encoding: .ascii), "RIFF")
      output += stride(from: 44, to: data.count, by: 2).map {
        Int16(bitPattern: UInt16(data[$0]) | UInt16(data[$0 + 1]) << 8)
      }
    }
    XCTAssertEqual(output, input)
  }
  func testLimitsApplyAcrossParts() throws {
    let session = try start(maxSamples: 40000)
    try session.append([Int16](repeating: 500, count: 48000), now: 102)
    XCTAssertTrue(session.reachedLimit)
    XCTAssertEqual(session.durationMs, 2500)
    try session.finish()
    XCTAssertEqual(try store.entries(owner: "alice").reduce(0) { $0 + $1.durationMs }, 2500)
  }
  func testActivePartCannotBeReadOrDeletedAndAccountSwitchStopsFurtherWrites() throws {
    let session = try start()
    try session.append([100, 200, 300], now: 102)
    let id = try XCTUnwrap(store.entries(owner: "alice").first?.id)
    XCTAssertThrowsError(try store.audio(owner: "alice", id: id))
    XCTAssertThrowsError(try store.remove(owner: "alice", id: id))
    try store.selectOwner("bob")
    XCTAssertThrowsError(try session.append([400], now: 103))
    try session.finish()
    XCTAssertEqual(try store.entries(owner: "bob").count, 0)
    XCTAssertThrowsError(try store.audio(owner: "alice", id: id))
    try store.selectOwner("alice")
    XCTAssertEqual(try Data(contentsOf: store.audio(owner: "alice", id: id)).count, 50)
  }
  func testStopInvalidatesBothPendingConsentAndRunningSession() throws {
    try store.arm(owner: "alice", now: 100)
    try store.stop(owner: "alice")
    XCTAssertThrowsError(try CaptureSession(store: store, now: 101))
    let session = try start()
    try store.stop(owner: "alice")
    XCTAssertFalse(try session.isAllowed(now: 102))
    XCTAssertThrowsError(try session.append([100], now: 102))
    try session.finish()
  }
  func testInvalidIdentifiersNeverEscapeOwnerDirectory() throws {
    for id in ["../secret", "/tmp/test", "a/b", "", ".."] {
      XCTAssertThrowsError(try store.audio(owner: "alice", id: id))
      XCTAssertThrowsError(try store.remove(owner: "alice", id: id))
    }
  }
  func testSilentPartAndInterruptedTailAreHonest() throws {
    var session: CaptureSession? = try start()
    try session!.append([Int16](repeating: 0, count: 16000), now: 102)
    try session!.append([Int16](repeating: 900, count: 100), now: 103)
    // Simulate abrupt lifetime ending without finish; next reader repairs WAV header.
    session = nil
    let entries = try store.entries(owner: "alice").sorted { $0.partNumber < $1.partNumber }
    XCTAssertEqual(entries.map(\.state), ["silent", "interrupted"])
    let data = try Data(contentsOf: store.audio(owner: "alice", id: entries[1].id))
    XCTAssertEqual(data.count, 244)
    XCTAssertEqual(UInt32(data[40]) | UInt32(data[41]) << 8, 200)
    XCTAssertFalse(try store.status(owner: "alice").recording)
  }
  func testReopeningAnInterruptedPreviewKeepsTheLastSamples() throws {
    var session: CaptureSession? = try start()
    try session!.append([Int16](repeating: 100, count: 16000), now: 102)
    try session!.append([Int16](repeating: -750, count: 4000), now: 103)
    session = nil

    let parts = try store.entries(owner: "alice").sorted {
      $0.partNumber < $1.partNumber
    }
    XCTAssertEqual(parts.map(\.state), ["ready", "interrupted"])
    XCTAssertEqual(parts.map(\.durationMs), [1000, 250])
    guard parts.count == 2 else { return }
    let first = try store.audio(owner: "alice", id: parts[0].id)
    let saved = try Data(contentsOf: first)
    for _ in 0..<2 {
      let tail = try store.audio(owner: "alice", id: parts[1].id)
      let file = try AVAudioFile(
        forReading: tail, commonFormat: .pcmFormatInt16, interleaved: false)
      XCTAssertEqual(file.length, 4000)
      XCTAssertEqual(file.processingFormat.sampleRate, 16000)
      let pcm = try XCTUnwrap(AVAudioPCMBuffer(
        pcmFormat: file.processingFormat, frameCapacity: 160))
      file.framePosition = 3840
      try file.read(into: pcm, frameCount: 160)
      guard pcm.frameLength == 160 else {
        return XCTFail("Expected 160 frames at the end of the preview")
      }
      let samples = try XCTUnwrap(pcm.int16ChannelData)
      XCTAssertEqual(samples[0][0], -750)
      XCTAssertEqual(samples[0][159], -750)
    }
    XCTAssertEqual(try Data(contentsOf: first), saved)
    XCTAssertFalse(try store.status(owner: "alice").recording)
  }
  func testCompletedPartsSurviveNextPartFailure() throws {
    let session = try start()
    try session.append([Int16](repeating: 900, count: 16000), now: 102)
    let entry = try XCTUnwrap(store.entries(owner: "alice").first)
    let before = try Data(contentsOf: store.audio(owner: "alice", id: entry.id))
    session.beforePart = { throw CaptureError.message("Disk full") }
    XCTAssertThrowsError(try session.append([Int16](repeating: 900, count: 100), now: 103))
    try session.finish(error: "Disk full")
    XCTAssertEqual(try Data(contentsOf: store.audio(owner: "alice", id: entry.id)), before)
  }
  func testWallClockDeadlineStopsEvenWithoutAudio() throws {
    let session = try start()
    XCTAssertFalse(try session.isAllowed(now: 101 + 4 * 3600))
    try session.finish()
  }
  func testOwnerPathsAreHashedAndCannotTraverse() throws {
    try store.selectOwner("../../bob")
    try store.arm(owner: "../../bob", now: 100)
    let session = try CaptureSession(store: store, now: 101)
    try session.append([900], now: 102)
    try session.finish()
    let entry = try XCTUnwrap(store.entries(owner: "../../bob").first)
    XCTAssertTrue(try store.audio(owner: "../../bob", id: entry.id).path.hasPrefix(root.path + "/"))
  }
  func testStopStillRevokesCaptureIfControlFileCannotBeReplaced() throws {
    let session = try start()
    store.beforeControlSave = { throw CaptureError.message("Disk full") }
    XCTAssertThrowsError(try store.stop(owner: "alice"))
    XCTAssertFalse(try session.isAllowed(now: 102))
    store.beforeControlSave = {}
    try session.finish()
  }
  func testSignoutRevokesPendingConsentEvenWhenControlSaveFails() throws {
    try store.arm(owner: "alice", now: 100)
    store.beforeControlSave = { throw CaptureError.message("Disk full") }
    XCTAssertThrowsError(try store.selectOwner(""))
    store.beforeControlSave = {}
    XCTAssertThrowsError(try CaptureSession(store: store, now: 101))
  }
  func testConverterTailIsPreservedAfterStopWithoutAcceptingNewAudio() throws {
    let session = try start()
    try session.append([100, 200], now: 102)
    try store.stop(owner: "alice")
    XCTAssertThrowsError(try session.append([900], now: 103))
    try session.finish(buffered: [300, 400])
    let entry = try XCTUnwrap(store.entries(owner: "alice").first)
    let data = try Data(contentsOf: store.audio(owner: "alice", id: entry.id))
    XCTAssertEqual(data.suffix(8), Data([100, 0, 200, 0, 44, 1, 144, 1]))
  }

  #if os(macOS)
    func testAnotherProcessHoldsPartUntilKilledThenRecoveryWorks() throws {
      var session: CaptureSession? = try start()
      try session!.append([Int16](repeating: 700, count: 100), now: 102)
      let entry = try XCTUnwrap(store.entries(owner: "alice").first)
      session = nil
      let paths = try store.paths(key: CaptureStore.ownerKey("alice"), id: entry.id)
      let child = Process()
      let ready = Pipe()
      child.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
      child.arguments = [
        "-c",
        "import fcntl,sys,time; f=open(sys.argv[1],'r+'); fcntl.flock(f,fcntl.LOCK_EX); print('R',flush=True); time.sleep(10)",
        paths.lock.path,
      ]
      child.standardOutput = ready
      try child.run()
      defer {
        if child.isRunning {
          child.terminate()
          child.waitUntilExit()
        }
      }
      XCTAssertEqual(try ready.fileHandleForReading.read(upToCount: 1), Data("R".utf8))
      XCTAssertEqual(try store.entries(owner: "alice").first?.state, "recording")
      XCTAssertThrowsError(try store.audio(owner: "alice", id: entry.id))
      XCTAssertThrowsError(try store.remove(owner: "alice", id: entry.id))
      kill(child.processIdentifier, SIGKILL)
      child.waitUntilExit()
      XCTAssertEqual(try store.entries(owner: "alice").first?.state, "interrupted")
      XCTAssertEqual(try Data(contentsOf: store.audio(owner: "alice", id: entry.id)).count, 244)
      try store.remove(owner: "alice", id: entry.id)
      XCTAssertTrue(try store.entries(owner: "alice").isEmpty)
    }
  #endif

}
