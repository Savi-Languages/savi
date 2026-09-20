// swift-tools-version: 5.9
import PackageDescription
let package = Package(name: "SaviCaptureKit", platforms: [.iOS("16.4"), .macOS("13.3")],
  products: [.library(name: "SaviCaptureKit", targets: ["SaviCaptureKit"])],
  targets: [.target(name: "SaviCaptureKit"), .testTarget(name: "SaviCaptureKitTests", dependencies: ["SaviCaptureKit"])])
