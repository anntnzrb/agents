---
description: Classify managed skills for safe SSOT adoption; never delete them automatically
---
workflowz

Consolidate `~/.omp/agent/managed-skills/` into the SSOT under `skills/current/` only after classifying each managed skill.

1. Read every managed `SKILL.md` and `docs/skills.md`.
2. For each managed skill, find the SSOT skill(s) it overlaps with.
3. Keep only content that's reusable, harness-agnostic, and not already in the target skill. Drop hostnames, IPs, UUIDs, personal names, private URLs, machine-specific paths, and opinionated preferences.
4. Produce a manifest with one decision for every managed skill: adopted, partial, archived, or discarded. Every adopted or partial skill names its SSOT destination. Every discarded skill names the reason.
5. Merge only the approved reusable content into existing SSOT skills. Don't create any new skills during this pass.
6. Run the `docs/skills.md` gates on every changed skill.
7. Check the full diff for leaked environment details, and confirm every CLI flag or subcommand you added against the tool's `--help`.
8. Do not empty, delete, or move the managed-skills directory in this command. Deletion requires a separate explicit user request after the manifest and gates are reviewed.
9. Report one row per managed skill, the useful content that had no SSOT home, and the checks you ran.
10. Go through leftover content and suggest a new skill for each group that's worth one. Ask me which ones to create.

Execution:
- Do steps 1-2 yourself. Split the work into slices that don't share files: each slice is a set of managed skills plus the SSOT skills it owns, and no two slices touch the same SSOT skill.
- Push every slice into one named pool of task workers (not scouts). Each worker does steps 3-4 for its slice and edits only the skills it owns. Workers don't run gates, delete anything, sync, or commit.
- Wait for the pool to finish, then read all the results together instead of one at a time.
- Do steps 5-10 yourself, once, across everything that changed.
