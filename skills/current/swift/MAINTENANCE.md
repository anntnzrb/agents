# swift maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when `swift --version` reports a newer minor release than the one below, when a new macOS SDK is installed, when the compiler contradicts the skill, or when the user asks to update the skill.

Nothing reports these changes automatically. `UPSTREAM.json` follows one repository, and this skill has five community sources plus Swift, swift-format, and the macOS SDK. The version note in step 1 of `SKILL.md` makes an agent with a newer compiler mention that this procedure is due.

Observed on 2026-12-29 with Apple Swift 6.4.4, swift-format 6.4.4, the macOS 27.3 SDK, and macOS 27.2.1.

## Official sources

These decide what is true. Check them first.

| Source | Read | Skip |
| --- | --- | --- |
| [Swift changelog](https://github.com/swiftlang/swift/blob/main/CHANGELOG.md) | The sections after the observed version | "Swift (next)" and any version that is not in a released toolchain |
| [swift-format releases](https://github.com/swiftlang/swift-format/releases) | New, renamed, or removed rules, and changed defaults | Changes to its own API |
| macOS SDK, under `xcrun --show-sdk-path` | `AXUIElement.h`, `AXError.h`, and `usr/include/dispatch/source.h` | Frameworks that the skill does not name |

## Community sources

These suggest topics. [NOTICE.md](NOTICE.md) holds the commit that was read for each one, and is the only place for the pins.

| Repository | Read | Skip |
| --- | --- | --- |
| `tenequm/skills` | In `skills/swift-dev/`: `CHANGELOG.md`, `SKILL.md`, and the `concurrency-*`, `macos-appkit-interop`, `macos-system-integration`, `spm-and-builds`, and `testing` references | The iOS, SwiftUI, SwiftData, audio, and distribution references |
| `twostraws/swift-concurrency-agent-skill` | `swift-concurrency-pro/SKILL.md` and `swift-concurrency-pro/references/` | `agents/`, `assets/` |
| `twostraws/swift-testing-agent-skill` | `swift-testing-pro/SKILL.md` and `swift-testing-pro/references/` | `agents/`, `assets/` |
| `emilkowalski/skills` | `skills/write-swift/` | Every other skill |
| `AvdLee/Swift-Concurrency-Agent-Skill` | `skills/swift-concurrency/SKILL.md` and `skills/swift-concurrency/references/` | `core-data.md`, `glossary.md` |

## Facts to verify again

Compile single files with the `swiftc` command in the finish gate of `SKILL.md`, unless the row says otherwise.

| Fact | Used in | How to verify |
| --- | --- | --- |
| `-typecheck` misses `sending` errors | `SKILL.md`, finish gate | Compile a function that changes a class instance after passing it to a `@MainActor` function, with `-typecheck` and then `-emit-sil` |
| `swift format lint` exits 0 without `--strict` | `SKILL.md`, finish gate | Lint a file that contains a semicolon |
| Without a configuration, the linter expects two-space indentation | `SKILL.md`, finish gate | `swift format dump-configuration` |
| A misspelled feature name is ignored | `references/concurrency.md` | `swiftc -enable-upcoming-feature Nonsense -typecheck FILE` |
| `ApproachableConcurrency` works, but `-print-supported-features` omits it | `references/concurrency.md`, `assets/Package.swift` | Enable it for a file that tests `#if hasFeature(NonisolatedNonsendingByDefault)` and `#if hasFeature(InferIsolatedConformances)` |
| The compiler can accept a C callback that touches main-actor state | `references/concurrency.md` | Return an `AXObserverCallback` closure that changes main-actor state from a `@MainActor` function |
| Swift 6.4 warns about a dropped throwing task | `references/concurrency.md` | Compile `Task { try await work() }` |
| An ignored `AXError` gives no warning | `references/apple-interop.md` | Call `AXUIElementSetMessagingTimeout` without using the result |
| `as?` to `AXUIElement` does not compile | `references/apple-interop.md` | Compile the cast |
| `kAXTrustedCheckOptionPrompt` is rejected | `references/apple-interop.md` | Use the constant in Swift 6 mode |
| A watched descriptor may be closed only after the cancel handler of its source runs | `references/apple-interop.md` | `dispatch_source_set_cancel_handler` in `dispatch/source.h`. Closing early crashed in about 1 of 260 runs on a slow machine, so a passing run proves nothing |
| A suspended source runs its cancel handler only after `resume()` | `references/apple-interop.md` | Suspend and cancel a source on a pipe, wait, then resume it |
| Access to only some apps from macOS 27.3 | `references/apple-interop.md` | `AXUIElement.h` in the SDK, and [Apple Support](https://support.apple.com/en-us/149699) |
| Name of the permission in System Settings | `references/apple-interop.md` | [Apple Support](https://support.apple.com/en-us/148830) |
| Rules that are off by default | `references/gates.md` | `swift format dump-configuration` |
| `.macOS(.v27)` needs tools version 6.4 | `references/gates.md`, `assets/Package.swift` | Build the template with tools version 6.3 |
| `@diagnose` silences one warning group | `references/gates.md` | Call a deprecated function from a function marked `@diagnose(DeprecatedDeclaration, as: ignored, reason: "test")` |
| When to use typed throws | `references/language.md` | [SE-0413](https://github.com/swiftlang/swift-evolution/blob/main/proposals/0413-typed-throws.md#when-to-use-typed-throws) |
| Naming rules | `references/language.md` | [API Design Guidelines](https://www.swift.org/documentation/api-design-guidelines/) |

## Update procedure

1. Compare the installed versions with the observed ones, and read the official sources for the versions in between. List each change that touches a statement in the skill.
2. Verify every row above with the new toolchain. Never carry a result forward.
3. For each community source, list what changed since its pin, limited to the "Read" paths:

   ```text
   gh api repos/<owner>/<repo>/compare/<pin>...HEAD --jq '.files[].filename'
   ```

4. Treat a community change as a lead. Use it only when the compiler or an official source confirms it, and write it in your own words. If you copy text, follow "Licensing" in `docs/skills.md` of the agents repository.
5. Edit the reference that owns the fact. Delete advice that the compiler now enforces.
6. After changing an asset, copy the files in `<skill-dir>/assets/` into a new package with one source file and one test per target, then run the finish gate and a release build.
7. When advice changes, give an agent without other context a task that needs it, with the old and the new text. Judge the result by running it. For Accessibility code, replace the API with a fake library so that no window moves.
8. Update the observed line here, the version in step 1 of `SKILL.md`, and the commits and read date in `NOTICE.md` together. Then run the checks:

   ```text
   uv run --script <galeno-dir>/scripts/cli.py quick-validate <skill-dir>
   uv run --script <galeno-dir>/scripts/cli.py lint <skill-dir>
   ```
