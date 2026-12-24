import CryptoKit
import Darwin
import Foundation

public enum CaptureError: LocalizedError {
  case message(String)
  public var errorDescription: String? {
    if case .message(let text) = self { return text }
    return nil
  }
}

/// Separate file descriptors make flock work across both processes and threads.
/// Lock files are never unlinked: replacing an inode would split the lock domain.
final class CaptureLock {
  private var fd: Int32 = -1
  init(_ url: URL, wait: Bool = false) throws {
    fd = open(url.path, O_CREAT | O_RDWR | O_CLOEXEC, S_IRUSR | S_IWUSR)
    guard fd >= 0 else { throw CaptureError.message("Recording storage is unavailable") }
    guard flock(fd, LOCK_EX | (wait ? 0 : LOCK_NB)) == 0 else {
      close(fd)
      fd = -1
      throw CaptureError.message("Recording is still active. Stop it before continuing.")
    }
  }
  func release() {
    if fd >= 0 {
      flock(fd, LOCK_UN)
      close(fd)
      fd = -1
    }
  }
  deinit { release() }
}

public struct CaptureEntry: Codable {
  public let id: String
  public let sessionId: String
  public let partNumber: Int
  public var state: String
  public let createdAt: Double
  public var durationMs: Int
  public var error: String
}
public struct CaptureStatus: Codable {
  public var supported = true
  public var recording: Bool
  public var requesting: Bool
  public var durationMs: Int
  public var entries: [CaptureEntry]
  public var error: String
}
struct CaptureControl: Codable, Equatable {
  var owner = ""
  var armed: String?
  var expires: Double = 0
  var permittedSession: String?
}
struct CaptureProgress: Codable {
  var owner: String
  var sessionId: String
  var durationMs: Int
  var error: String
}

