# Maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when a new Swift or macOS version changes a fact below, or when the compiler contradicts the skill.

Observed on 2026-12-29 with Apple Swift 6.4.4, the macOS 27.3 SDK, and macOS 27.2.1.

| Fact | Used in | How to verify |
| --- | --- | --- |
| `-typecheck` misses `sending` errors | `SKILL.md`, finish gate | Compile a function that changes a class instance after passing it to a `@MainActor` function, with `-typecheck` and then `-emit-sil` |
| `swift format lint` exits 0 without `--strict` | `SKILL.md`, finish gate | Lint a file that contains a semicolon |
| A misspelled feature name is ignored | `references/concurrency.md` | `swiftc -enable-upcoming-feature Nonsense -typecheck FILE` |
| An ignored `AXError` gives no warning | `references/apple-interop.md` | Call `AXUIElementSetMessagingTimeout` without using the result |
| `as?` to `AXUIElement` does not compile | `references/apple-interop.md` | Compile the cast |
| `kAXTrustedCheckOptionPrompt` is rejected | `references/apple-interop.md` | Use the constant in Swift 6 mode |
| Swift 6.4 warns about a dropped throwing task | `references/concurrency.md` | Compile `Task { try await work() }` |
| Access to only some apps from macOS 27.3 | `references/apple-interop.md` | `AXUIElement.h` in the SDK, and [Apple Support](https://support.apple.com/en-us/149699) |
| Name of the permission in System Settings | `references/apple-interop.md` | [Apple Support](https://support.apple.com/en-us/148830) |
| Rules that are off by default | `references/gates.md` | `swift format dump-configuration` |
| When to use typed throws | `references/language.md` | [SE-0413](https://github.com/swiftlang/swift-evolution/blob/main/proposals/0413-typed-throws.md#when-to-use-typed-throws) |
| Naming rules | `references/language.md` | [API Design Guidelines](https://www.swift.org/documentation/api-design-guidelines/) |

After changing an asset, copy the files in `<skill-dir>/assets/` into a new package with one source file and one test per target, then run the finish gate and a release build.
