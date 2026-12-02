# Build the Lever

When the work isn't trivial, build the tool that does it instead of doing it by hand. Use a codemod, script, generator, analysis query, or rerunnable check. The deciding factor is triviality, not repetition. A one-off still earns a tool when the tool makes the work checkable. Skip the tool only for a couple of obvious edits.

- Do the first unit by hand to learn the recipe, then build the tool. Prove it by rerunning it on that unit and diffing against the hand-done version. Make the tool safe to rerun.
- A deterministic tool beats fan-out. If it can process every unit in one pass, run it yourself. When you fan work out, write the recipe, the verification contract, and the do-not-touch rules as one skill that the delegates read. Keep that skill outside their write scope.
- Applying this produces a file. No script, codemod, generator, or delegate skill in the diff means you didn't apply it. Commit it when the work outlives the session.
- Build the smallest script that does or proves the job, never a framework.
