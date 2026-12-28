# Separation model snapshot, 2026-12-27

Evidence behind `models.toml`. `MAINTENANCE.md` has the procedure that replaces it.

## Contents

- [Method](#method)
- [Single models, hidden songs](#single-models-hidden-songs)
- [Blends, hidden songs](#blends-hidden-songs)
- [Vocals](#vocals)
- [Layers](#layers)
- [Overlap](#overlap)
- [Inference speed](#inference-speed)

## Method

- 16 songs of the MUSDB18-HQ test set, one 20 second clip each at the loudest vocals. Eight songs were used to choose, and eight stayed hidden until the end.
- Score: signal-to-distortion ratio (SDR) of the instrumental in dB, higher is better. Vocal leak: remaining vocal energy in dB, lower is better.
- NVIDIA GTX 1080 with 8 GB, `audio-separator` 0.49.2, PyTorch 2.14.1 with CUDA 12.6.
- Limits: some models may have been trained on MUSDB songs. Speed on Apple Silicon was not measured.

## Single models, hidden songs

| Model | Instrumental SDR | Vocal leak | Seconds for a 276 s song |
| --- | --- | --- | --- |
| BS-Roformer Vocals Revive V2 (unwa) | 18.50 | -29.5 | 208 |
| BS-Roformer Vocals Revive V3e (unwa) | 18.40 | -29.5 | 211 |
| BS-Roformer viperx 1296 (368) | 18.09 | -31.6 | 352 |
| BS-Roformer viperx 1297 (317) | 18.04 | -32.7 | 353 |
| Mel-Band Roformer Big Beta 6x (unwa) | 18.00 | -28.7 | 172 |
| Mel-Band Roformer Kim FT2 bleedless (unwa) | 17.96 | | |
| BS-Roformer SW | 17.79 | -28.3 | 78 |
| Mel-Band Roformer Vocals (becruily) | 17.64 | | |
| BS-Roformer Instrumental Resurrection (unwa) | 17.36 | | |
| BS-Roformer Instrumental Resurrection (gabox) | 17.04 | | |
| Mel-Band Roformer InstVoc Duality V2 (unwa) | 16.78 | | |
| Mel-Band Roformer Inst V1e+ (unwa) | 16.61 | | |
| Mel-Band Roformer Inst Fv7z (gabox) | 16.61 | | |
| Mel-Band Roformer Inst V8 (gabox) | 16.49 | | |
| Mel-Band Roformer Instrumental (becruily) | 16.46 | | |
| BS-Roformer Vocals Resurrection (unwa) | 12.30 | | |

Vocals Resurrection recovered too little vocal energy on every clip. The cause is unknown, so its score may not reflect the model.

## Blends, hidden songs

| Blend | Instrumental SDR | Against viperx 1297 |
| --- | --- | --- |
| Revive V2 + SW, the `best` recipe | 18.56 | +0.52 dB, 95% 0.21 to 0.94, better on 8 of 8 |
| viperx 1296 + Revive V3e + SW + Beta 6x | 18.64 | +0.60 dB, better on 8 of 8 |
| `audio-separator` preset `instrumental_clean` | 17.08 | -0.96 dB |
| `audio-separator` preset `instrumental_balanced` | 16.94 | -1.10 dB |
| `audio-separator` preset `instrumental_full` | 16.38 | -1.66 dB |

The four-model blend gains 0.08 dB over the pair for about three times the run time.

## Vocals

Measured on 2026-12-28 with 45 second clips at overlap 1.5 in 16-bit. The score is the SDR of the vocals. In the quiet test, the vocals were 12 dB lower. The download server failed for six hidden songs, so this covers the eight tuning songs and only two hidden ones. None was chosen for having a choir.

| Model or blend | Tuning | Hidden | Quiet, tuning | Quiet, hidden |
| --- | --- | --- | --- | --- |
| Revive V2 + SW, the `best` recipe | 13.15 | 16.32 | 6.41 | 9.92 |
| `best` + Big Beta 6x (unwa) | 13.25 | 16.44 | 6.38 | 9.93 |
| BS-Roformer SW | 12.73 | 15.80 | 5.62 | 9.20 |
| BS-Roformer Vocals Revive V2 (unwa) | 12.49 | 16.11 | 6.14 | 9.77 |
| Mel-Band Roformer Big Beta 6x (unwa) | 12.47 | 15.89 | 5.51 | 9.03 |
| Mel-Band Roformer Vocal Fullness (aname) | 12.37 | 15.56 | 5.07 | 8.68 |
| Mel-Band Roformer Vocals Fv4 (gabox) | 12.33 | 15.59 | 5.05 | 8.38 |
| Mel-Band Roformer Vocals (becruily) | 12.27 | 15.56 | 4.97 | 8.19 |
| Mel-Band Roformer Kim FT3 (unwa) | 12.17 | 15.79 | 5.43 | 8.93 |

Vocal Fullness keeps more of the voice but lets more music through. On the tuning songs, its spectrum lacked 1.06 dB on average against 1.56 dB for `best`, and had 0.62 dB too much against 0.27 dB. SDR does not show which one sounds more natural.

## Layers

SDR of the SW layers on the same ten songs at normal vocal volume. Guitar, piano, and the rest count as one layer, because the reference has no separate stems for them.

| Layer | Mean | Worst song |
| --- | --- | --- |
| Drums | 12.22 | 5.03 |
| Bass | 9.73 | 0.34 |
| Other, guitar, and piano | 5.61 | 0.41 |

## Overlap

Higher overlap, mean over the 16 clips of 20 seconds:

| Model | Overlap 2 | Overlap 4 | Overlap 8 |
| --- | --- | --- | --- |
| Revive V2 | 17.230 | 17.236 | 17.274 |
| SW | 16.792 | 16.806 | not measured |

Lower overlap, mean over 45 second clips of the same songs, in 16-bit:

| Overlap | `best` recipe | Largest loss on one song | Seconds for all clips |
| --- | --- | --- | --- |
| 2 | 17.81 | | 586 |
| 1.5, used by `split` | 17.82 | 0.08 dB | 442 |
| 1.25 | 17.79 | 0.14 dB | 380 |
| 1.1 | 17.81 | 0.10 dB | 344 |

## Inference speed

Revive V2 on one 45 second clip, best of three runs:

| Setting | Seconds | Difference from the default output |
| --- | --- | --- |
| Default, 32-bit | 31.4 | |
| Native 16-bit, used by `split` | 23.0 | -71 dB |
| Autocast | 23.8 | -73 dB |
| Regional `torch.compile` | 33.9 | None |

SW gained nothing from 16-bit. Computing only its vocal stem saved about 4%.

Complete `split` runs with 16-bit on the GPU and overlap 1.5, including loading:

| Computer | Audio | `best` | `fast` |
| --- | --- | --- | --- |
| GTX 1080, Windows | 232 s | 147 s | 57 s |
| Core i5-12400 without a GPU, NixOS in WSL | 20 s | 251 s | 86 s |

The model scores above come from the 32-bit default at overlap 2.
