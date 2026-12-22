# parallel maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when the `upstream` workflow opens a drift issue for this skill.

The workflow bumps this pin automatically, so an issue means that a bump failed its checks. Read the failure output in the issue, then follow "Track upstream ports" in `docs/skills.md` of the agents repository. Review the upstream CLI changes against `references/recipes.md`.
