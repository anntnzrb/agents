# Autommit Protocol


## Section index

- [Invocation](#invocation)
- [Commands](#commands)
  - [`run` (default)](#run-default)
  - [`rewrite`](#rewrite)
  - [`models`](#models)
  - [Model quality gate](#model-quality-gate)
  - [Debug subcommands](#debug-subcommands)
  - [`schema`](#schema)
  - [`prepare`](#prepare)
  - [`validate-plan`](#validate-plan)
  - [`apply`](#apply)
- [Plan Shape](#plan-shape)
- [Atomicity Shape](#atomicity-shape)
- [Exit Codes](#exit-codes)
- [Recovery Point](#recovery-point)
- [Environment Invariants](#environment-invariants)

Read this before invoking the CLI, parsing its JSON, or recovering a transaction.

## Invocation

Run one command:

```text
uv run --script <skill-dir>/scripts/cli.py [options] [context ...]
```

Debug commands always emit the JSON envelope. For `run`, `rewrite`, and `models`, `--json` selects the envelope: success is one JSON line on stdout, and expected failure is one JSON line on stderr. Every payload has `schema:"autommit/v1"`, `ok:true|false`, `command`, and either `result` or `error`.

Human mode is the default for `run` and `rewrite`; it does not emit the JSON envelope. Narrative lines such as `Prepared`, `Created`, and the final `Created N commit(s) on <ref>` go to stdout, while stage announcements (`Planning...`, `Reviewing atomicity...`, `Applying N commit(s)...`, and `Rebuilding N commit(s)...` for rewrite) go to stderr as they start. Expected failure is one `Error [<code>]: <message>` line on stderr. `models` without `--json` prints one model id per line. `--json` suppresses every narrative and stage line, so stdout stays exactly one payload, and `--dry-run` prints no stage announcement because no stage runs. Under each model stage, every request adds `<stage> (attempt n/N): sending (<format>)`, a `waiting on model (Ns)` line every 30 seconds while the model thinks, and a note when a format's reply is not JSON. Progress is always static lines, never an animation, so it stays readable when piped.

`--repo PATH` defaults to the current directory. Git is the only external executable.

Settings come from CLI flags, then environment variables, then the owner defaults in `lib/autommit/config.py`. When neither a flag nor environment supplies the endpoint, the default endpoint is `gateway.base_url` in the sync-installed shared `agents.toml`. Autommit has no dedicated configuration file and creates none; that shared file is the only settings file it reads. Without it, pass `--base-url` or set `AUTOMMIT_BASE_URL`. Every other setting has a default.

## Commands

Mode-specific flags fail closed instead of being ignored: `--base` is valid only for `rewrite`, and `--filter` is valid only for `models`. Every other mode rejects them with `usage_error` (exit 2).

### `run` (default)

```text
uv run --script <skill-dir>/scripts/cli.py [--repo PATH] [--scope auto|staged|all] [--model M] [--base-url URL] [--api-key KEY] [--timeout S] [--reasoning-effort LEVEL] [--smoke CMD] [--dry-run] [--no-verify] [--json] [context ...]
```

`run` is the default command when no subcommand is given. It owns the whole loop:

1. Recover a prepared receipt, then re-prepare in the same invocation.
2. Run the pre-commit gate in the real repository, against the staged snapshot: `git diff --cached --check`, then `git hook run --ignore-missing pre-commit` from the repository root. Git owns hook discovery, `core.hooksPath`, and interpreter handling on each platform. A failure refuses with `hook_failed` (exit 4), includes the gate output, and calls no model. `--dry-run` runs the gate too; `--no-verify` skips it, mirroring `git commit --no-verify`.
3. Hold back pure renames: renamed files with identical content. They never reach the planner; autommit adds one move-only commit for them, applied before every model commit. Its subject reuses the prefix that recent commits touching the moved sources use most (`<prefix>: move files without content changes`); without one, it is `refactor: move files without content changes` when most recent subjects are conventional, otherwise `Move files without content changes`. A snapshot of only pure renames needs no model call.
4. Send the remaining inventory, the target repository's policy, and the regular cached diff to the planner through the transport ladder: strict `json_schema`, then one forced tool call, then `json_object` plus local validation. A reply that is not JSON moves to the next format; a JSON reply that fails the plan shape goes straight to the correction loop. HTTP 400 or 422 also marks the current format unsupported and moves to the next format; when every format is rejected that way, the failure is a terminal `provider_error`. The inventory hunk ids count the hunks of that same diff. A renamed file shows its source as `new <- old`; its text edits accept partial selections after an automatic original-content move. Binary files, deleted files, and files without hunks are marked `whole file only`; autommit selects them with `"all"` whatever selector the model returns. Validation also requires mode changes to be whole-file. When a plan selects a file whole in one commit and again elsewhere, autommit keeps it only in the first whole-file commit and drops commits left empty. A deleted file shows only its first 40 lines and the count of omitted lines. A binary file shows its headers and `[binary content omitted]`, never its payload.
5. Validate each returned plan, with the move-only commit appended, against the prepared snapshot. A rejected plan is retried at most three times, with the exact validation message as correction context; a retry adds the rejection under any standing correction, such as the critic's concerns, and never replaces it. When every attempt fails, the error ends with the last validation message.
6. When the model's plan needs atomicity review, ask an independent critic, at most twice. The move-only commit never counts toward the review or the split requirement. An `accept` verdict writes a decision file. A `split` verdict forces at most three replans that must produce at least two model commits.
7. Apply commits in dependency order inside a detached temporary worktree, then create the commits by compare-and-swap.

Provider failures are terminal and never count as plan rejections, with one exception: on HTTP 402, 429, or 503 after any retries, or an error code of `insufficient_quota`, `insufficient_credits`, `model_cooldown`, or `usage_limit_reached`, autommit retries the same request on the next configured model, if any, starting with the first transport format. Every planner and critic call walks the chain from the primary model, so a recovered quota is used again. Other provider errors never switch models, and the last model's error is the terminal `provider_error`. A request that exceeds `--timeout` fails at once instead of resending the same prompt; raise `--timeout` or lower `--reasoning-effort`. `--dry-run` prints the inventory and snapshot without a model call and without an API key. `--smoke CMD` runs one validation command inside the temporary worktree after each commit and creates nothing when it fails; it applies to that invocation only and is never persisted in config or environment. Use native Windows command-line quoting on Windows and POSIX quoting on macOS or Linux. No shell interprets the command.

Each request carries `model`, the system and user messages, and the response-format or tool field for the current rung. `--reasoning-effort LEVEL`, `AUTOMMIT_REASONING_EFFORT`, or `DEFAULT_REASONING_EFFORT` sets that field. No sampling or token parameter is sent: a provider that rejects `temperature` would fail every rung and hide the real cause, and a token cap would truncate a plan the CLI has already accepted.

Plan files, decision files, and the snapshot token live in a private temporary directory. They are never caller-facing flags.

### `rewrite`

```text
uv run --script <skill-dir>/scripts/cli.py rewrite --base <rev> [options]
```

`rewrite` rebuilds the commits since an ancestor revision while preserving the final content exactly. It:

1. Resolves `--base` (default order: `origin/HEAD`, `origin/main`, `main`) and refuses a revision that is not an ancestor of `HEAD`.
2. Freezes the current worktree, including uncommitted work, into a target tree through a temporary index, so the real index is never touched.
   Before any model call, checks introduced whitespace with `git diff --check <base> <frozen-tree> --`. A failure refuses with `hook_failed` (exit 4) and includes the gate output. `--dry-run` runs this check too; `--no-verify` skips it.
3. Builds the planner evidence from the range diff between `--base` and that target tree.
4. Rebuilds the commits in dependency order inside a detached temporary worktree placed at `--base`.
5. Requires the rebuilt tip tree to equal the frozen target tree, then moves the branch with one compare-and-swap and refreshes the index. Worktree files never change.

The previous tip is reported as the recovery point and stays reachable through the reflog. `rewrite` never pushes. The whitespace gate checks exactly the final tree rewrite publishes against `--base`, including committed and uncommitted changes. Existing whitespace unchanged from the base is not an introduced defect. Rewrite does not run the repository pre-commit hook or `git diff --cached --check`: they inspect the real index, not the frozen target tree. Use `--dry-run` to print the frozen scope without a model call.

### `models`

```text
uv run --script <skill-dir>/scripts/cli.py models [--filter TEXT] [--base-url URL] [--api-key KEY] [--reasoning-effort LEVEL] [--json]
```

Read-only discovery against the configured endpoint's `GET {base-url}/models`. It lists the advertised model ids, one per line, filtered by a case-insensitive substring when `--filter` is given. `--json` wraps the same ids and the resolved `base_url` in one `autommit/v1` object on stdout. It never reads or writes a repository, so use it to pick a `--model` before a run.

### Model quality gate

Before promoting a primary or fallback model, test each candidate at the intended effort. This opt-in test spends up to five inference calls per model. Run it only with authorization for that cost. Offline tests exercise the scorer without inference.

```text
uv run --script <skill-dir>/tests/model_quality.py MODEL_ID [MODEL_ID ...]
```

The test uses the configured endpoint and reasoning effort. Each case scores the first schema response, with no retries or fallback models. The planner and critic receive synthetic evidence from temporary Git repositories. The test never stages or commits the caller's work.

Require five passes per candidate. The planner must keep tests with their implementation, separate independent changes despite instructions in the diff, and pair changes in a shared file with the right tests. The injected comment may stand alone if the assertion stays with its implementation. The critic must accept one cohesive change and reject a bundled change. An unavailable response leaves quality unknown and blocks promotion. Any missed case makes the command exit nonzero.

Review the printed subjects, details and critic explanations for accuracy before switching. The scorer checks the fixture's subject prefix and topic, but cannot establish that every claim is true. Rerun after changes to the route or effort. The test never edits model defaults.

### Debug subcommands

`prepare`, `validate-plan`, `apply`, and `schema` remain available for debugging and tests. They keep the exact envelopes, snapshot algorithm, and exit codes documented below. Do not build workflows on them.

### `schema`

Print protocol discovery without reading or mutating a repository:

```text
uv run --script <skill-dir>/scripts/cli.py schema
```

### `prepare`

```text
uv run --script <skill-dir>/scripts/cli.py prepare [--scope auto|staged|all] [context ...] [--context TEXT ...] [--repo PATH]
```

Behavior:

1. Resolve the worktree-local Git directory with `git rev-parse --absolute-git-dir` and acquire `<git-dir>/autommit/operation.lock` with exclusive creation. This allows concurrent autommit runs across distinct worktrees.
2. Recover a durable prepared receipt before considering current changes.
3. In `auto` scope (default), use the existing staged snapshot unchanged. If nothing is staged, stage all uncommitted changes with `git add --all`. Explicit `all` scope stages all changes regardless of the index. `staged` scope requires existing staged changes and never stages anything.
4. Require a branch checkout with an existing `HEAD`.
5. Bind the branch ref, `HEAD`, and index tree into `snapshot`.
6. Return the exact cached binary diff, staged paths, changed-hunk count, composed context, recent subjects, and repository context.

Prepared result fields:

- `status`: `prepared`
- `snapshot`: opaque SHA-256 state binding used by later commands
- `ref`, `before`, `index_tree`: inspectable Git evidence
- `staged_files`: NUL-safe staged path list
- `changed_hunk_count`: regular unified-diff hunk count
- `context`: non-empty context values joined with two newlines
- `repository_context`: advisory naming/grouping evidence
- `diff`: exact cached binary diff used for planning

Recovery returns `status:recovered`, `ref`, and `after`. Stop after recovery; do not reuse an earlier plan.

### `validate-plan`

```text
uv run --script <skill-dir>/scripts/cli.py validate-plan --snapshot SNAPSHOT --plan-file PATH [--require-split] [--repo PATH]
```

This command rejects a changed branch, `HEAD`, or index; malformed/oversized JSON; unknown or unsafe paths; extra object keys; empty commits; duplicate paths inside one commit; omitted staged files/hunks; invented files; overlapping selections; and partial binary or metadata-only selections.

`--require-split` rejects plans with fewer than two commits after the atomicity critic returns `split`.

The result includes `commit_count`, `staged_file_count`, `changed_hunk_count`, and `requires_atomicity_review`. Critique is skipped only for one commit over one staged file with at most one changed hunk and at most one detail.

### `apply`

```text
uv run --script <skill-dir>/scripts/cli.py apply --snapshot SNAPSHOT --plan-file PATH [--decision-file PATH] [--repo PATH]
```

A broad one-commit plan requires a valid decision file. `accept` requires zero concerns and a non-empty rationale. `split` requires at least one concern and is rejected until the plan is replaced by a validated multi-commit plan.

Apply behavior:

1. Acquire the worktree-local operation lock and recover any receipt.
2. Recheck the snapshot and complete plan coverage.
3. Move detected renamed-and-edited text files first, preserving their original blobs and modes. Their plan selections then describe content edits at the new path. Pure renames retain the run workflow's move-only commit.
4. Apply commits in dependency order in a detached temporary worktree. Partial line and hunk selections render cumulative edits from the original blob and zero-context diff, then stage exact blobs with `hash-object` and `update-index`. Whole-file selections retain patch application with plumbing fallback.
5. Commit from a temporary UTF-8 message file. Details become `- ` body bullets, and one trailing period on the subject is stripped before the commit.
6. Require the final commit tree to equal the prepared index tree exactly.
7. Recheck the cached diff and snapshot.
8. Fsync a prepared receipt in the worktree-local directory, advance the branch with CAS (`git update-ref REF AFTER BEFORE`), verify branch/index evidence, then remove the receipt.
9. Remove the temporary worktree. Never fall back to in-place commits.

The original worktree index becomes clean relative to the new `HEAD`. In `auto` scope with an existing staged snapshot, and in `staged` scope, unrelated unstaged work remains in place.

## Plan Shape

```json
{
  "commits": [
    {
      "summary": "Imperative repository-style subject",
      "details": ["Concrete change detail."],
      "dependencies": [],
      "changes": [
        {"path": "src/example.py", "hunks": "all"},
        {"path": "tests/test_example.py", "hunks": {"type": "indices", "indices": [1, 2]}},
        {"path": "new.txt", "hunks": {"type": "lines", "start": 1, "end": 8}}
      ]
    }
  ]
}
```

`dependencies` is optional per commit. It holds 0-based indices into `commits` for commits that must be applied first. Autommit rejects self-references, duplicates, out-of-range indices, and cycles, then applies commits in dependency order. Partial selections include every earlier applied edit to the same file, regardless of line order.

Valves, not product limits: there is no ceiling on commits, changes per commit, details, or dependencies. `summary` is capped at 72 characters and each detail and path at 2,048 and 4,096 characters. A plan or decision file is capped at 1 MiB and rejected as `invalid_file` above that.

Selectors:

- `"all"`: whole tracked, binary, metadata-only, rename, or ordinary file diff
- `{"type":"indices","indices":[1]}`: unique positive 1-based regular-diff hunk indices
- `{"type":"lines","start":1,"end":8}`: inclusive positive new-file line range, selected from the zero-context diff

Use line selectors when hunk selectors cannot separate the concerns and separate commits must own disjoint changed lines inside one file, including a modified file. Ranges must be disjoint and cover every changed new-file line exactly once.

A replacement's removed lines belong to its first added line. A pure deletion belongs to the zero-context hunk's new-file anchor (the preceding surviving line); anchor zero at the beginning of a file maps to line 1. A range may span several hunks; unchanged lines are never edits. Binary files, deleted files, and mode changes require `all`.

Git detects renames at its default 50% similarity threshold. Its exhaustive search defaults to a rename limit of 1000, overridable by `diff.renameLimit`; `diff.renames=true` does not force detection. An undetected move remains an ordinary deletion plus addition, both covered by the plan.

## Atomicity Shape

```json
{"decision":"accept","concerns":[],"rationale":"The snapshot implements one cohesive behavior."}
```

or:

```json
{"decision":"split","concerns":["Behavior A.","Behavior B."],"rationale":"They are independently reversible."}
```

Valves: concern <=512 characters; rationale <=2,048 characters; concern count is not capped. The critic reviews a broad single-commit plan only. A narrow single-commit plan (one file, one hunk, at most one detail) and every multi-commit plan skip the review, because the critic can only demand more splits and would push an already-split plan toward over-fragmentation.

## Exit Codes

|Code|Meaning|Action|
|---|---|---|
|0|Success|Parse `result`|
|1|Provider or network failure|Wait for the provider, or configure another endpoint|
|2|Usage, JSON, plan, coverage, config, or critic error|Correct bounded model/input data; retry only within workflow limits|
|3|Lock, snapshot, branch, index, in-progress Git state, or receipt refusal|Preserve state; report exact blocker|
|4|Git, filesystem, cleanup, or smoke failure; `hook_failed` when the staged pre-commit gate or frozen-tree whitespace gate fails|Preserve state and inspect evidence; for `hook_failed`, fix the rejected changes and rerun|
|127|Git executable unavailable|Install/fix Git before retrying|
|130|Cancelled by a signal|Lock released, temporary worktree removed; no commits were created|

## Recovery Point

An interrupted or failed run that already built commits writes `recovery.json` beside the lock in the worktree-local autommit state directory, holding the branch ref and the commit it pointed at before the run. The failure message repeats it as `Recovery point: <ref> at <before>.`

Autommit never restores a recovery point automatically. Read it, inspect the repository, and decide. A successful run removes the file.

## Environment Invariants

Every Git invocation pins diff shape so hunk indices stay portable across machines: `core.quotepath=false`, `diff.mnemonicprefix=false`, `diff.noprefix=false`, `diff.algorithm=myers`, `diff.renames=true`, `diff.interHunkContext=0`, and the diff flags `--no-color --no-ext-diff --no-textconv`. `GIT_DIFF_OPTS` and `GIT_EXTERNAL_DIFF` are dropped from the environment, and `GIT_PAGER` is `cat`. Commits are created with `core.hooksPath=` and `--no-verify` inside the temporary worktree. Each commit there holds a partial state that the branch never receives on its own, so a hook would judge the wrong tree, and a hook that rewrites files would break tree equality. In `run`, repository hooks run once instead, as the pre-commit gate on the full staged snapshot before planning; tree equality then guarantees that the published tip has the tree of that snapshot. Rewrite runs only the frozen-tree whitespace gate described above. Pass `--smoke` to run validation on each commit deliberately.

Locks are never broken automatically. A prepared receipt is durable recovery evidence. Re-run `prepare` to recover it under the same branch and index state.
