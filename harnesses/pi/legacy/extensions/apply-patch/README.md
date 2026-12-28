# GPT apply_patch

Pi lacks Codex's patch capability metadata. [model-catalog.ts](model-catalog.ts) contains the GPT subset of the Codex 0.170.0 catalog.

Sources: [tool selection](https://github.com/openai/codex/blob/rust-v0.170.0/codex-rs/core/src/tools/spec_plan.rs), [model lookup](https://github.com/openai/codex/blob/rust-v0.170.0/codex-rs/models-manager/src/manager.rs), [fallback metadata](https://github.com/openai/codex/blob/rust-v0.170.0/codex-rs/models-manager/src/model_info.rs), and [shipped catalog](https://github.com/openai/codex/blob/rust-v0.170.0/codex-rs/models-manager/models.json). When updating the snapshot, preserve each GPT entry's `slug` and `apply_patch_tool_type`, then run the model-selection tests.

Read-only tool selections stay read-only. With `--tools`, include `apply_patch` in the allowlist as well as `edit` or `write` for model switching. If the allowlist or `--exclude-tools` excludes `apply_patch`, the extension leaves the original tools active.

The extension invokes the installed `codex` CLI on `PATH` with `--codex-run-as-apply-patch`. This runs Codex's native patch engine locally without authentication or a model request. The hidden CLI flag was verified with Codex 0.170.0; keep the native execution tests passing when updating Codex.

The [grammar](grammar.ts) comes from [OpenAI Codex](https://github.com/openai/codex/blob/6b9826e3aa83b1a5947db50f4332cb9c65f1b340/codex-rs/core/assets/tools/apply_patch.lark), under [Apache-2.0](LICENSE). Pi sends it as a Lark custom tool when the model's Responses transport advertises `supportsOpenAIGrammarTools`. Other transports receive a JSON function tool with the same `input` string.

Multi-file execution is not transactional. On failure or cancellation, earlier changes may remain applied. Error output includes the native engine's report. Results over Pi's output limits are truncated, with the complete output saved to a temporary file whose path appears in the result.

The [pi-codex-conversion reference](https://github.com/IgorWarzocha/howaboua-pi-stuff/tree/main/packages/pi-codex-conversion) informed the tool shape and mutation queue integration. This extension uses the existing Codex installation rather than vendoring its Rust engine or replacing Pi's providers.

## Load and validate

Sync and CI skip this archived extension. To load it manually from the repository root:

```sh
pi --no-extensions -e ./harnesses/pi/legacy/extensions/apply-patch/index.ts
```

With Pi's host packages available to Bun, run:

```sh
bun test harnesses/pi/legacy/extensions/apply-patch/
git diff --check
```

Native engine assertions remain in `native.integration.ts`, outside Bun's default test discovery. Run them manually from an extension checkout with its dependencies installed and `codex` on `PATH`:

```bash
bun test ./apply-patch/native.integration.ts
```

This invokes the native patch engine locally without authentication or inference. Do not add this command to CI. For a fresh runtime check, use an authenticated GPT provider in a temporary working directory:

```sh
pi --no-extensions -e /absolute/path/to/apply-patch/index.ts \
	--provider openai --model gpt-6.2-sol --no-session --mode json -p \
	--tools read,bash,edit,write,apply_patch \
	'Use apply_patch to create proof.txt containing hello, then change it to goodbye. Read it to verify the result.'
```

Inspect the JSONL tool execution events and `proof.txt`. A custom gateway provider also needs its provider extension loaded with `-e`.
