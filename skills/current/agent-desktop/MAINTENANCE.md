# agent-desktop maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when the `upstream` workflow opens a drift issue for this skill.

`UPSTREAM.json` pins one release for both drift tracking and the npm version. Follow "Track upstream ports" in `docs/skills.md` of the agents repository for the pin update. Skill-specific steps:

1. Port rule changes from `skills/agent-desktop*` into the `<critical>` block in `SKILL.md`; skip anything the bundled guides already cover.
2. Smoke-test `status` and one `snapshot -i` on a desktop host.
