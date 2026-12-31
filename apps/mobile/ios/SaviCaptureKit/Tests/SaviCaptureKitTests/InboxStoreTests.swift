import Foundation
import XCTest
@testable import SaviCaptureKit

final class InboxStoreTests: XCTestCase {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  override func tearDownWithError() throws {
    if FileManager.default.fileExists(atPath: root.path) {
      try FileManager.default.removeItem(at: root)
    }
  }

  func testClosedSharePreservesOriginalAndRequiresActiveAccount() throws {
    let app = try InboxStore(root: root)
    XCTAssertThrowsError(try app.session())
    try app.selectOwner("alice")
    let share = try InboxStore(root: root)
    let first = try share.session()
    let text = Data("初めまして".utf8)
    try share.save(InputStream(data: text), suffix: "txt", source: "朝の話",
      capturedAt: 1700000000123, session: first)
    let reopened = try InboxStore(root: root)
    try reopened.selectOwner("alice")
    try reopened.save(InputStream(data: text), suffix: "txt", source: "retry",
      capturedAt: 1700000000567, session: first)
    let entries = try reopened.list(owner: "alice")
    XCTAssertEqual(entries.count, 1)
    let saved = try XCTUnwrap(entries.first)
    XCTAssertEqual(saved.source, "朝の話")
    XCTAssertEqual(saved.capturedAt, 1700000000123)
    XCTAssertEqual(try Data(contentsOf: saved.url), text)
    XCTAssertEqual(saved.id, CaptureStore.ownerKey("初めまして") + ".txt")
    try reopened.selectOwner("bob")
    XCTAssertThrowsError(try reopened.list(owner: "alice"))
    XCTAssertTrue(try reopened.list(owner: "bob").isEmpty)
    XCTAssertThrowsError(try reopened.remove(owner: "alice", id: saved.id))
    try reopened.selectOwner("alice")
    XCTAssertThrowsError(try share.save(InputStream(data: Data("other".utf8)),
      suffix: "txt", source: "a", capturedAt: 1, session: first))
    XCTAssertThrowsError(try reopened.remove(owner: "alice", id: "../control.json"))
    try reopened.remove(owner: "alice", id: saved.id)
    try reopened.remove(owner: "alice", id: saved.id)
    XCTAssertFalse(FileManager.default.fileExists(atPath: saved.url.path))
    XCTAssertTrue(try reopened.list(owner: "alice").isEmpty)
    try reopened.selectOwner("")
    XCTAssertThrowsError(try share.session())
  }

  func testInterruptionAndChangingAccountBeforeCommit() throws {
    let store = try InboxStore(root: root)
    try store.selectOwner("a")
    let ticket = try store.session()
    let data = Data("subtitles".utf8)
    func save() throws {
      try store.save(InputStream(data: data), suffix: "srt", source: "local.srt",
        capturedAt: 1, session: ticket)
    }
    store.beforePublish = { throw CocoaError(.fileWriteOutOfSpace) }
    XCTAssertThrowsError(try save())
    XCTAssertTrue(try store.list(owner: "a").isEmpty)
    store.beforePublish = {}
    try save()
    try save()
    XCTAssertEqual(try store.list(owner: "a").count, 1)
    let other = try InboxStore(root: root)
    store.beforePublish = {
      try other.selectOwner("b")
      try other.selectOwner("a")
    }
    XCTAssertThrowsError(try store.save(InputStream(data: Data([1])), suffix: "pdf",
      source: "x", capturedAt: 1, session: ticket))
    XCTAssertEqual(try other.list(owner: "a").count, 1)
  }

  func testLimitsTypesAndMetadata() throws {
    let store = try InboxStore(root: root)
    try store.selectOwner("a")
    let ticket = try store.session()
    func save(_ bytes: Data, _ ext: String, _ source: String = "../private") throws {
      try store.save(InputStream(data: bytes), suffix: ext, source: source,
        capturedAt: 1, session: ticket)
    }
    XCTAssertThrowsError(try save(Data(), "txt"))
    XCTAssertThrowsError(try save(Data([1]), "mov"))
    XCTAssertThrowsError(try save(Data(repeating: 1, count: 16 * 1048576 + 1), "pdf"))
    XCTAssertThrowsError(try save(Data(repeating: 2, count: 32 * 1048576 + 1), "wav"))
    XCTAssertTrue(try store.list(owner: "a").isEmpty)
    for (index, ext) in InboxStore.suffixes.sorted().enumerated() {
      try save(Data([UInt8(index)]), ext)
    }
    let rows = try store.list(owner: "a")
    XCTAssertEqual(rows.count, 11)
    XCTAssertTrue(rows.allSatisfy { $0.source.isEmpty })
    for index in rows.count..<30 {
      try save(Data([UInt8(index)]), "txt")
    }
    XCTAssertThrowsError(try save(Data([40]), "txt"))
    try save(Data([29]), "txt")
    XCTAssertEqual(try store.list(owner: "a").count, 30)
  }

  func testFileOnlyProvidersAndPlainTextOnDisk() throws {
    let store = try InboxStore(root: root)
    try store.selectOwner("a")
    let ticket = try store.session()
    let directory = root.appendingPathComponent("provider")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    for name in ["Book.PDF", "Passage.txt", "Captions.srt", "Memo.m4a", "Photo.jpeg"] {
      let url = directory.appendingPathComponent(name)
      try Data(name.utf8).write(to: url)
      try store.saveProviderFile(url, source: "", capturedAt: 1, session: ticket)
      try FileManager.default.removeItem(at: url)
    }
    let entries = try store.list(owner: "a")
    XCTAssertEqual(Set(entries.map { $0.url.pathExtension }), ["pdf", "txt", "srt", "m4a", "jpg"])
    for entry in entries {
      XCTAssertEqual(try Data(contentsOf: entry.url), Data(entry.source.utf8))
    }
    let movie = directory.appendingPathComponent("Video.mov")
    try Data([1]).write(to: movie)
    for url in [movie, URL(string: "https://example.test/book.pdf")!,
                URL(string: "file://example.test/book.pdf")!] {
      XCTAssertThrowsError(try store.saveProviderFile(url, source: "file.pdf",
        capturedAt: 1, session: ticket))
    }
    XCTAssertEqual(try store.list(owner: "a").count, 5)
  }
}
