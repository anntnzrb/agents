# monid maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when the `upstream` workflow opens a drift issue for this skill or the hosted API contract changes.

Review changes to the `engine` and `shared` trees when updating `UPSTREAM.json`. The pin tracks upstream source for review. The wrapper runs against the hosted API, whose release can differ. Verify routes, request fields, billing, and run statuses against the live OpenAPI before changing the wrapper. Check endpoint IDs and examples against live discovery and inspect. Run the skill gates and repeat a bounded free smoke test after a contract change.

If script dependencies change, regenerate the inline lock with `uv lock --script <skill-dir>/scripts/cli.py`.
