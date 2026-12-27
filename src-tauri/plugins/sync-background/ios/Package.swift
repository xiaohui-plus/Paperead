// swift-tools-version:5.7
import PackageDescription

let package = Package(
    name: "tauri-plugin-sync-background",
    platforms: [.iOS(.v15)],
    products: [.library(name: "tauri-plugin-sync-background", type: .static, targets: ["tauri-plugin-sync-background"])],
    dependencies: [.package(name: "Tauri", path: "../.tauri/tauri-api")],
    targets: [.target(name: "tauri-plugin-sync-background", dependencies: [.byName(name: "Tauri")], path: "Sources")]
)
