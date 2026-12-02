# Foundational Thinking

Get the data shape right before writing logic. Define core types early, trace every access pattern, and choose structures that match the dominant paths. Remove duplication in the structure, not in every line. Three similar statements beat a premature abstraction.

Before sharing state between actors, ask what happens if another actor modifies it concurrently. If the answer is not "nothing", isolate.

Remove dead code first. Then build the shared foundation that helps every later phase, such as CI, linting, test infrastructure, and shared types. Sequence setup before features and tests before fixes. Keep commits small and single-purpose.

Land each increment as a coherent abstraction or deepen one that exists. Do not spread a new capability across callers as special-case coordination.
