# Contributing to a repository you do not maintain

External contributions change the feedback loop, not the destination. The maintainer's time is the bottleneck, so every round trip costs more than your own repos.

1. Read `CONTRIBUTING.md`, the PR template, and the target repo's agent instructions before writing code, and follow the target repo's conventions over any home rules or personal defaults. Home rules about imports, formatting, or structure never override the foreign tree's own idiom; when a home rule claims unconditional compliance, treat the foreign checkout as exempt and say so in the report.
2. Verify failures against pristine upstream before attributing them to your change: stash the diff and rerun the same check on the base. Pre-existing breakage is evidence for the PR's testing section, never something to fix inside the feature diff. Scope discipline is a mergeability feature.
3. Favor the smallest reviewable semantics. A maintainer's design objection answered with a redesign in the shape they asked for merges faster than a defense of the original design.
4. Reply to each substantive review thread once, with the fix and its verification evidence, after the fix is verified. Batch thread reads and reply posts. Follow the target repo's resolution etiquette: some expect contributors to resolve threads after replying, others treat resolution as the reviewer's call. When the repo documents the flow, follow it; otherwise leave resolution to the reviewer.
5. Force-push only your own PR branch, never shared refs, and prefer `--force-with-lease` scoped to the known remote head. Squash to the commit shape the repo favors before review rounds close, not after approval.
6. A human approval gate in the target repo's rules (a required sentence in the author's own words, a sign-off, a CLA) belongs to the user. Produce everything else, then ask for exactly that piece instead of substituting generated text.
7. While the PR awaits human review rather than CI, do not poll. Report the state and stop; the tracker's notification path is the wake. Resume when the user brings the new review state back.
