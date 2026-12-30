# Concurrency

## Settings change the meaning
Check these for each module before giving advice. Neighboring modules can differ.

| Setting | Effect |
| --- | --- |
| `.defaultIsolation(MainActor.self)` | Unannotated code belongs to the main actor. Good for an app target, wrong for a general library |
| `NonisolatedNonsendingByDefault` | A `nonisolated async` function runs on the caller's actor. Without it, the function leaves that actor |
| `InferIsolatedConformances` | A conformance takes the isolation of its type |

A misspelled feature name is ignored without a warning. Check names with `swiftc -print-supported-features`. It does not list `ApproachableConcurrency`, which works.

## Fix a data-race error
Try these in order:
1. Stop sharing. Give each task its own value.
2. Pass an immutable value or a `Sendable` struct.
3. Put the state on the actor that already uses it, often `@MainActor`.
4. Use an `actor` for state with its own life off the main actor.
5. Use `Mutex` from `Synchronization` for short synchronous access from several threads.

Make a global `let` when possible. Otherwise isolate it to an actor or protect it with a `Mutex`.

## Actors
- State can change at every `await`. Read, decide, and write in one synchronous stretch, or check again after the `await`.
- Actors do not promise first-in, first-out order. For ordered work, use one task that reads an `AsyncStream`.
- An actor without mutable state is probably unnecessary.

## Tasks
- Prefer `async let` for a fixed number of children and a task group for a variable number. Limit how many run at once.
- Use `Task { }` to enter async code from synchronous code. Store it when it must be cancelled.
- Handle errors inside a `Task`. Swift 6.4 warns when a throwing task is dropped.
- Use `Task.detached` only when losing the actor, priority, and task-local values is intended.
- Cancellation is a request. Check it before expensive work, and do not report `CancellationError` as a failure.
- Mark CPU-heavy work `@concurrent`. Waiting for I/O does not need it.

## Callbacks
- Resume a continuation exactly once on every path. Use the checked versions.
- Choose a buffer limit for an `AsyncStream` whose producer can be faster than its reader. The default is unlimited.
- `MainActor.assumeIsolated` states that the callback already runs on the main actor, and stops the program if that is false. Use it for callbacks from the main run loop. For any other thread, copy the needed values and start `Task { @MainActor in }`.
- The compiler can accept a C callback that touches main-actor state. That does not prove which thread calls it. Read the API's documentation.
