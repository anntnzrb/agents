# Test Behavior, Not Implementation

A test is a claim about what users of the code can observe through its interface: return values, errors, state they can read back, and effects on outside systems. Private helpers, internal call order, intermediate data, and internal collaborators are implementation.

Judge each test against two imagined edits:

- **Break the behavior** with a wrong value, a skipped effect, or a doubled effect. If the test still passes, it proves nothing. The usual causes are a loose assertion, an expected value computed by the code under test, a restated constant or prompt string that never exercises the code that reads it, and an assertion on data the test built itself.
- **Change the internals** and keep every observable result. If the test fails, it depends on the implementation.

Keep a test that catches the first edit and survives the second. Rewrite or delete the rest. Call the code through its users' interface with a concrete input, and derive the expected value from the requirement. Assert what the contract promises, no less and no more.

The contract decides, not the shape of the assertion.

- What an external service receives is behavior.
- A call to an internal helper is not.
- Pair a "never happens" assertion with a case where the effect does happen, so the test proves that it can see the effect.
- Assert the error type callers branch on, not the message.

A test can pin an invariant instead of a call, such as a key that must exist in two tables or a compile-time type check. The invariant is the behavior.
