import Foundation
import CryptoKit
public enum ModelVerification {
  public struct Spec {
    public let bytes: Int
    public let hash: String
    public let memoryBytes: UInt64
  }
  public static func spec(_ id: String) throws -> Spec {
    switch id {
    case "native-tiny": return Spec(bytes: 77691713, hash: "be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21", memoryBytes: 384*1024*1024)
    case "native-tiny-q5": return Spec(bytes: 32152673, hash: "818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7", memoryBytes: 384*1024*1024)
    case "native-small": return Spec(bytes: 190085487, hash: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb", memoryBytes: 768*1024*1024)
    case "native-medium": return Spec(bytes: 539212467, hash: "19fea4b380c3a618ec4723c3eef2eb785ffba0d0538cf43f8f235e7b3b34220f", memoryBytes: 1536*1024*1024)
    case "native-turbo": return Spec(bytes: 574041195, hash: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2", memoryBytes: 1536*1024*1024)
    default: throw TranscriptionFailure.invalidModel
    }
  }
  public static func requireCapacity(_ id: String, memory: UInt64, disk: UInt64, download: Bool) throws {
    let spec = try spec(id)
    if memory < spec.memoryBytes { throw ResourceFailure.memory }
    if download && disk < UInt64(spec.bytes) + 64*1024*1024 { throw ResourceFailure.storage }
  }
  public enum ResourceFailure: LocalizedError {
    case memory, storage
    public var errorDescription: String? {
      switch self {
      case .memory: return "Not enough available memory for this speech model. Close other apps or choose a smaller model."
      case .storage: return "Not enough free storage to download this speech model."
      }
    }
  }
  public static func valid(_ file: URL, modelId: String = "native-tiny") throws -> Bool {
    let spec = try spec(modelId)
    let values = try file.resourceValues(forKeys: [.fileSizeKey])
    guard values.fileSize == spec.bytes else { return false }
    let input = try FileHandle(forReadingFrom: file)
    defer { try? input.close() }
    var hash = SHA256()
    while let bytes = try input.read(upToCount: 65536), !bytes.isEmpty { hash.update(data: bytes) }
    return hash.finalize().map { String(format: "%02x", $0) }.joined() == spec.hash
  }
}
