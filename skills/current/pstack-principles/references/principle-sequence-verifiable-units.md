# Sequence work into verifiable units

Order work as small units that each end in a state you can check. Do not advance until the current one passes.

In a sweep, migration, or run of similar edits, start from a known-good state, make one change, run the check, and only then proceed. Run the per-unit check even when a tool does the edits.

Deliver commits and PRs in the order that proves the work: the failing test before the fix, the subtraction before the reshape, the baseline before the treatment, and the shared foundation before the feature. Each commit lands on its own, so a reviewer can replay the proof.
