---
name: interrogate
description: "Use for adversarial review of a change or design: parallel adversaries break it, only findings a run proves survive."
license: AGPL-3.0-or-later
metadata:
  author: anntnzrb
---

# Interrogate

Adapted from pstack `interrogate` (Lauren Tan, MIT). See [NOTICE.md](NOTICE.md).

Adversaries try to break a change or a design in parallel. A finding survives only when a run proves it. Report the findings. Do not apply fixes.

Use when the user says interrogate, adversarial review, multi-model review, stress test this, challenge this, or find blind spots, and before shipping non-trivial logic whose tests are green but unproven. The strongest signal: a diff where edge-case behavior was reasoned rather than executed.

## Frame

The scope is what the user names. Otherwise it is the branch diff from its merge base with the base branch, through the working tree. State the intent in one or two sentences from the user's message, the commits, and the PR description. Ask the user when the intent is unclear.

## Fan out

Copy the scope's uncommitted changes into one isolated Git worktree per adversary, and remove only the worktrees you created when the pass ends. Where the harness supports isolated subagent spawns (omp `task` with `isolated: true`), use those instead of manual worktrees.

Spawn two to four adversaries in one batch, read-write where they must execute repros. Prefer meaningfully different agents or models per seat (a `reviewer` seat, a general `task` seat, a pinned `m<N>` model seat when tagged), because same-model adversaries share blind spots. Give each adversary the scope, the intent, its own output location, and this brief:

> Break this change. Prove each finding with a run against the real code, such as a failing test, a repro script, or command output that shows the wrong behavior. For a design or plan, run a prototype or probe the current tree. Keep repros in your own worktree. Report each finding with a title, the exact command, the output it printed, and the output the intent requires. Leave out anything you did not run. That covers style, naming, structure, and risks that need a future change to matter. No findings is a valid result.

## Verify

Verify every finding by rerunning its command yourself. Keep a finding when the output shows the failure and the failure breaks the intent. Drop the rest, including plausible-sounding claims whose repro does not reproduce. Merge findings that share a root cause.

Adversaries find different failures, so the verdict keeps every verified finding, not one adversary's list. Never fix findings in this pass: the report is the deliverable, and the user decides what deserves a fix.

## Output

- **Intent**: the restatement.
- **Findings**: for each verified finding, the command, its output, how it breaks the intent, and the adversaries that found it. Say "no verified findings" when none survive.
- **Dropped**: for each adversary, the count of dropped findings and why.
