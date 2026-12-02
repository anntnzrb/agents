# Fix Root Causes

Fix the fault, not the place where it surfaced. The symptom is where a wrong state became visible. The root cause is the first place the system did something it should not do, or failed to handle a state it should handle.

- Reproduce first. Ask "why" at each step until the answer is a wrong decision in the code, not a consequence of an earlier one. When stuck, instrument and read the actual error and state. Do not guess.
- Ask whether the state that triggered the symptom is legitimate. If the system may legitimately be in that state, the code that broke on it is the root cause. Handle the state there.
- If the state should never exist, a check where it broke hides the bug. Find what produced it. Guards, retries, swallowed errors, clamped values, and discarded state are the usual ways to hide a bug.
- When something fails only after a restart, suspect persisted state first: config files, caches, lock files, and serialized state.
- Fix the pattern, not the instance. Find every place with the same fault.
- If the deciding fact required a slow investigation, propose the cheap, always-on signal that would have shown it at first look.
