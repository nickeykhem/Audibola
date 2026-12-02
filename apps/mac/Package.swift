// swift-tools-version:5.9
// Audibola for macOS — native SwiftUI port of the RN app (see src/solo/* in
// the repo; each Swift file cites the JS file it ports).
import PackageDescription

let package = Package(
  name: "Audibola",
  platforms: [.macOS(.v14)],
  targets: [
    .executableTarget(
      name: "Audibola",
      path: "Sources/Audibola"
    ),
    .testTarget(
      name: "AudibolaTests",
      dependencies: ["Audibola"],
      path: "Tests/AudibolaTests"
    ),
  ]
)
