# react-best-practices maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when the `upstream` workflow opens a drift issue for this skill.

This package intentionally omits the upstream `package.json`, `src/`, and pnpm build workflow. Do not run `pnpm install`, `pnpm build`, or `pnpm validate` here; those commands operate on the upstream source repository.

Follow "Track upstream ports" in `docs/skills.md` of the agents repository for the pin update. Port upstream rule changes into `rules/`. Record newer guidance and local corrections in `references/upstream-updates.md`, which overrides the older rules and `references/vercel-guide.md`.
