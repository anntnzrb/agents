# Verify a change in CI

CI checks repository structure and runs the suites owned by the changed code. The workflows under [`.github/workflows/`](../.github/workflows/) own triggers, runners, schedules, and tool versions. Local hooks run sync gates and selected owner checks; see [Git hooks](../.githooks/README.md).

## Run checks locally

Run these commands from the repository root. Inspect the suites selected for your committed branch:

```bash
uv run --script .github/scripts/ci.py plan --base origin/main
```

Omit `--base` to select all active code suites. Selection compares the merge base with `HEAD`; uncommitted changes are not included.

Run metadata validation, then the selected skill and harness suites:

```bash
uv run --script .github/scripts/ci.py local
```

`local` defaults to `--base origin/main`. It runs the selected suites in a bounded pool after metadata validation. Each harness installs frozen dependencies and runs its tests in a temporary copy. A failure cancels queued work and waits for running checks to finish.

To reproduce the pre-push checks, run these commands from the repository root. When the branch changes `sync/`, the sync gates run alongside metadata validation. Both must pass before the selected suites start.

```bash
bun install --cwd sync --frozen-lockfile
uv run --script .github/scripts/ci.py local --sync
```

Run metadata checks alone. These validate every active skill, upstream consumers, repository prose, and sync architecture boundaries.

```bash
uv run --script .github/scripts/ci.py metadata
```

Run a selected skill's gates using [Manage shared skills](skills.md#validate-python-skills-standard). Run sync checks using [Develop the sync application](sync/development.md#run-checks). Harness validation stays beside its source.

The `repository-checks` job in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) also lints, formats, type-checks, and tests `.github/` with pinned `uvx` commands. Run the same commands locally after changing that directory. The job runs on Linux for every event, and on macOS only when `.github/` or `skills/current/galeno/scripts/` changes.

Reproduce a skill shard by copying its `SKILLS` JSON array from the job's environment:

```bash
SKILLS='["galeno"]' uv run --script .github/scripts/ci.py skills --parallel
```

Each shard runs independent suites in parallel and reports each suite's elapsed time. Omit `--parallel` to run them one at a time. Other shards continue if a shard fails.

Check CI orchestration behavior with its adjacent tests:

```bash
uvx --python 3.14 pytest==9.1.1 .github/tests -q
```

The final `CI required` check accepts a skipped job only when the plan did not select it. A failed, cancelled, or missing result blocks it.

## Keep CI deterministic

CI uses recorded fixtures and local test servers without provider credentials. Live tests are disabled. Python skill gates reject sockets outside loopback; Unix sockets remain available for local process coordination. Extension tests preload an HTTP guard, so calls using the default fetch transport fail instead of contacting a provider.

Missing or unrelated baselines select all suites and check whitespace across the tree. Manual and scheduled runs also select all suites. Live smoke tests, native harness integrations, and model evaluations remain manual.

## Integrate and publish a change

Use local integration into `main` and normal direct pushes by default. Use short `work/<8-lowercase-hex>` branches to isolate parallel tasks. Generate each suffix mechanically, for example with `openssl rand -hex 4`.

1. Assign one owner to integrate the final target. Keep each task in its own checkout while other contributors are active.
2. Inspect the diff and run the relevant checks under [Run checks locally](#run-checks-locally). Commit with the `autommit` skill.
3. In the integration owner's clean checkout, run `git fetch origin` and `git merge --ff-only origin/main`. Integrate the task branch with `git merge <task-branch>`, or keep the checked commits already on local `main`.
4. Verify the combined diff against `origin/main` and rerun checks affected by integration. Run `git diff --check origin/main HEAD` and `uv run --script .github/scripts/ci.py local --base origin/main`. When the combined diff changes `sync/`, run the sync gates and tests linked above; the pre-push hook also runs them.
5. Publish with `git push origin main`. Inspect the resulting CI run before reporting publication as checked.



If `origin/main` has advanced beyond the local history, stop the fast-forward step and reconcile the histories in the owner's isolated checkout. Review conflicts and repeat the relevant checks before pushing. Do not force-push, reset, discard unfamiliar changes, or switch a shared checkout's branch or worktree state.

Direct pushes require compatible server rules. If a rule rejects publication, report the exact blocker and use an approved integration path. Never disable hooks or bypass server rules. Repository policy does not change GitHub settings.

## Merge a pull request

Use a pull request when requested or required by server rules. Push the task branch normally and open the PR. Wait for `CI required` on the current head and satisfy the repository's review and protection rules. Use a merge commit titled from the PR. The push to `main` can run CI again after the merge.

Follow the [ship skill's PR route](../skills/current/ship/SKILL.md). In T3, use `watch_pull_request` for passive waits, then check readiness for the exact current head and merge on wake. The polling CLI, `uv run --script skills/current/ship/scripts/cli.py <number>`, serves harnesses without T3 managed waiting.

## Update dependencies

[Dependabot](../.github/dependabot.yml) owns package and action updates. Update tool versions pinned inside commands manually.

The [auto-merge workflow](../.github/workflows/auto-merge.yml) sweeps every open, non-draft Dependabot PR after each PR's CI run and on a schedule:

- **CI passed on the current head:** it merges the PR, then dispatches CI on `main`, because pushes made with `GITHUB_TOKEN` do not trigger push workflows. A later sweep retries a merge that fails.
- **CI failed once:** it reruns the failed jobs. A later sweep acts on the result.
- **CI failed again:** it comments on the PR with the failing run. Push a fix to the PR branch; the PR merges once CI passes.

The [upstream workflow](../.github/workflows/upstream.yml) covers skills ported from other repositories. It pushes mechanical version bumps to `main` and keeps one open issue per skill whose upstream changes need review.

## Repository settings

The [Settings app](https://github.com/apps/settings) applies [repository overrides](../.github/settings.yml) when that file changes on `main`. Changes to the shared baseline alone do not trigger a refresh. Rulesets are managed separately.

## Maintain merge protection

Server-side rulesets belong to the repository owner. Keep rules compatible with the intended integration path: mandatory PRs or required pre-push status checks can block normal direct publication. Inspect the live rules before claiming that direct pushes are allowed, and report blockers for an authorized owner decision. Preserve deletion and non-fast-forward protections. Do not add bypass actors or change settings to make a failing change publishable. Keep the final `CI required` check stable for optional PRs and post-push verification.

Before relaxing required checks, inspect and explicitly disable pre-existing PR auto-merge requests. Changing the workflow does not cancel those requests; removing required checks can make them merge immediately. Deploy the workflow's successful-CI merge gate before changing the rules.

The `repository-checks` job runs on every CI event. The `sync-checks` job runs only when `sync/` or `.github/` changes, because the sync gates read nothing outside `sync/`. The plan selects a skill only when a changed path is under `skills/current/<name>/` and that directory contains Python files or a root `package.json`; other skills get metadata validation only. Changes under `.github/` select every skill and harness suite. Harness suites run on Linux only. Changes under `skills/current/galeno/scripts/`, which runs every skill gate, select every skill with code. `HARNESS.md`, `docs/skills.md`, and galeno's prose do not, because no skill gate reads them. Deleted or archived skills no longer produce code jobs; metadata validation still covers every published skill.
