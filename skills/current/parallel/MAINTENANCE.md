# parallel maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when the `upstream` workflow opens a drift issue for this skill.

When updating `UPSTREAM.json`, select a stable upstream release at least 14 days old with a matching PyPI package version. Update the release, commit, and CLI tree hash together, then review the upstream CLI changes against the recipes.
