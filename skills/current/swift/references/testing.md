# Testing

Use Swift Testing for new tests. Keep XCTest where the project uses it, and for performance metrics.

## Write
- Use a `struct` with `@Test` methods. Swift creates a new one for each test. Use `init` for setup. Add `@Suite` only for a name or traits.
- Use `#expect` to check and continue. Use `try #require` when the rest of the test needs the value.
- Check a specific error: `#expect(throws: Failure.windowNotFound) { try ... }`.
- Use `@Test(arguments:)` instead of a loop. Two collections run every combination. Use `zip` for pairs.
- Tests run in parallel and in no fixed order. Remove shared state before reaching for `.serialized`.
- Use `withKnownIssue` for a known bug, so the test reports when it is fixed.
- Test a `precondition` with an exit test: `await #expect(processExitsWith: .failure) { ... }`.
- Pass the clock, file access, and random generator in. Never wait for a fixed time to let work finish.

## Check rules with random input
Suitable for state machines, parsers, and round trips:
1. Generate a sequence of commands from a seeded generator. `SystemRandomNumberGenerator` cannot be seeded, so write a small type that conforms to `RandomNumberGenerator`.
2. Apply each command, then check rules that must always hold, such as "every window has exactly one workspace".
3. Put the seed in the failure message, and add each failing sequence as a normal test.

## Pitfalls
- A test that reaches no expectation passes.
- A test that skips itself without a permission looks green. Fail with `#require`, or report the test as not run.
- A target with `.defaultIsolation(MainActor.self)` needs `@MainActor` tests.
- Use a fake at the system boundary. Do not mock the code under test.
