# agent-browser maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when the `upstream` workflow opens a drift issue for this skill.

Follow "Track upstream ports" in `docs/skills.md` of the agents repository for the pin update. Skill-specific steps:

1. Port relevant safety rule changes into the `<critical>` blocks in `SKILL.md`.
2. Smoke-test `--version`, then open, snapshot, and close a named session.
3. Recheck the browser selection rules in `SKILL.md` against `find_chrome` and `doctor/launch.rs` upstream. At the pinned release, `doctor` ignores `executablePath` from the config file.
