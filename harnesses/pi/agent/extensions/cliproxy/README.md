# CLIProxyAPI provider

Registers the `cliproxy` provider through `pi.registerProvider` and refreshes its catalog through the
`refreshModels` primitive. `sync` replaces `${CLIPROXY_CLIENT_BASE_URL}` with the deployment endpoint.
Types come from the installed `@earendil-works/pi-coding-agent` package (`ExtensionAPI`,
`ProviderModelConfig`); the runtime catalog reads come from `@earendil-works/pi-ai/providers/all`, which
Pi resolves for hosted extensions. The file has no local type declarations and passes `tsc --strict`.

The asynchronous extension factory reads the last discovered catalog before registering the provider.
Pi waits for the factory before choosing a model and serving the first RPC catalog request. If the cache
is missing, invalid, or older than seven days, the factory tries bounded discovery before registration.
The gateway gets up to ten seconds and external metadata up to two seconds from the start of discovery.
If metadata is slow, Pi can still register the gateway's models using available metadata. If the gateway
lookup fails, the built-in fallback registration is available until a later network refresh.

Discovery order during a network-enabled refresh:

1. `GET {baseUrl}/models` lists the gateway's current model ids.
2. The gateway's own model data wins for limits and thinking levels, because the gateway enforces it:
   - `GET {origin}/v1beta/models` (Gemini format) reports `inputTokenLimit` and `outputTokenLimit`
     only when the gateway knows them. The OpenAI-format listing omits limits, and the Codex catalog
     fills unknown context windows from a template, so neither is read for limits.
   - `GET {baseUrl}/models?client_version=999.0.0` (the Codex catalog) lists each model's
     `supported_reasoning_levels`. The gateway rejects or clamps any other level, so this list replaces
     every other effort source. Work modes (`ultra`, `persistent`) are not thinking levels and are
     dropped; `none` maps to `off`; an empty list marks the model as non-reasoning. The version must
     be at least Codex 0.144, or the gateway hides `max`.
   - A failure of any gateway request aborts the refresh and keeps the previous catalog, so a
     partial catalog is never published.
3. `https://models.dev/api.json` supplies pricing and modalities, and fills limits and levels the
   gateway omits, for ids it knows. Lookups try the exact id, the segment after the last `/`, then the same keys with a trailing
   thinking-level qualifier (`-minimal`, `-low`, `-medium`, `-high`, `-xhigh`, `-max`, `-thinking`) removed, so
   `claude-haiku-5-5-high` resolves to the catalog's `claude-haiku-5-5` row. When several catalog rows
   share a key, the row with the widest context window wins.
4. Known gateway models absent from models.dev (such as `devin/swe-2`) resolve from static catalog
   overrides before falling back to metadata-free defaults.
5. Nonpositive limits use the defaults in `index.ts`. Image-model catalog entries often carry zero
   token limits; those values must not invalidate the entire startup cache.

Display names carry the upstream pool in parentheses: multi-segment ids (`<pool>/<vendor>/<model>`)
use the id's pool segment, while single-segment OAuth-pool ids fall back to the gateway's `owned_by`
field (e.g. `GPT-6.2 Sol (openai)`, `Claude Haiku 5.5 (anthropic)`).

## Per-model request metadata

One provider fronts many upstreams, so a model's request dialect cannot come from the provider or
base URL. Each discovered model instead carries `compat` and `thinkingLevelMap` resolved from pi's
shipped catalog, which already authors them per model:

- The catalog is indexed once per process by model id and by `provider/modelId`. A gateway id resolves
  through progressively shorter `/`-joined suffixes, so `command-code/meta/muse-spark-1.3-contributor`
  reaches the catalog's `meta/muse-spark-1.3-contributor`.
- When several shipped providers publish the same suffix, the provider named as a segment of the
  gateway id wins, so `opencode-go/deepseek-v4-pro` keeps the `opencode-go` dialect.
