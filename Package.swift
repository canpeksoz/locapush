// swift-tools-version:5.9
// SwiftPM reads only the manifest at the root of a repository, so this one lets an app add LocapushKit
// by the repository's address. The package itself is in packages/locapush_swift, whose own manifest
// serves apps that copy that folder in. LocapushKit is under the MIT license in that folder: the AGPL
// license beside this file is for the server and the panel.
import PackageDescription

let package = Package(
  name: "LocapushKit",
  platforms: [.iOS(.v15), .macOS(.v12)],
  products: [
    .library(name: "LocapushKit", targets: ["LocapushKit"]),
    .executable(name: "locapush-fetch", targets: ["locapush-fetch"]),
  ],
  targets: [
    .target(name: "LocapushKit", path: "packages/locapush_swift/Sources/LocapushKit"),
    .executableTarget(
      name: "locapush-fetch", dependencies: ["LocapushKit"],
      path: "packages/locapush_swift/Sources/locapush-fetch"),
    .testTarget(
      name: "LocapushKitTests", dependencies: ["LocapushKit"],
      path: "packages/locapush_swift/Tests/LocapushKitTests"),
  ]
)
