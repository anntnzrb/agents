# CLIProxyAPI model discovery

Populates the `cliproxy` provider's source inventory using the OpenCode v2 provider transform API.
It is an Effect plugin (`@opencode/plugin/effect`): the plugin scope owns the transform registration
and the refresh fiber, so unloading or reloading the plugin releases both.
Setup reads the `baseURL` plugin option (a non-empty string; otherwise the plugin logs a warning and
stays inactive), fetches the gateway inventory, and registers a synchronous
`editor.add` transform with the provider endpoint and model inventory. Replaying the transform
performs no network requests. The option is the endpoint's single source of truth: sync renders it
from the deployment configuration.

Configured provider transforms run **after** plugin setup, so `ctx.provider.list()` during setup
cannot discover this configured provider. The plugin contributes its source first; the later
configuration supplies its name, runtime package, and API key.

Discovery:

1. `GET {baseURL}/models` lists the gateway's current model ids at setup and every five minutes.
   Alongside it, the plugin reads the gateway's own model data, which wins for limits and effort
   levels because the gateway enforces it:
   - `GET {origin}/v1beta/models` (Gemini format) reports `inputTokenLimit` and `outputTokenLimit`
     only when the gateway knows them. The input limit becomes the context window and replaces any
     catalog `limit.input`, since compaction uses the smaller of the two. The OpenAI-format listing
     omits limits, and the Codex catalog fills unknown context windows from a template, so neither is
     read for limits.
   - `GET {baseURL}/models?client_version=999.0.0` (the Codex catalog) lists each model's
     `supported_reasoning_levels`. The gateway rejects or clamps any other level, so this list replaces
     every other effort source. Work modes (`ultra`, `persistent`) are not efforts and are dropped; an
     empty list leaves the model without variants. The version must be at least Codex 0.144, or the
     gateway hides `max`.

   The three requests share one ten-second bound, including their bodies (the Codex catalog is
   several megabytes); the timeout aborts them, so a hung gateway delays plugin setup by at most that
   long. Envelopes are decoded with `Schema`; malformed entries are dropped individually. A failure of
   any request, or an empty listing, keeps the last inventory, so a partial inventory is never
   published, and logs a warning through the Effect logger into the OpenCode server log. A changed
   inventory calls `ctx.provider.reload()`; a reload that dies is logged and polling continues. A
   gateway that is down at startup therefore gains its models on the first successful refresh without
   a restart.
2. Metadata comes from OpenCode's own models.dev plugin, which adds every catalog provider to the
   provider editor before this transform runs and reloads providers when its snapshot refreshes.
   Deprecated and non-text catalog models are absent. Lookups try the exact id, the segment after the
   last `/`, then the same keys with a trailing thinking-level qualifier (`-minimal`, `-low`, `-medium`,
   `-high`, `-xhigh`, `-max`, `-thinking`) removed, so `claude-haiku-5-5-high` resolves to the
   catalog's `claude-haiku-5-5` row. When several rows share a key, the widest context window wins.
   Matched models copy name, family, release date, tool support, input modalities, tiered cost, and
   the limits the gateway omits.
   The family lets OpenCode pick a small model for session titles (`gpt-luna`, then `gemini-flash-lite`,
   `gemini-flash`, `claude-haiku`) instead of the session's own model.
3. Unknown ids keep the `Model.Info.default` limits and no cost.
4. OpenCode caps Claude models with a 1M context window at 432K, so they compact near 367K tokens.
   `opencode.jsonc` sets `limit.context` for each direct `claude-*` id to move that to 400K. Configured
   limits merge over the discovered model and match exact ids, so a new 1M Claude model needs its own
   entry; without one it keeps OpenCode's cap.

Every reasoning model ships `variants` so `variant_cycle` (`ctrl+t`) and the variant list work through
the proxy. The gateway's effort list decides them when it publishes one (see discovery). Without one,
catalog variants apply: they are spelled for each source package and mix effort levels with thinking
toggles and token budgets, so only effort ids (`none`, `minimal`, `low`, `medium`, `high`, `xhigh`,
`max`) whose settings name the id carry over; otherwise the Responses default ladder
(`none/minimal/low/medium/high/xhigh`) applies.

The gateway's effort list is only as accurate as its configuration: an OpenAI-compatible upstream
model without configured levels is listed with `low`, `medium`, and `high`. Fix such gaps where the
gateway is configured, not here. Each variant sets Responses-style settings (`reasoningEffort`, `reasoningSummary: auto`,
`include: reasoning.encrypted_content`) for `@opencode/ai/providers/openai`, this provider's package.
The gateway translates `reasoningEffort` to each upstream's native thinking control.

Display names carry the upstream pool in parentheses: multi-segment ids (`<pool>/<vendor>/<model>`)
use the id's pool segment, while single-segment OAuth-pool ids fall back to the gateway's `owned_by`
field (e.g. `GPT-6.2 Sol (openai)`, `Claude Haiku 5.5 (anthropic)`).
