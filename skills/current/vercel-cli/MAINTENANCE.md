# vercel-cli maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when revisiting whether to pin the fallback CLI.

The fallback is unpinned because the newest eligible npm CLI version has no matching upstream release tag, and the repository's latest release can belong to another package. The current CLI can change with the Vercel service. When revisiting this choice, compare the newest stable npm `vercel` package at least 14 days old with its upstream CLI release tag. Add a tracked pin only when the versions match and the upstream tracker can follow CLI releases without selecting unrelated packages.