public final class CaptureStore {
  public let root: URL
  var beforeControlSave: () throws -> Void = {}
  public static let rate = 16000
  public static let partSamples = rate * 600
  public static let maxSamples = rate * 4 * 3600
  public init(root: URL) throws {
    self.root = root
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    var folder = root
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try folder.setResourceValues(values)
    #if os(iOS)
      try FileManager.default.setAttributes(
        [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
        ofItemAtPath: root.path)
    #endif
  }
  public static func ownerKey(_ owner: String) -> String {
    SHA256.hash(data: Data(owner.utf8)).map { String(format: "%02x", $0) }.joined()
  }
  func write<T: Encodable>(_ object: T, _ url: URL) throws {
    #if os(iOS)
      try JSONEncoder().encode(object).write(
        to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    #else
      try JSONEncoder().encode(object).write(to: url, options: .atomic)
    #endif
  }
  private func control<T>(_ action: (inout CaptureControl) throws -> T) throws -> T {
    let lock = try CaptureLock(root.appendingPathComponent("control.lock"), wait: true)
    defer { lock.release() }
    let url = root.appendingPathComponent("control.json")
    var value: CaptureControl
    if FileManager.default.fileExists(atPath: url.path) {
      value = try JSONDecoder().decode(CaptureControl.self, from: Data(contentsOf: url))
    } else {
      value = CaptureControl()
    }
    let before = value
    let result = try action(&value)
    if before != value {
      try beforeControlSave()
      try write(value, url)
    }
    return result
  }
  public func selectOwner(_ owner: String) throws {
    try control { value in
      let key = owner.isEmpty ? "" : Self.ownerKey(owner)
      if value.owner != key {
        try invalidate(value)
        value = CaptureControl(owner: key)
      }
    }
  }
  func requireOwner(_ owner: String) throws -> String {
    guard !owner.isEmpty else { throw CaptureError.message("Sign in before recording") }
    let key = Self.ownerKey(owner)
    try control { guard $0.owner == key else { throw CaptureError.message("Account changed") } }
    return key
  }
  public func arm(owner: String, now: Double = Date().timeIntervalSince1970) throws {
    let key = try requireOwner(owner)
    guard !isSessionLocked() else { throw CaptureError.message("Stop the current recording first") }
    try control { value in
      guard value.owner == key else { throw CaptureError.message("Account changed") }
      try invalidate(value)
      let nonce = UUID().uuidString
      try Data().write(to: permit(nonce), options: .atomic)
      value.armed = nonce
      value.expires = now + 120
      value.permittedSession = nil
    }
  }
  public func stop(owner: String) throws {
    let key = try requireOwner(owner)
    try control { value in
      guard value.owner == key else { throw CaptureError.message("Account changed") }
      try invalidate(value)
      value.armed = nil
      value.permittedSession = nil
    }
  }
  /// Called synchronously before any Savi playback, including lock-screen controls.
  public func stopBeforePlayback() throws {
    try control {
      try invalidate($0)
      $0.armed = nil
      $0.permittedSession = nil
    }
  }
  func consume(now: Double) throws -> (owner: String, session: String) {
    try control { value in
      guard !value.owner.isEmpty, let nonce = value.armed, hasPermit(nonce), now <= value.expires,
        now >= value.expires - 120
      else {
        throw CaptureError.message(
          "Open Savi and start a fresh recording before approving the broadcast")
      }
      value.armed = nil
      value.permittedSession = nonce
      return (value.owner, nonce)
    }
  }
  func allowed(owner: String, session: String) throws -> Bool {
    try control { $0.owner == owner && $0.permittedSession == session && hasPermit(session) }
  }
  func ended(session: String) throws {
    try control {
      if $0.permittedSession == session {
        try invalidate($0)
        $0.permittedSession = nil
      }
    }
  }
  // Unlinking a permit does not need space for a new control-file replacement.
  // Stop/signout therefore revoke capture even if a full disk rejects JSON writes.
  private func permit(_ session: String) -> URL { root.appendingPathComponent("permit-" + session) }
  private func hasPermit(_ session: String) -> Bool {
    UUID(uuidString: session) != nil && FileManager.default.fileExists(atPath: permit(session).path)
  }
  private func invalidate(_ value: CaptureControl) throws {
    for id in Set([value.armed, value.permittedSession].compactMap { $0 }) where hasPermit(id) {
      try FileManager.default.removeItem(at: permit(id))
    }
  }
  func sessionLock() throws -> CaptureLock {
    try CaptureLock(root.appendingPathComponent("session.lock"))
  }
  func isSessionLocked() -> Bool {
    do {
      let lock = try sessionLock()
      lock.release()
      return false
    } catch { return true }
  }
  func folder(key: String) throws -> URL {
    let url = root.appendingPathComponent(key, isDirectory: true)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
  }
  func paths(key: String, id: String) throws -> (audio: URL, metadata: URL, lock: URL) {
    guard UUID(uuidString: id) != nil else { throw CaptureError.message("Invalid recording") }
    let dir = try folder(key: key)
    return (
      dir.appendingPathComponent(id + ".wav"), dir.appendingPathComponent(id + ".json"),
      dir.appendingPathComponent(id + ".lock")
    )
  }
  public func entries(owner: String) throws -> [CaptureEntry] {
    let key = try requireOwner(owner)
    let urls = try FileManager.default.contentsOfDirectory(
      at: folder(key: key), includingPropertiesForKeys: nil)
    var output: [CaptureEntry] = []
    for url in urls where url.pathExtension == "json" {
      var entry = try JSONDecoder().decode(CaptureEntry.self, from: Data(contentsOf: url))
      if entry.state == "recording" {
        let paths = try paths(key: key, id: entry.id)
        if let lock = try? CaptureLock(paths.lock) {
          entry.state = "interrupted"
          if let bytes =
            (try? FileManager.default.attributesOfItem(atPath: paths.audio.path)[.size])
            as? NSNumber
          {
            entry.durationMs =
              max(0, min(Self.partSamples * 2, bytes.intValue - 44)) * 1000 / (Self.rate * 2)
          }
          lock.release()
        }
      }
      output.append(entry)
    }
    _ = try requireOwner(owner)
    return output.sorted {
      $0.createdAt == $1.createdAt ? $0.partNumber > $1.partNumber : $0.createdAt > $1.createdAt
    }
  }
  public func status(owner: String, now: Double = Date().timeIntervalSince1970) throws
    -> CaptureStatus
  {
    let key = try requireOwner(owner)
    let items = try entries(owner: owner)
    let progress = try? JSONDecoder().decode(
      CaptureProgress.self, from: Data(contentsOf: root.appendingPathComponent("progress.json")))
    let recording = progress?.owner == key && isSessionLocked()
    let requesting = try control {
      $0.owner == key && $0.armed.map { hasPermit($0) } == true && now <= $0.expires
    }
    return CaptureStatus(
      recording: recording, requesting: requesting,
      durationMs: recording ? progress?.durationMs ?? 0 : 0, entries: items,
      error: progress?.owner == key ? progress?.error ?? "" : "")
  }
  public func audio(owner: String, id: String) throws -> URL {
    let key = try requireOwner(owner)
    let paths = try paths(key: key, id: id)
    let lock = try CaptureLock(paths.lock)
    defer { lock.release() }
    let entry = try JSONDecoder().decode(CaptureEntry.self, from: Data(contentsOf: paths.metadata))
    if entry.state == "recording" { try CaptureWav.recover(paths.audio) }
    let size =
      try FileManager.default.attributesOfItem(atPath: paths.audio.path)[.size] as? NSNumber
    guard let size, size.intValue > 44, size.intValue <= Self.partSamples * 2 + 44 else {
      throw CaptureError.message("This recording has no usable audio")
    }
    _ = try requireOwner(owner)
    return paths.audio
  }
  public func remove(owner: String, id: String) throws {
    let key = try requireOwner(owner)
    let paths = try paths(key: key, id: id)
    let lock = try CaptureLock(paths.lock)
    defer { lock.release() }
    for url in [paths.audio, paths.metadata] where FileManager.default.fileExists(atPath: url.path)
    {
      try FileManager.default.removeItem(at: url)
    }
  }
}
