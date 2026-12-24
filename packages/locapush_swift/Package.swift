// swift-tools-version:5.9
import PackageDescription

let package = Package(
  name: "LocapushKit",
  platforms: [.iOS(.v15), .macOS(.v12)],
  products: [
    .library(name: "LocapushKit", targets: ["LocapushKit"]),
    .executable(name: "locapush-fetch", targets: ["locapush-fetch"]),
  ],
  targets: [
    .target(name: "LocapushKit"),
    .executableTarget(name: "locapush-fetch", dependencies: ["LocapushKit"]),
    .testTarget(name: "LocapushKitTests", dependencies: ["LocapushKit"]),
  ]
)
