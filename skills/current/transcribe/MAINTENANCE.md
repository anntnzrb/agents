# Transcribe maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when `probe` reports drift, when a new speech model claims to beat the current ones, or when Groq changes its models or limits.

## Check for drift

```bash
uv run --script <skill-dir>/scripts/cli.py probe
```

`probe` compares each pinned fact with its publisher. Exit `1` means that at least one differs or could not be read. A newer revision or release is a reason to run the benchmark, not a reason to upgrade.

The facts below were observed on 2026-12-30 with `transcribe-cpp` 0.6.0, on Linux with an Intel GPU and on macOS with an M4. `probe` cannot see them:

| Fact | Used by | Check |
| --- | --- | --- |
| Groq's free plan allows 10 requests per minute, 100 per day, and 1,800 seconds of audio per hour and 7,200 per day for each model | `max_seconds` in `models.toml`, Limits in `SKILL.md` | [Rate limits](https://console.groq.com/docs/rate-limits), or the `x-ratelimit` headers of a reply |
| Groq accepts prompts of 224 tokens and files of 25 MB | `MAX_CONTEXT` in `lib/transcribe/groq.py`, the Opus copy in `lib/transcribe/audio.py` | [Speech to text](https://console.groq.com/docs/speech-to-text) |
| Whisper translates English into Spanish in mixed speech and skips passages | Correct the drafts in `SKILL.md` | Read its drafts of the `spg` clips |
| Cohere ignores vocabulary and prompts | `--context` goes only to Groq | `Model.supports("vocabulary")` |
| The runtime splits long audio by itself | `Engine.transcribe` in `lib/transcribe/local.py` | Transcribe a file of more than 40 seconds and compare its end with the audio |

## Compare engines

1. Pick candidates from the [transcribe.cpp models](https://github.com/handy-computer/transcribe.cpp), the [Open ASR Leaderboard](https://huggingface.co/spaces/hf-audio/open_asr_leaderboard), and the hosted services in the newest snapshot. Published scores use other audio, so use them only to choose candidates.
2. Build the public clips once, then run each engine. `run` resumes, so repeat it after Groq's hourly limit.

   ```bash
   uv run --script <skill-dir>/scripts/benchmark.py prepare <temp-dir>/transcribe-benchmark
   uv run --script <skill-dir>/scripts/benchmark.py run <temp-dir>/transcribe-benchmark --engine cohere
   uv run --script <skill-dir>/scripts/benchmark.py run <temp-dir>/transcribe-benchmark --model <file.gguf>
   uv run --script <skill-dir>/scripts/benchmark.py score <temp-dir>/transcribe-benchmark
   ```

   For a hosted service, write its text to `drafts/<engine>/<clip>.txt` in that folder, and `score` includes it. Upload only the public clips. Some of them allow non-commercial use only, so never commit them.
3. Read the drafts of the worst clips. An empty or cut draft can be a crash of the GPU or an unfinished run instead of a bad model. Move that draft out of its folder and repeat `run` with `--cpu` before you reject an engine. `score` leaves out empty drafts and shows how many clips it counted.
4. Weigh `spg` first, because mixed Spanish and English is the hardest case that the skill has to handle. A difference below one point on this set is noise.
5. Compare the final transcript as well. On one recording that the user knows, correct the drafts with and without the new engine, and count the names and terms that come out right.
6. Propose the change to the user, with its price and what it uploads.

## Replace an engine

1. Change its section in `models.toml`: name, repository, full commit, file, and checksum. Hugging Face shows the checksum on the file's page.
2. Update the engine names, sizes, and speeds in `SKILL.md`.
3. Write `references/model-snapshot-<YYYY-MM-DD>.md` with the method, scores, prices, sources, and gaps. Move over the results that still hold, then delete the old file.
4. Run the gates with `--tests`, then one real `run` with Groq and one with `--local`.

To upgrade the runtime, change `transcribe-cpp` in both `scripts/cli.py` and `scripts/benchmark.py`, then repeat step 4 and the manual checks above.

## Settled decisions

- The user chose the local engine as the base and Groq as the second opinion. Report evidence against it and ask before changing it.
- The skill prints two drafts and leaves the merge to the agent. In the user's test, correction with context mattered more than the choice between the best engines.
- Groq never sets the base, because its output can read well and still be a translation.
- `run` waits out Groq's limit per minute. A wait of 65 seconds or more hands over to the backup model, because the hourly allowance takes longer than running the model.
- The runtime comes from prebuilt wheels. Building it from source needs a compiler on every computer, and the public clips checked both ways gave the same text.
