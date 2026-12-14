# Live adapter contract

Read this before adding or changing a read-only live data adapter (`*-live`). It states the contract that every adapter meets and the optional capabilities an adapter adds only when it has the matching behavior.

## Contents

- Scope
- Core contract
- Optional capabilities
- Documented exceptions
- Tests and gates

## Scope

- A live adapter reads external data and exposes `scripts/cli.py` as its public entrypoint. It never writes to external services.
- Local writes happen only under an explicit output path or cache directory.
- Keep one output mode per command. Do not add a mode to fit this contract; adapt the existing one.

## Core contract

Every live adapter MUST meet every item below.

1. Discovery offline: `schema` (subcommand) or `--schema` (flag) prints one compact JSON object on stdout and exits `0`. It makes no network call and reads no credential.
2. Exit codes: `0` success, `1` runtime, service, or data failure, `2` usage or argument error. `127` is allowed for a missing required executable. `124` belongs to an outer timeout.
3. Stream split: stdout carries only the result. Errors, warnings, and progress go to stderr in human mode.
4. Machine envelope: the adapter's machine output mode (`--llm-json`, `--json`, or default JSON) has a top-level boolean `ok` on every success and failure.
5. Runtime failure in machine mode prints one compact object on stdout and exits `1`:

   ```json
   {"ok": false, "error": {"code": "SEARCH_FAILED", "message": "..."}}
   ```

6. Error `code` is a stable string. New codes use `SCREAMING_SNAKE_CASE`, are listed in `schema` under `error_codes`, and `message` is one line of human text.
7. Usage errors exit `2` with a stderr message. Printing a stdout envelope for usage errors is allowed but not required.
8. Identity keys such as `type`, `version`, `command`, and `schema_version` are adapter-owned. Keep the names an adapter already publishes.
9. Success payload fields sit at the top level or under `data`. Each adapter's `SKILL.md` states which. Do not move an existing adapter's payload without a breaking-change note in its `SKILL.md`.

## Optional capabilities

Add a capability only when the adapter has a real local artifact or cache to back it. Document each one in `SKILL.md` and list it in `schema`.

- `--snapshot <path>`: replay one explicit local artifact offline. Never fall back to the network. A missing or invalid snapshot is a failure, not a silent switch.
- `--cache-dir <path>`: an immutable, content-addressed cache. Its default follows platform conventions or an environment variable.
- `--allow-stale`: explicit permission to use last-good cached data when refresh fails. Without it, refresh failure is an error. `artificial-analysis-live` spells this as `--stale-policy allow-last-good`.

Rules for every capability:

- Never fall back to cache or a snapshot without the flag that allows it.
- Report freshness in the payload (for example `fresh`, `snapshot`, or `stale`). Do not make callers infer it.
- The payload marks any stale or historical data as such.

## Documented exceptions

These are current behavior. Do not add more exceptions.

- `amz-live --json` and `ebay-live --json` print a bare result array with no envelope. Their failures use the stderr path.
- `artificial-analysis-live` prints the JSON error envelope only with `--json-errors`. Its default error output is human stderr.
- `artificial-analysis-live` and `vals-live` exit `2` for a missing snapshot path where other adapters exit `1`. Keep the code of an existing adapter unless the change is deliberate.
- `livebench-live`, `vals-live`, `deepswe-live`, and `artificial-analysis-live` do not yet publish `error_codes` in `schema`. Add it when one of them changes.

## Tests and gates

Tests MUST drive `scripts/cli.py` as a subprocess with real files in a temporary directory. Use a loopback fixture for an external service, never a live call.

Cover at least:

- `schema` exits `0` with one JSON object and no network.
- One runtime failure in machine mode: empty stderr, `ok` false, `error.code` set, exit `1`.
- One human-mode failure: empty stdout, message on stderr, exit `1`.
- One usage error: exit `2`, empty stdout.

Run `uv run --script <skill-creator-dir>/scripts/cli.py gates <skill-dir> --tests`, then `quick-validate` and `lint` with the same `cli.py` on the changed skill. Verify that every documented flag and output key traces to executable behavior.
