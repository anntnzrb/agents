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

`scripts/separate.py` and `scripts/benchmark.py` pin the same packages. Change both, then run `uv lock --script` on each.

Recheck these facts of `audio-separator` 0.49.2. Orfeo depends on them, and nothing in its public API promises them:

| Fact | Used by | Check |
| --- | --- | --- |
| The chunk loop and the downloads call a module-level `tqdm` | `Meter` in `scripts/separate.py` | `split` prints percentages between 0 and 100 |
| `separate_numpy` returns stems by name and keeps the sample count | `separate` in `scripts/separate.py` | A real `split` passes the length check |
| `diffq` has no wheels for Python 3.14 | The separate Python 3.12 environment | `uv pip compile` for 3.14 on all three systems |

When the last fact no longer holds, merge `scripts/separate.py` into the main environment.

## Settled decisions

- `split` averages waveforms. Across 1,307 tested configurations, nothing beat a plain average.
- The model overlap stays at the value in `models.toml` or the model's own configuration. Higher overlap multiplied the run time for under 0.05 dB.
- Orfeo uses local models only. Hosted ensembles score higher but need an upload.
- Derived files drop the ISRC and streaming IDs, because those identify the original recording.
- Titles follow the Apple Music Style Guide: `Instrumental` and `A Cappella`, the first extra in parentheses and further ones in brackets.
