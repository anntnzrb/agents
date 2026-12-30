// swift-tools-version: 6.4
import PackageDescription

let strict: [SwiftSetting] = [
    .treatAllWarnings(as: .error),
    .strictMemorySafety(),
    .enableUpcomingFeature("ApproachableConcurrency"),
    .enableUpcomingFeature("ExistentialAny"),
    .enableUpcomingFeature("InternalImportsByDefault"),
    .enableUpcomingFeature("MemberImportVisibility"),
]

let package = Package(
    name: "Example",
    platforms: [.macOS(.v27)],
    products: [
        .executable(name: "example", targets: ["example"])
    ],
    targets: [
        .target(name: "ExampleCore", swiftSettings: strict),
        .executableTarget(
            name: "example",
            dependencies: ["ExampleCore"],
            swiftSettings: strict + [.defaultIsolation(MainActor.self)]
        ),
        .testTarget(
            name: "ExampleCoreTests",
            dependencies: ["ExampleCore"],
            swiftSettings: strict
        ),
    ]
)
