import Foundation
import CryptoKit
public enum ModelVerification {
  public static func valid(_ file: URL) throws -> Bool {
    let values = try file.resourceValues(forKeys: [.fileSizeKey])
    guard values.fileSize == 77_691_713 else { return false }
    let input = try FileHandle(forReadingFrom: file)
    defer { try? input.close() }
    var hash = SHA256()
    while let bytes = try input.read(upToCount: 65536), !bytes.isEmpty { hash.update(data: bytes) }
    return hash.finalize().map { String(format: "%02x", $0) }.joined() == "be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21"
  }
}
