import Foundation

/// The extension holds the session and current part locks until final metadata is durable.
/// Completed parts are immutable; an extension crash leaves a repairable, bounded WAV.
public final class CaptureSession {
  let store: CaptureStore
  let owner: String
  public let sessionId: String
  let started: Double
  let partLimit: Int
  let totalLimit: Int
  private var lifetime: CaptureLock?
  private var partLock: CaptureLock?
  private var writer: CaptureWav?
  private var entry: CaptureEntry?
  private var metadata: URL?
  private var count = 0
  private var part = 0
  private var lastCheckpoint = 0
  private var finished = false
  var beforePart: () throws -> Void = {}
  public var durationMs: Int { count * 1000 / CaptureStore.rate }
  public var reachedLimit: Bool { count >= totalLimit }
  public init(
    store: CaptureStore, now: Double = Date().timeIntervalSince1970,
    partSamples: Int = CaptureStore.partSamples, maxSamples: Int = CaptureStore.maxSamples
  ) throws {
    guard partSamples > 0, partSamples <= CaptureStore.partSamples,
      maxSamples > 0, maxSamples <= CaptureStore.maxSamples
    else { throw CaptureError.message("Invalid recording limit") }
    let lock = try store.sessionLock()
    let intent = try store.consume(now: now)
    self.store = store
    owner = intent.owner
    sessionId = intent.session
    started = now
    partLimit = partSamples
    totalLimit = maxSamples
    lifetime = lock
    try progress()
  }
  public func isAllowed(now: Double = Date().timeIntervalSince1970) throws -> Bool {
    guard !finished, !reachedLimit, now >= started, now < started + 4 * 3600 else { return false }
    return try store.allowed(owner: owner, session: sessionId)
  }
  public func append(_ samples: [Int16], now: Double = Date().timeIntervalSince1970) throws {
    guard try isAllowed(now: now) else { throw CaptureError.message("Recording stopped") }
    try writeSamples(samples, now: now)
  }
  private func writeSamples(_ samples: [Int16], now: Double) throws {
    var offset = 0
    while offset < samples.count && count < totalLimit {
      if writer == nil { try beginPart(now: now) }
      guard let writer else { throw CaptureError.message("Recording storage is unavailable") }
      let accepted = min(samples.count - offset, partLimit - writer.samples, totalLimit - count)
      try writer.append(samples[offset..<(offset + accepted)])
      count += accepted
      offset += accepted
      if writer.samples == partLimit { try finishPart() }
      if count - lastCheckpoint >= CaptureStore.rate {
        try checkpoint()
        lastCheckpoint = count
      }
    }
  }
  private func beginPart(now: Double) throws {
    try beforePart()
    let free =
      try FileManager.default.attributesOfFileSystem(forPath: store.root.path)[.systemFreeSize]
      as? NSNumber
    guard let free, free.int64Value >= Int64(partLimit * 2 + 16 * 1024 * 1024) else {
      throw CaptureError.message("Not enough storage for the next recording part")
    }
    let id = UUID().uuidString
    let paths = try store.paths(key: owner, id: id)
    let lock = try CaptureLock(paths.lock)
    let next = try CaptureWav(paths.audio)
    part += 1
    let record = CaptureEntry(
      id: id, sessionId: sessionId, partNumber: part, state: "recording",
      createdAt: now * 1000, durationMs: 0, error: "")
    do { try store.write(record, paths.metadata) } catch {
      try? next.finish()
      try? FileManager.default.removeItem(at: paths.audio)
      throw error
    }
    writer = next
    entry = record
    metadata = paths.metadata
    partLock = lock
  }
  private func checkpoint() throws {
    if let writer, var entry, let metadata {
      try writer.checkpoint()
      entry.durationMs = writer.samples * 1000 / CaptureStore.rate
      try store.write(entry, metadata)
      self.entry = entry
    }
    try progress()
  }
  private func progress(error: String = "") throws {
    try store.write(
      CaptureProgress(owner: owner, sessionId: sessionId, durationMs: durationMs, error: error),
      store.root.appendingPathComponent("progress.json"))
  }
  private func finishPart(error: String = "") throws {
    guard let writer, var entry, let metadata else { return }
    try writer.finish()
    entry.durationMs = writer.samples * 1000 / CaptureStore.rate
    entry.state = error.isEmpty ? (writer.audible ? "ready" : "silent") : "error"
    entry.error = error
    try store.write(entry, metadata)
    self.writer = nil
    self.entry = nil
    self.metadata = nil
    partLock?.release()
    partLock = nil
  }
  public func finish(buffered: [Int16] = [], error: String = "") throws {
    guard !finished else { return }
    defer {
      finished = true
      writer = nil
      partLock?.release()
      partLock = nil
      lifetime?.release()
      lifetime = nil
    }
    // Only the converter tail of already accepted audio may be passed here.
    guard buffered.count <= CaptureStore.rate * 2 else {
      throw CaptureError.message("Invalid converter tail")
    }
    try writeSamples(buffered, now: Date().timeIntervalSince1970)
    try finishPart(error: error)
    try progress(error: error)
    try store.ended(session: sessionId)
  }
}