- Only `openai-completions` models contribute compatibility metadata for Chat Completions requests.
  Models advertised with an Anthropic endpoint use `anthropic-messages` at the gateway origin instead,
  without Chat Completions compatibility flags. This preserves Claude thinking blocks and signatures.
- Unprefixed models owned by `openai` use `openai-responses`, which replays encrypted reasoning
  between turns. Prefixed pools stay on Chat Completions.
- Thinking levels come from the gateway's effort list when it publishes one (see discovery). Without
  one, the shipped catalog's `thinkingLevelMap` applies, then the models.dev `reasoning_options`
  effort list for models newer than the shipped catalog.

The gateway's effort list is only as accurate as its configuration: an OpenAI-compatible upstream
model without configured levels is listed with `low`, `medium`, and `high`. Fix such gaps where the
gateway is configured, not here.

Without this resolution a reasoning request carries `reasoning_effort` only. Models whose upstream
dialect requires a `thinking` field never enable extended thinking, and levels the model does support
are absent from `thinkingLevelMap`, so pi clamps the selected level to the highest mapped one.

The Pi-owned models.dev snapshot is cached at `$XDG_CACHE_HOME/agents/models-dev-pi.json`
(`~/.cache/agents/models-dev-pi.json` by default) and published by atomic replacement. The cache carries
its own format version and is ignored when that version changes. A failed fetch reuses the cached
snapshot. The discovered model catalog is stored separately at
`$XDG_CACHE_HOME/agents/cliproxy-models.json`. It is endpoint-bound, validated and expires according to
the constants in `index.ts`; writes use atomic replacement so simultaneous Pi sessions cannot expose
a partially written file. A failed gateway request retains the cached catalog. Models briefly absent
from successful nonempty listings remain available until the missing-listing threshold is reached,
including across process restarts. Empty listings do not count as removals.

Cache-only refreshes never contact the network. Set `PI_OFFLINE=1` to skip startup discovery and network
refreshes, including when the local cache has expired.

If a discovered gateway model has no catalog context limit, discovery bypasses the cache TTL and
fetches models.dev again before assigning fallback metadata. Missing-model retries are limited to
one catalog fetch per hour in each running process (including failed fetches); a normal TTL refresh
also counts as an attempt. Known models keep using the cached snapshot. Catalog requests honor the
discovery abort signal. This is demand-driven during provider refresh, not a background timer.

If the selected model still needs a fallback context limit, the extension warns once per model per
extension load in UI sessions, on startup, model selection, or before the next agent run. `/reload`
loads changed extension code; a fresh Pi process also picks it up.

## Transient stream failures

The `message_end` handler normalizes the specific gateway stream-drop errors in `retry.ts` to wording
Pi recognizes as retryable. It only changes failed `cliproxy` assistant messages and leaves already
retryable errors, authentication failures, other providers and successful turns unchanged. Pi owns
retry scheduling and attempt limits; the extension does not start a separate retry loop.

## Validate

Pi's host packages are installed only in the synced home. Run the tests from a copy that links them:

```sh
T=$(mktemp -d); cp -R harnesses/pi/agent/extensions/cliproxy "$T/cliproxy"
ln -s ~/.pi/agent/extensions/node_modules "$T/node_modules"
(cd "$T" && bun test cliproxy/)
git diff --check
```

For runtime checks, invoke the installed Pi binary directly with a separate `PI_CODING_AGENT_DIR`,
not the sync-managed `pi` wrapper. Never pass a temporary `XDG_CACHE_HOME` to a sync-managed launcher:
reconciliation can rewrite shared tool launchers to paths inside that temporary cache.
In a fresh RPC session with an empty cache, send `get_available_models` as the first command. Confirm
that the expected models have provider `cliproxy`, then select one by that provider and inspect
`get_state`. After deploying an extension change, restart RPC hosts or use `/reload` in interactive Pi.
