# Package settings and gates

## New package
Copy `<skill-dir>/assets/Package.swift`, and copy `<skill-dir>/assets/swift-format.json` to `.swift-format`. Rename the targets, and set `platforms` to the real minimum.

| Setting | Why |
| --- | --- |
| Tools version 6.0 or later | Turns on Swift 6 language mode, so data races are errors |
| `.treatAllWarnings(as: .error)` | Agents ignore warnings |
| `.strictMemorySafety()` | Marks every unsafe expression |
| `ExistentialAny` | Makes `any` visible |
| `InternalImportsByDefault` | An import is not part of the public API unless marked `public` |
| `MemberImportVisibility` | Each file imports what it uses |
| `ApproachableConcurrency` | Turns on the current isolation rules together |
| `.defaultIsolation(MainActor.self)` | App target only |

- `.macOS(.v27)` needs tools version 6.4.
- `.unsafeFlags` stops other packages from depending on a tagged version.
- Commit `Package.resolved` for apps and tools.

## Existing package
Do not add these settings unasked. Turn on one at a time, in its own change, and fix the code before the next one.

## Formatter and linters
- `swift format` comes with the toolchain and also lints. Several useful rules are off by default, including `NeverForceUnwrap`, `NeverUseForceTry`, and `NeverUseImplicitlyUnwrappedOptionals`. The bundled configuration turns them on.
- Add SwiftLint or Periphery only when the user asks. SwiftLint has more rules. Periphery finds unused code, which the compiler does not report outside a function.
- Exempt a declaration from one warning with `@diagnose(GroupID, as: ignored, reason: "...")` in Swift 6.4. Never relax the whole target.

## Keep the core pure
The compiler does not stop a target from adding an import. When a target must stay free of Apple frameworks, have CI fail on an `import` in its folder.

## CI
- Pin the Xcode or toolchain version, and print `swift --version`.
- Run the finish gate from `SKILL.md`, then a release build, because optimization changes object lifetimes.
- Hosted Macs do not have the user's permissions. Report tests that need them as not run.
