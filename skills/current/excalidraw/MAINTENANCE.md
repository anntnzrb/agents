# excalidraw maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when the `upstream` workflow opens a drift issue for this skill.

Follow "Track upstream ports" in `docs/skills.md` of the agents repository for the pin update. Skill-specific steps:

1. Confirm the npm package version matches the release tag.
2. Smoke-test the wrapper's `help` command.