final class CaptureWav {
  private let file: FileHandle
  private(set) var samples = 0
  private var energy: Double = 0
  private var closed = false
  var audible: Bool { samples > 0 && sqrt(energy / Double(samples)) >= 0.0001 }
  init(_ url: URL) throws {
    guard FileManager.default.createFile(atPath: url.path, contents: nil) else {
      throw CaptureError.message("Could not create recording")
    }
    #if os(iOS)
      try FileManager.default.setAttributes(
        [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
        ofItemAtPath: url.path)
    #endif
    file = try FileHandle(forUpdating: url)
    try checkpoint()
  }
  func append(_ input: ArraySlice<Int16>) throws {
    var bytes = Data(capacity: input.count * 2)
    for sample in input {
      var value = sample.littleEndian
      withUnsafeBytes(of: &value) { bytes.append(contentsOf: $0) }
      let x = Double(sample) / 32768
      energy += x * x
    }
    try file.write(contentsOf: bytes)
    samples += input.count
  }
  static func header(_ bytes: Int) -> Data {
    var data = Data()
    func ascii(_ text: String) { data.append(contentsOf: text.utf8) }
    func u32(_ value: UInt32) {
      var n = value.littleEndian
      withUnsafeBytes(of: &n) { data.append(contentsOf: $0) }
    }
    func u16(_ value: UInt16) {
      var n = value.littleEndian
      withUnsafeBytes(of: &n) { data.append(contentsOf: $0) }
    }
    ascii("RIFF")
    u32(UInt32(36 + bytes))
    ascii("WAVEfmt ")
    u32(16)
    u16(1)
    u16(1)
    u32(16000)
    u32(32000)
    u16(2)
    u16(16)
    ascii("data")
    u32(UInt32(bytes))
    return data
  }
  func checkpoint() throws {
    try file.seek(toOffset: 0)
    try file.write(contentsOf: Self.header(samples * 2))
    try file.seek(toOffset: UInt64(44 + samples * 2))
  }
  func finish() throws {
    if !closed {
      try checkpoint()
      try file.synchronize()
      try file.close()
      closed = true
    }
  }
  static func recover(_ url: URL) throws {
    let file = try FileHandle(forUpdating: url)
    defer { try? file.close() }
    let size = try file.seekToEnd()
    guard size > 44, size <= UInt64(CaptureStore.partSamples * 2 + 44) else {
      throw CaptureError.message("No recoverable audio")
    }
    let bytes = Int(size - 44) / 2 * 2
    try file.truncate(atOffset: UInt64(44 + bytes))
    try file.seek(toOffset: 0)
    try file.write(contentsOf: header(bytes))
    try file.synchronize()
  }
  deinit { if !closed { try? file.close() } }
}
