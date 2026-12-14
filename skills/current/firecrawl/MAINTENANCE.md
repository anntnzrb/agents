# firecrawl maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when the `upstream` workflow opens a drift issue for this skill.

The wrapper reads the npm version from `release` in `UPSTREAM.json`. Follow "Track upstream ports" in `docs/skills.md` of the agents repository for the pin update. After a bump, smoke-test the wrapper.
