// swift-tools-version: 5.9
import PackageDescription
let package = Package(
  name: "SaviTranscription",
  platforms: [.iOS("16.4"), .macOS("13.3")],
  products: [.library(name: "SaviTranscription", targets: ["SaviTranscription"])],
  targets: [
    .binaryTarget(name: "whisper", url: "https://github.com/ggml-org/whisper.cpp/releases/download/v1.7.6/whisper-v1.7.6-xcframework.zip", checksum: "9fcb28106d0b94a525e59bec057e35b57033195ac7408d7e1ab8e4b597cdfeb5"),
    .target(name: "SaviTranscription", dependencies: ["whisper"]),
    .testTarget(name: "SaviTranscriptionTests", dependencies: ["SaviTranscription"]),
  ]
)
