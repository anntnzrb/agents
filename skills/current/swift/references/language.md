# Language

## Types
- Give each kind of ID its own type, such as `struct WindowID: Hashable, Sendable { let rawValue: UInt32 }`. A `typealias` does not stop a process ID from being passed as a window ID.
- Replace groups of optional or `Bool` properties with one `enum` when only some combinations are valid.
- Switch over your own enums without `default`, so a new case fails to compile where it is not handled.
- Use `private(set)` and a mutating method when a property has rules.
- Do not put a mutable class inside a struct. Copies share it, so the struct stops behaving like a value.
- Mark classes `final`.
- Write `some P` for one concrete type and `any P` only for mixed storage. A method that exists only in a protocol extension is not overridden by a conforming type. Make it a requirement if types must customize it.
- Use `let` unless the value changes.

## Errors
- Use `throws` by default. Swift Evolution recommends typed `throws(MyError)` only inside one module or package where callers handle every case, in generic code that forwards errors, and in constrained environments.
- Make domain errors an `enum`, with the values needed to act on them.
- Throw for conditions that can happen. Use `precondition` for a programmer mistake that must stop the program.
- Turn an outside failure into a domain error once, where it enters.
- Use `guard` for early exits and `defer` for cleanup right after acquiring a resource.
- `array[i]` and integer overflow stop the program. For outside input, check the bounds first and use `addingReportingOverflow` or a checked conversion such as `UInt32(exactly:)`.

## Naming
These follow the official API Design Guidelines:
- Optimize for clarity where the name is used. Clear beats short.
- Name mutating methods with a verb (`sort()`) and the version that returns a copy with "-ed" or "-ing" (`sorted()`).
- Read Booleans as statements: `isEmpty`, `canSend`.
- Drop words that repeat the type.
- Give each public declaration a one-sentence documentation comment. Document any property that is not O(1).

## Data and performance
- `JSONEncoder` omits a `nil` property, and its key order is not stable. Set `.sortedKeys` for stable output. Write `encode(to:)` when readers need an explicit `null`.
- `Dictionary` and `Set` order changes between runs. Sort before printing, comparing, or saving.
- Use `removeAll(where:)`, not `remove(at:)` in a loop.
- Measure before optimizing. Then look first for repeated work, extra copies, and allocations.

## Object lifetime
- An object can be released after its last use, before the end of the scope. Never depend on when `deinit` runs.
- Capture `[weak self]` in a stored closure that `self` owns. A closure that runs immediately does not need it.
- `NSWorkspace` notifications arrive on `NSWorkspace.shared.notificationCenter`, not on `NotificationCenter.default`.

## Output
- Use `Logger` from `os` in apps. Text values are redacted unless marked `.public`. Mark only values that are not personal.
- Use standard output for a command's result and standard error for messages. Exit with a nonzero status when any part of the work failed, even if the rest succeeded.
