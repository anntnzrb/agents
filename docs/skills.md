# Manage shared skills

[Galeno](../skills/current/galeno/SKILL.md) owns authoring, evaluation, and packaging. This gate covers repository requirements.

## Change a skill

1. Edit `skills/current/<name>/`. Keep development credentials in the ignored root `.env`.
2. For code changes, run the [Python](#validate-python-skills-standard) or [Bun](#validate-bun-skills) gates with tests. Check [changed commands](#validate-an-executable-skill) and [metadata](#validate-skill-metadata).
3. Complete the [final authoring review](#final-authoring-review).
4. Commit with `autommit` using `skills(<name>):`. Follow [integration and publication](ci.md#integrate-and-publish-a-change).
5. After integration, [run sync from the source checkout](sync/development.md#run-sync-from-source) and inspect the published skill in one harness home.

## Create a skill

1. Compare nearby triggers in `skills/current/*/SKILL.md`. Extend a matching skill. Every new description consumes discovery context in every harness.
2. Before copying a port, check [licensing](#licensing). [Track evolving upstreams](#track-upstream-ports).
3. Use Galeno to draft `skills/current/<name>/SKILL.md`. Match the directory and frontmatter name using lowercase letters, digits, and single hyphens. Apply the [metadata budget](#metadata-budget), [package policy](#skill-package-policy), and [model-facing rules](#model-facing-text).
4. For executable skills, follow the [portability constraints](#portability-constraints). Test the public command as a subprocess with temporary files. Replace external services with loopback fixtures and unit-test pure logic.
5. Follow [Change a skill](#change-a-skill). Before committing, validate the entire inventory with `uv run --script .github/scripts/ci.py metadata`.

## Validate Python skills (standard)

Use the Python skill and target Python 3.14 by default. Galeno pins the tools and derives the interpreter and dependencies from the PEP 723 block in `scripts/cli.py`. Tests can use loopback and Unix sockets only.

Raise a skill to Python 3.15 only when it uses a 3.15 feature with a measured benefit, such as `lazy import` removing a slow import from every run. Change `requires-python` in `scripts/cli.py`, Ruff `target-version = "py315"`, and Basedpyright `pythonVersion = "3.15"` together, run `uv lock` if the skill has a `uv.lock`, then run the gates.

Keep tool configuration in the skill's `pyproject.toml` and runtime dependencies in the script. Use a maintained skill such as [Galeno](../skills/current/galeno/pyproject.toml) as a configuration example.

```bash
uv run --script skills/current/galeno/scripts/cli.py gates skills/current/<name> --tests
```

Omit `--tests` for Ruff formatting, lint, and Basedpyright checks alone.

## Validate Bun skills

Python is the default for new executable skills. A skill with a root `package.json` is a Bun skill, and the same `gates` command validates it:

- Commit `bun.lock`. The gate installs with `bun install --frozen-lockfile` and exits `2` without the lock file.
- Define the `typecheck`, `lint`, `format:check`, and `test` scripts in `package.json`. The gate exits `2` when one is missing, runs the first three on every call, and runs `test` with `--tests`.
- The public entrypoint is `bun run <skill-dir>/src/main.ts`; cite that exact form in `SKILL.md`.
- A skill that also contains Python files runs the Python gates too.

## Validate an executable skill

After changing command behavior, check the public entrypoint with `--help` and exercise the changed behavior. For Python, run `uv run --script skills/current/<name>/scripts/cli.py --help`. For Bun, use the entrypoint above.

Read-only `<source>-live` adapters follow Galeno's [live adapter contract](../skills/current/galeno/references/live-adapters.md).

## Validate skill metadata

After changing `SKILL.md` frontmatter or package structure, run the repository validator and the skill lint:

```bash
uv run --script skills/current/galeno/scripts/cli.py quick-validate skills/current/<name>
uv run --script skills/current/galeno/scripts/cli.py lint skills/current/<name>
```

[Galeno's linter](../skills/current/galeno/scripts/lint_skills.py) checks package structure, links, pins, and prose. Without paths it selects changed current skills against `origin/main`, including untracked files. For verbatim content that requires unusual whitespace, mark the path `-whitespace` in the root `.gitattributes`.

## Track upstream ports

A skill ported from a repository that keeps evolving records its source in `skills/current/<name>/UPSTREAM.json`:

```json
{
  "repo": "<owner>/<repo>",
  "release": "<tag>",
  "commit": "<full commit hash>",
  "trees": {"<upstream directory>": "<git tree hash at commit>"},
  "watch": {"<upstream parent directory>": ["<every entry reviewed at commit>"]}
}
```

- Set `release` to follow the latest release, or `"branch": "<name>"` for upstreams without releases. Set exactly one.
- `commit` is the upstream commit the port was last synchronized with; for release pins, the tag's commit.
- `trees` lists every upstream directory the port derives from. Get a hash with `git rev-parse <commit>:<directory>` in a clone, or from `gh api repos/<owner>/<repo>/contents/<parent>?ref=<commit>`.
- `watch` is optional. It reports upstream directories that appear under a parent and are not in its list, such as a new skill or principle.
- `bump` is optional. The only supported value is `"auto"`, and only on a release pin. Set it on a skill that wraps a pinned CLI and defers to that CLI's live help, so an unreviewed release leaves the skill usable. New upstream features and advice then reach `SKILL.md` only when someone ports them. Do not set it when the skill ports upstream text or data, or states safety rules or behavior that an upstream release can change. The skill's `scripts/cli.py --version` must print the package version.
- `consumers` is optional. It lists repo-relative files outside `UPSTREAM.json` that embed the release version. The version string is `release` with one leading lowercase `v` removed. Declare every copy inside the skill directory. Metadata validation rejects missing or stale consumers and undeclared copies.

The [upstream workflow](../.github/workflows/upstream.yml) checks stable releases and branch history after a cooldown. New watch entries and branch updates require review. Release updates can proceed automatically with `bump: "auto"` or when only version strings change and files and modes stay the same.

A mechanical update must pass consumer checks and the skill's gates and tests. Automatic CLI bumps also verify `--version`. The workflow pushes passing bumps to `main` and dispatches CI. It opens or updates a drift issue for each skill requiring intervention.

Review changes between the two upstream revisions so local adaptations stay out of the diff.

```bash
git diff <pinned commit> <target> -- <changed directories>
```

To resolve an issue:

1. Read the upstream diff. Port changes that improve the skill and fit this setup; skip vendor-specific ones such as model slugs, vendor tool parameters, and vendor paths.
2. Apply the skill gate to the ported text, including the final authoring review. Never copy an upstream `description`. Upstream descriptions are usually summaries; here the description is the trigger, so keep the local one or rewrite it under the [Metadata budget](#metadata-budget).
3. Update the pin: `commit`, `release` for release pins, every tree hash, and `watch` entries for each new directory reviewed, ported or not. Update declared consumers in the same commit.
4. Put `Closes #<issue>` in the integration commit message or optional pull request body.

Check locally with an authenticated `gh`; the command exits `1` while any pin is behind:

```bash
uv run --script .github/scripts/upstream.py
```

Validate consumers without network access:

```bash
uv run --script .github/scripts/upstream.py --check-consistency
```

Never install a port's upstream copy through its vendor's installer. Those installers write into generated harness homes that sync owns.

## Maintainer documentation

`SKILL.md` and its routed references serve the agent using the skill. Procedures that keep the skill current serve its maintainer and live in `MAINTENANCE.md` at the skill root:

- Open with `Maintainer procedure, not loaded by SKILL.md. Run it when <trigger>.` Name the concrete trigger, such as a drift issue, a tool release, or a probe failure.
- Keep only skill-specific steps: smoke tests, extra review targets, files that move together. Link to [Track upstream ports](#track-upstream-ports) instead of restating the drift workflow. A skill without specific steps has no `MAINTENANCE.md`.
- Refer to the skill's own files as `<skill-dir>` and to the gate runner as `<galeno-dir>/scripts/cli.py`. Other repository paths are allowed here.
- `SKILL.md` MAY route `MAINTENANCE.md` from its reads table when an agent using the skill can detect staleness, such as a failed version gate.
- Never add a root `README.md`. Agent-facing material goes in `references/` and is routed from `SKILL.md`; maintainer material goes in `MAINTENANCE.md`.
- A settled design decision that agents keep reverting MAY get an entry in `DECISIONS.md` with Decision, Why, and Evidence, linked from `MAINTENANCE.md`.

### Verify facts about untracked dependencies

When a skill relies on behavior that `UPSTREAM.json` cannot track, such as a closed-source or self-updating tool, a hosted API, or a model catalog, its `MAINTENANCE.md`:

- States the version and environment where the facts were observed.
- Maps each fact to the `SKILL.md` section or code constant that depends on it and to how to verify it, in a table.
- Prefers a `cli.py` probe command that checks the facts and reports drift. Use a manual command or primary source only for facts a probe cannot observe.
- Keeps dated evidence in `references/<topic>-snapshot-<YYYY-MM-DD>.md` and deletes the previous snapshot once the new one is complete.

Reverify every fact on a new version before changing the skill; never carry one forward.

### Track pins

- Track a pin from one upstream repository in `UPSTREAM.json`, and declare each in-skill copy of its version under `consumers`.
- When `UPSTREAM.json` cannot track a pin, for example pins that span several repositories, `MAINTENANCE.md` names where the pin lives and how to update it.
- A deliberately unpinned dependency records the reason and the condition for pinning it in `MAINTENANCE.md`.

## Archive a skill

Archiving a skill only moves its directory. Move it back to restore it:

```bash
mv skills/current/<name> skills/legacy/<name>
bun run --cwd sync sync
```

The next sync removes the managed copy from harness homes. Sync does not publish anything under `skills/legacy/`.

- Change nothing inside the skill. Skill text never records lifecycle state or restore steps.
- Keep the shared configuration the skill needs, such as its `.env.example` entries and its server in `tools/mcporter/mcporter.jsonc`. Remove that configuration only when you delete the skill and nothing else uses it.
- Update active skills, documentation, and CI settings that name the skill, so that they do not point to a skill that harnesses cannot load.

## Skill package policy

- Python is the default. Put reusable modules in `lib/<module>/` and add `lib/` to `sys.path` from `scripts/cli.py`.
- Keep `galeno`, `technical-writing`, `pstack-principles`, and `unslop` model-invocable. Some harnesses hide skills with `disable-model-invocation: true`.
- Keep files self-contained. Avoid symlinks, root `.python-version` and `.gitignore`, and checkout paths in public instructions.

### Documentation structure

Follow [Galeno's skill layout](../skills/current/galeno/SKILL.md#skills). When bundling docs, add a `## Required follow-up reads` table with `Need`, `Read`, and `When` columns. Route required reads directly from that table with skill-relative paths. Notices and maintainer procedures need no row. Verbatim upstream files are exempt from the section index requirement.

Give the full installed command under `## Public entrypoint` using `<skill-dir>`. Keep worked examples short. See [Maintainer documentation](#maintainer-documentation) for repository-only procedures.

## Metadata budget

Start the description with `Use when`, `Use for`, or `Use before`. Use one sentence of at most 160 characters. Put distinctive terms first because harnesses may truncate the tail. Use plain YAML without aliases, duplicate keys, tags, or merge keys.

Compare a positive request with a near-miss using [Galeno's description review](../skills/current/galeno/references/description-optimization.md). Structural validation cannot measure routing. Model-based trigger evaluations cost inference and must stay out of CI.

## Licensing

- Every `SKILL.md` declares `license: AGPL-3.0-or-later`, including `legacy/`; root `COPYING` holds the official text.
- No license headers in non-Markdown files.
- Before porting from another repo, read its license: MIT/Apache/BSD/GPL/AGPL port as AGPL with a `NOTICE.md` preserving upstream notices; CC BY-SA keeps attribution; no-license, BUSL, or CC BY-NC: do not port.
- Frontmatter `metadata` holds only `author`: the skill author, or the upstream author for a port. Put provenance, such as the source URL, commit, branch, and retrieval date, in `NOTICE.md`; a tracked port also records its pin in `UPSTREAM.json`.
- Put a port's `NOTICE.md` at the skill root or in `references/`. An existing `references/NOTICE.md` satisfies this rule; do not duplicate it. A tracked port with `UPSTREAM.json` still requires a notice beside that file.

## Model-facing text

Apply [Galeno's writing rules](../skills/current/galeno/references/rules.md) to skill bodies, references, agent definitions, and tool descriptions. Changes based on new lab guidance require a comparison run and owner approval.

- Keep one decision per bullet. Use RFC 2119 keywords only for requirements. Use exact runnable examples or marked placeholders.
- Avoid U+2013 and U+2014 in prose, examples, and tool descriptions. Preserve code, regular expressions, sentinels, and fixtures.

## Tool and MCP prompt authoring

- Explain tool selection, surprising inputs, output caveats, and recoverable failures. Repeat schema mechanics only when the schema is unavailable or observed failures justify a reminder.
- For stable tools, show common calls. For large or changing inventories, route to the selected schema before loading any full snapshot. Use dated snapshots only for broad selection or failed discovery.
- Distinguish observed responses from published output contracts. Trace inputs, credentials, targets, and side effects with [Galeno's operational review](../skills/current/galeno/references/authoring.md#review-operational-consistency). Reject ambiguous write targets and keep secrets out of arguments when exposure is forbidden.
- Optional overlap probes must compare the wire schema with the rendered prompt.

## Portability constraints

- Invoke Python through `uv run --script` and Bun through `bun run`. Do not ship shell wrappers or rely on executable bits.
- Use `<temp-dir>` in examples. Give portable alternatives for platform-specific steps or state where to stop.
- Keep usernames, hostnames, private URLs, and deployment-specific defaults out of shared files. Use placeholders and configurable defaults. Only instance configuration and fixtures that require concrete values are exempt.

## Cross-platform code rules

### Python code
- Use `pathlib.Path`, `tempfile`, and explicit encodings.
- Use `subprocess.run([...], shell=False)` and preserve child exit codes.

### Common exit code conventions
- Print human errors to stderr.
- Return `0` for successful execution.
- Return `1` for runtime, network, or external service errors.
- Return `2` for usage, configuration, or platform errors.
- Return `124` when an outer execution timeout fires.
- Return `127` for missing required external executables.
- Platform-specific skills must fail clearly on unsupported OS instead of relying on shell failure.

## Final authoring review

Match the review to the change. A typo, link, or version fix needs only steps 5 to 7.

1. For changed instructions, apply the `galeno` rules in [Model-facing text](#model-facing-text).
2. For new or rewritten prose, load `technical-writing` and the prose mode of `unslop`.
3. For a change to code or skill structure, load `pstack-principles` and read the principles that match. Cleanup is never permission to change feature behavior or widen scope.
4. For new skills or behavior changes, run [Galeno's operational consistency review](../skills/current/galeno/references/authoring.md#review-operational-consistency).
5. Fix every applicable finding. Resolve any unverified claim that affects permission, target, or side effects before publishing.
6. Rerun `quick-validate` and executable checks as required above.
7. Run `uv run --script skills/current/galeno/scripts/cli.py lint` with no arguments. It must report no findings.

## Stop rules

- Skip executable validation for docs-only edits unless the docs change public invocation behavior.
- Do not add package metadata, shell wrappers, or platform assumptions unless the user explicitly requests that scope.
