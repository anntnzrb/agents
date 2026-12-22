# firecrawl maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when the `upstream` workflow opens a drift issue for this skill.

The workflow bumps this pin automatically, and the wrapper reads the npm version from `release` in `UPSTREAM.json`. An issue means that a bump failed its checks or that upstream added a skill directory to review. Follow "Track upstream ports" in `docs/skills.md` of the agents repository.
