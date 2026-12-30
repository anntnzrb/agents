---
name: swift
description: "Use when writing, reviewing, or testing Swift, .swift files, Package.swift, SwiftPM, Swift 6 concurrency errors, or AppKit and C interop on macOS."
license: AGPL-3.0-or-later
metadata:
  author: anntnzrb
---

# Swift

Swift 6 language mode for macOS apps, command-line tools, and libraries. SwiftUI view design, iOS, App Store distribution, and server frameworks are out of scope.

## Workflow

1. **Detect.** Run `swift --version`. Read `Package.swift` or the Xcode build settings for the language mode, default actor isolation, upcoming features, warning policy, and minimum OS. Project settings win over the defaults here. Advice about isolation is wrong without them. This skill was checked with Swift 6.4. With a newer version, trust the compiler over the skill and tell the user that the skill is due for maintenance.
2. **Model.** Write the domain types, the states, and the failures before the logic.
3. **Implement** the change in the module that owns the behavior. Code that compiles can still break what its own comments and names promise. Fix that too when it is in the code that you change.
4. **Look up.** Before using an unfamiliar Apple API, read its declaration and comments in the installed SDK header or `.swiftinterface`. Apple's website and training data lag behind the SDK.
5. **Verify** with the finish gate, then run the changed path once.

## Required follow-up reads

| Need | Read | When |
| --- | --- | --- |
| Types, errors, naming, and language traps | [references/language.md](references/language.md) | Always |
| Actors, `Sendable`, tasks, callbacks | [references/concurrency.md](references/concurrency.md) | The code uses `async`, tasks, actors, threads, or callbacks, or a concurrency diagnostic appears |
| C functions, pointers, Core Foundation, Accessibility | [references/apple-interop.md](references/apple-interop.md) | The code calls a C or Core Foundation API, passes a pointer, or controls other apps |
| Swift Testing, properties, exit tests | [references/testing.md](references/testing.md) | Adding or changing tests |
| Package settings, formatter, linters, CI | [references/gates.md](references/gates.md) | Creating a package, changing gates, or a gate behaves unexpectedly |

## Defaults

- Start synchronous and on one actor. Add `async` to wait, `@concurrent` for measured CPU work, and an `actor` for state that really lives off the main actor. Stop at the first level that works.
- Use `struct` and `enum`. Use a `final class` for identity, a shared lifetime, or an Apple API that requires one.
- Use concrete types. Add a protocol when a second real implementation exists or a boundary needs a test double.
- Keep decisions in a target that imports no Apple framework. Let a thin target read events and call macOS.
- Use the standard library and the system frameworks before a package.
- For a new package, start from [assets/Package.swift](assets/Package.swift) and [assets/swift-format.json](assets/swift-format.json).

## Never

- Silence a data race with `@unchecked Sendable`, `nonisolated(unsafe)`, or `@preconcurrency`. Use one only when the type has real synchronization or the SDK lacks an annotation, and state the invariant beside it.
- Use `!`, `try!`, `as!`, or an implicitly unwrapped optional on runtime data. A cast to a Core Foundation type is the exception described in [references/apple-interop.md](references/apple-interop.md).
- Discard an error with `try?`, an empty `catch`, or an unread status code. If ignoring it is correct, say why in a comment.
- Block a thread that async code uses, for example with a semaphore. Never hold a lock across `await`.
- Weaken a warning setting or a test to pass a gate.

## Finish gate

Run the repository's commands when it has them. Otherwise:

```bash
swift format lint --strict --recursive Sources Tests Package.swift
swift build
swift test
```

- `swift format lint` without `--strict` exits 0 when it finds problems.
- Skip the lint in an existing project without a `.swift-format` file. The built-in rules expect two-space indentation and report every other style.
- For a single file, use `swiftc -swift-version 6 -parse-as-library -emit-sil -o /dev/null FILE`. `-typecheck` misses data-race errors that a later compiler pass reports.
- Check that the number of tests that ran is not zero.
- For code that controls macOS, a successful build proves little. Run it, or say that it was not run and why.
