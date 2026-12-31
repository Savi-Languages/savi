import CryptoKit
import Foundation

/// Only the containing app selects an account. An extension gets a ticket
/// before asking a provider for bytes, even when the app isn't running.
public final class InboxStore {
  public struct Session: Codable, Equatable {
    fileprivate let owner: String
    fileprivate let generation: UUID
  }

  public struct Entry {
    public let id: String
    public let url: URL
    public let source: String
    public let capturedAt: Int64
  }

  private struct Metadata: Codable {
    let source: String
    let capturedAt: Int64
  }

  public static let suffixes: Set<String> = [
    "txt", "srt", "vtt", "pdf", "jpg", "png", "wav", "mp3", "m4a", "ogg", "flac",
  ]
  private static let audio: Set<String> = ["wav", "mp3", "m4a", "ogg", "flac"]
  private let storage: CaptureStore
  private let fm = FileManager.default
  private var root: URL { storage.root }
  private var control: URL { root.appendingPathComponent("selected.json") }
  private var writer: URL { root.appendingPathComponent("writer.lock") }
  private var partial: URL { root.appendingPathComponent("partial", isDirectory: true) }
  var beforePublish: () throws -> Void = {}

  #if os(iOS)
  public static func shared() throws -> InboxStore {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "SaviInboxGroup") as? String,
      let root = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
    else { throw CaptureError.message("Sharing is unavailable in this installation.") }
    return try InboxStore(root: root.appendingPathComponent("files/inbox", isDirectory: true))
  }
  #endif

  public init(root: URL) throws {
    // Reuse backup exclusion and file protection, in an independent app group.
    storage = try CaptureStore(root: root)
    if let lock = try? CaptureLock(writer) {
      defer { lock.release() }
      if fm.fileExists(atPath: partial.path) { try fm.removeItem(at: partial) }
    }
  }

  private func locked<T>(_ action: () throws -> T) throws -> T {
    let lock = try CaptureLock(root.appendingPathComponent("inbox.lock"), wait: true)
    defer { lock.release() }
    return try action()
  }

  private func selected() throws -> Session? {
    guard fm.fileExists(atPath: control.path) else { return nil }
    return try JSONDecoder().decode(Session.self, from: Data(contentsOf: control))
  }

  public func selectOwner(_ owner: String) throws {
    try locked {
      if owner.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        if fm.fileExists(atPath: control.path) { try fm.removeItem(at: control) }
        return
      }
      let key = CaptureStore.ownerKey(owner)
      if try selected()?.owner != key {
        try storage.write(Session(owner: key, generation: UUID()), control)
      }
    }
  }

  public func session() throws -> Session {
    try locked {
      guard let ticket = try selected() else {
        throw CaptureError.message("Open Soak and sign in before sharing.")
      }
      return ticket
    }
  }

  private func directory(_ owner: String) throws -> URL {
    let key = CaptureStore.ownerKey(owner)
    guard !owner.isEmpty, try selected()?.owner == key else {
      throw CaptureError.message("Account changed. Open Soak and share again.")
    }
    let folder = root.appendingPathComponent(key, isDirectory: true)
    try fm.createDirectory(at: folder, withIntermediateDirectories: true)
    return folder
  }

  private func valid(_ id: String) -> Bool {
    let parts = id.split(separator: ".", omittingEmptySubsequences: false)
    return parts.count == 2 && parts[0].count == 64 &&
      parts[0].allSatisfy { "0123456789abcdef".contains($0) } &&
      Self.suffixes.contains(String(parts[1]))
  }

  private func items(in folder: URL) throws -> [String] {
    try fm.contentsOfDirectory(atPath: folder.path).filter(valid)
  }

  public func list(owner: String) throws -> [Entry] {
    try locked {
      let folder = try directory(owner)
      return try items(in: folder).map { id in
        let item = folder.appendingPathComponent(id)
        let metadata = try? JSONDecoder().decode(Metadata.self,
          from: Data(contentsOf: item.appendingPathComponent("metadata.json")))
        return Entry(id: id, url: item.appendingPathComponent(id),
          source: metadata?.source ?? "", capturedAt: metadata?.capturedAt ?? 0)
      }.sorted { $0.capturedAt > $1.capturedAt }
    }
  }

  public func remove(owner: String, id: String) throws {
    try locked {
      guard valid(id) else { throw CaptureError.message("Invalid share.") }
      let item = try directory(owner).appendingPathComponent(id)
      if fm.fileExists(atPath: item.path) { try fm.removeItem(at: item) }
    }
  }

  private func displayName(_ name: String) -> String {
    let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
    let unsafe = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "\\/:?#"))
    if trimmed.count > 240 || trimmed.rangeOfCharacter(from: unsafe) != nil { return "" }
    return trimmed
  }

  /// Use only an attachment supplied by the provider, never a link decoded
  /// from the shared passage. Copy it before the provider callback returns.
  public func saveProviderFile(_ url: URL, source: String, capturedAt: Int64,
    session: Session) throws {
    guard url.isFileURL, (url.host ?? "").isEmpty || url.host == "localhost" else {
      throw CaptureError.message("Choose a local file or share a web link as text.")
    }
    let ext = url.pathExtension.lowercased()
    let suffix = ext == "jpeg" ? "jpg" : ext
    guard Self.suffixes.contains(suffix) else {
      throw CaptureError.message("Unsupported file. Share text, subtitles, a PDF, PNG, JPEG or audio.")
    }
    let scoped = url.startAccessingSecurityScopedResource()
    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
    let temporary = fm.temporaryDirectory.resolvingSymlinksInPath().path + "/"
    let local = url.resolvingSymlinksInPath()
    guard scoped || local.path.hasPrefix(temporary),
      try local.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true,
      let stream = InputStream(url: local)
    else { throw CaptureError.message("Cannot read this file. Share it again from Files.") }
    try save(stream, suffix: suffix, source: source.isEmpty ? url.lastPathComponent : source,
      capturedAt: capturedAt, session: session)
  }

  public func save(_ stream: InputStream, suffix: String, source: String,
    capturedAt: Int64, session ticket: Session) throws {
    guard Self.suffixes.contains(suffix) else {
      throw CaptureError.message("Unsupported file type.")
    }
    guard try session() == ticket else { throw CaptureError.message("Account changed.") }
    // Serialize writers without holding the account lock during provider I/O.
    let lock = try CaptureLock(writer, wait: true)
    defer { lock.release() }
    if fm.fileExists(atPath: partial.path) { try fm.removeItem(at: partial) }
    try fm.createDirectory(at: partial, withIntermediateDirectories: false)
    defer { try? fm.removeItem(at: partial) }
    let id = try copy(stream, suffix: suffix)
    let metadata = Metadata(source: displayName(source), capturedAt: capturedAt)
    try storage.write(metadata, partial.appendingPathComponent("metadata.json"))
    try beforePublish()
    try locked {
      guard try selected() == ticket else {
        throw CaptureError.message("Account changed. Check Soak and share again.")
      }
      let folder = root.appendingPathComponent(ticket.owner)
      try fm.createDirectory(at: folder, withIntermediateDirectories: true)
      let destination = folder.appendingPathComponent(id)
      if fm.fileExists(atPath: destination.path) { return }
      guard try items(in: folder).count < 30 else {
        throw CaptureError.message("Inbox full. Review or remove a share in Soak first.")
      }
      try fm.moveItem(at: partial, to: destination)
    }
  }

  private func copy(_ stream: InputStream, suffix: String) throws -> String {
    let temp = partial.appendingPathComponent("payload")
    guard fm.createFile(atPath: temp.path, contents: nil) else {
      throw CaptureError.message("Cannot save the share. Check available storage.")
    }
    let output = try FileHandle(forWritingTo: temp)
    stream.open()
    defer { stream.close(); try? output.close() }
    let limit = Self.audio.contains(suffix) ? 32 : 16
    var total = 0
    var hash = SHA256()
    var bytes = [UInt8](repeating: 0, count: 32768)
    while true {
      let count = stream.read(&bytes, maxLength: 32768)
      guard count >= 0 else { throw CaptureError.message("Read interrupted. Try again.") }
      if count == 0 { break }
      total += count
      guard total <= limit * 1048576 else {
        throw CaptureError.message("File exceeds \(limit) MiB.")
      }
      let data = Data(bytes.prefix(count))
      hash.update(data: data)
      try output.write(contentsOf: data)
    }
    guard total > 0 else { throw CaptureError.message("The shared file is empty.") }
    try output.synchronize()
    let id = hash.finalize().map { String(format: "%02x", $0) }.joined() + "." + suffix
    try fm.moveItem(at: temp, to: partial.appendingPathComponent(id))
    return id
  }
}
