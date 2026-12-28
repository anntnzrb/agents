# Orfeo maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when a new separation model claims to beat the current ones, when `split` reports a checksum mismatch on a fresh download, or when `audio-separator` or PyTorch needs an upgrade.

## Replace a model

Keep the set small: one default recipe, one fast recipe, and one for layers. A new model replaces an old one instead of joining it, unless the gain justifies its run time.

1. Find candidates in the [audio-separator model list](https://github.com/nomadkaraoke/python-audio-separator) and on the [MVSEP leaderboard](https://mvsep.com/quality_checker). Published scores come from different songs and settings, so use them only to choose candidates.
2. Run the benchmark with each candidate. Pass a wrong checksum first; the error prints the real one. Compare it with the publisher's file before you accept it, because loading a checkpoint can run code.

   ```bash
   uv run --script <skill-dir>/scripts/benchmark.py <temp-dir>/orfeo-benchmark --model-dir <model-dir> --candidate <file.ckpt>=<sha256>
   ```

   The clips come from MUSDB18-HQ, which allows non-commercial use only. Never commit them.
3. Choose on the tuning songs. Accept the choice only when the hidden songs confirm it: the 95% interval against the current recipe lies above zero.
4. Weigh the gain against the added run time. A 0.08 dB gain did not justify tripling it.
5. Split one full song that the user knows, and compare the vocal traces with the current result at the loudest vocal passages.
6. Update `models.toml`: the recipe, the checksum, and the measured `cost`. Delete models that no recipe uses.
7. Write a new `references/model-snapshot-<YYYY-MM-DD>.md` with the method, scores, and rejected candidates. Delete the old one, after moving over the results that still hold.
8. Run the gates with `--tests`, then one real `split` per recipe.

## Upgrade the separator

`scripts/separate.py` and `scripts/benchmark.py` pin the same packages. Change both, then run `uv lock --script` on each. Run `uv run --script scripts/benchmark.py --help` afterwards: both scripts use Python 3.12, but the tests run on a newer version and miss its import errors.

Recheck these facts of `audio-separator` 0.49.2. Orfeo depends on them, and nothing in its public API promises them:

| Fact | Used by | Check |
| --- | --- | --- |
| The chunk loop and the downloads call a module-level `tqdm` | `Meter` in `scripts/separate.py` | `split` prints percentages between 0 and 100 |
| `MDXCSeparator._roformer_chunk_starts` plans the chunks from a length, a chunk size, and a step | `set_overlap` in `scripts/separate.py` | A 45 second clip takes 6 chunks with Revive V2 |
| `separate_numpy` returns stems by name and keeps the sample count | `separate` in `scripts/separate.py` | A real `split` passes the length check |
| `diffq` has no wheels for Python 3.14 | The separate Python 3.12 environment | `uv pip compile` for 3.14 on all three systems |

When the last fact no longer holds, merge `scripts/separate.py` into the main environment.

## Faster engines to test

Both use other implementations of the same models, so compare their output with the current one before you switch.

- [turbo-roformer](https://github.com/LoggeL/turbo-roformer/blob/main/docs/benchmarks.md) for computers without a GPU. Its author reports 3:05 instead of 20:32 for a 4:12 song on a processor with bf16 instructions.
- [pymss](https://github.com/pymss-project/pymss/blob/main/docs/accelerators.md) for Apple Silicon, through MLX.

## Models to add

Both ran on the GTX 1080 through `audio-separator` 0.49.2, and their checkpoints load as plain weights. Neither has a quality score yet, so let the user hear a sample first.

| Use | Checkpoint | SHA-256 |
| --- | --- | --- |
| Drums into kick, snare, toms, hi-hat, ride, and crash | `MDX23C-DrumSep-aufr33-jarredou.ckpt` | `d2a4aa53eb584d21eead358a4e66d1882ad182911be018f052b5da73be9096d0` |
| Vocals into lead and backing; it names the backing stem `instrumental` | `bs_roformer_karaoke_anvuew.ckpt` | `206d04757cb5f75ca3b55f8a0a48f5c26aa2351d4ff3c7adbfc9affa30ea3ae4` |

Run them on the `drums` and `vocals` layers, not on the full song.

## Settled decisions

- `split` averages waveforms. Across 1,307 tested configurations, nothing beat a plain average.
- `OVERLAP` in `scripts/separate.py` is 1.5 for every recipe. Higher values multiplied the run time for under 0.05 dB, and lower ones cost single songs up to 0.14 dB.
- No echo removal on vocals. `dereverb-echo_mel_band_roformer_sdr_13.4843_v2.ckpt` treated a whole choir as echo and removed it.
- One model runs at a time. A single model keeps the GPU at 100%, and a second one mostly adds memory use.
- Processing stays in 32-bit float. Songs are written as AAC at 256 kbit/s because it plays on most devices. Layers are written as 16-bit FLAC because they are mixed again. For one 184 second song, nine 24-bit files took 167 MB and the same files in 16-bit took 79 MB.
- Songs peak at 1 dB below full scale, because AAC can overshoot.
- Orfeo uses local models only. Hosted ensembles score higher but need an upload.
- Derived files drop the ISRC and streaming IDs, because those identify the original recording.
- Titles follow the Apple Music Style Guide: `Instrumental` and `A Cappella`, the first extra in parentheses and further ones in brackets.
