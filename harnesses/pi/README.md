# Pi harness source

## Herdr integration

Sync prunes local extension installs. Regenerate both integrations from the repository root and commit the generated files unedited. Keep Herdr's filenames so status checks find them. Separate homes prevent OMP from resolving to Pi's extension directory.

```sh
HOME=$PWD/harnesses PI_CODING_AGENT_DIR=$PWD/harnesses/pi/agent herdr integration install pi
HOME=$PWD/harnesses PI_CONFIG_DIR=omp herdr integration install omp
```

Run `herdr integration status` after sync publishes the files. It checks the installed homes.

## Claude compaction trigger

Pi compacts above `contextWindow - reserveTokens`. `compaction.modelOverrides` in `agent/settings.json` makes the gateway's 1M-context Claude models compact near 400K tokens, as Claude Code does. Pi matches exact `provider/modelId` keys only, so a new 1M Claude model needs its own entry; without one it compacts near the full window.

## Validate active extensions

Run the test suite from the repository root:

```bash
uv run --script .github/scripts/ci.py harness pi
```

CI excludes legacy extensions and blocks provider HTTP requests. For live checks, use a temporary project. Load the provider explicitly with `-e` when using `--no-extensions`. Keep JSONL logs outside the search scope. Verify tool calls and effects in the events. Reload interactive sessions with `/reload` and restart RPC hosts after publication.
