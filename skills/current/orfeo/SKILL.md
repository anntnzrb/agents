---
name: orfeo
description: "Use when splitting vocals from songs, making instrumentals or stems, trimming audio or video, sorting music files, or analyzing tempo and key."
license: AGPL-3.0-or-later
metadata:
  author: anntnzrb
---

# Orfeo

Process local music and video files: `sort`, `split`, `mix`, `notes`, `trim`, `analyze`. To download from YouTube, use the `youtube` skill first.

## Public entrypoint

```text
uv run --script <skill-dir>/scripts/cli.py <command> [options]
```

Requires `ffmpeg`, `ffprobe`, and `uv` on `PATH`. `split` runs on an NVIDIA GPU or Apple Silicon when it finds one, and on the CPU otherwise. The first `split` downloads several gigabytes of packages and models.

## Common calls

```text
sort "02 - Artist - Song.flac"
sort *.flac --dry-run
split song.flac
split video.mp4 --recipe fast
split song.flac --recipe layers
mix artist-song --without drums
notes artist-song
trim clip.mp4 --start 1:05 --end 1:32.5
analyze song.flac
status
```

## New songs

When the user hands over new songs, or asks to process one from a downloads folder, run `sort` on it first and use the path it prints. `sort` moves each song to `artist-title/artist-title.ext` beside it, without the track number. It never replaces a file.

- Sort only the songs that the request covers. Use `--dry-run` first when the tags look wrong or there are many files.
- Without a title tag, the name comes from the file name. Fix wrong tags before sorting.

## Song folder

Everything about one song stays in its own folder. Run only what the user asked for; each command adds its files and rewrites the notes.

```text
artist-title/
  README.md          for the user: what to play and where the sound is
  metadata.json      for you: levels, sound ranges, and models of every file
  artist-title.flac  the original
  versions/          artist-title-instrumental.m4a, a cappella, and mixes
  layers/            drums.flac and one file for every other layer
```

- Names are lowercase with hyphens, so that they work on every system. Keep that style in files that you add. The tags hold the real title and artist.
- Read `metadata.json` before you answer questions about a file or choose layers. `sound_s` lists the ranges with sound, and `loudest_s` is the best place to start listening.
- A layer that is silent for minutes can still hold a short part. Never call it empty or delete it without checking `sound_s`.
- After you move, rename, or delete a file there, run `notes <song folder>`.

## Split

| Recipe | Use |
| --- | --- |
| `best` (default) | Instrumental and a cappella at the highest measured quality |
| `fast` | The same outputs from one model, when the user wants speed over quality |
| `layers` | Separate vocals, drums, bass, guitar, piano, and other |

- `best` and `fast` write 256 kbit/s M4A files to `versions`, for listening. `layers` writes 16-bit FLAC files to `layers`, for `mix`. `--out <folder>` sets another song folder.
- Outputs carry the source tags and cover. A video also gets a copy with the instrumental as its soundtrack.
- `layers` leaves out empty layers. A missing `guitar.flac` means that the model found no guitar. Synthesizers and effects usually land in `Other`.
- `split` stops before the work starts when an output exists. Ask before deleting an earlier result.
- Start from the best source available. A lossy file limits every stem.
- Without a supported GPU, `best` takes roughly 12 times the length of the song and `fast` 4 times. Tell the user before you start, and offer `fast`.
- Run one `split` at a time. Parallel runs compete for the same GPU memory.

### Report progress

`split` takes minutes. Start it as a background job that notifies you when it ends, then continue with other work or end the turn.

1. Progress lines go to stderr at every 5%, such as `orfeo: 45% running model 1 of 2, 2m 10s elapsed, about 2m 35s left`.
2. `status` prints the same state as JSON from any other process: `stage`, `percent`, `elapsed_s`, `left_s`, and `updated_s_ago`. Run it when the user asks how far the job is. Do not poll it in a loop.
3. Give the user times only from these numbers. `left_s` is `null` until the first chunk is done, and it excludes later downloads and model loading.
4. A growing `updated_s_ago` means that a chunk is slow or the process died. Check that the `pid` is alive before you call the job stuck.

When it ends, stdout lists the written files, one per line. Link them for the user. The recipes were chosen by measurement on other songs, so do not claim that a result is free of vocal traces unless you checked it.

## Mix

`mix <song folder>` builds a new version from existing layers in seconds, without running a model. If the song has no layers yet, run `split --recipe layers` first.

```text
mix artist-song --without drums
mix artist-song --only bass other
mix artist-song --gain vocals=-6 drums=3
mix artist-song --without drums --start 0:40 --end 1:10
```

- Layer names are `vocals`, `drums`, `bass`, `guitar`, `piano`, and `other`. An error lists the ones that exist.
- With `--start` or `--end`, the change applies only inside that range. The rest of the song keeps every layer.
- The result is an M4A file in `versions`. Always mix from the layers, not from an earlier M4A file.
- Keep the `layers` folder unless the user asks to delete it.

## Trim

- Times are `90`, `1:30`, or `1:02:03.5`. The output name contains the range unless `--out` sets it.
- FLAC and WAV cuts are exact and lossless. MP3, M4A, and Opus are cut at the nearest audio frame without encoding again.
- Video is encoded again so that the cut is exact. `--copy` avoids that, but the video then starts at the previous keyframe.

## Analyze

`analyze` prints JSON. Answer from its numbers, and name the uncertain ones:

- `tempo_bpm` can be half or double the tempo that a listener counts.
- `key` is reliable when `margin` is well above zero. When it is near zero, give `runner_up` too. The two are often relative keys.
- `sections_s` lists where the music changes. It does not say which part is a verse or a chorus.
- `encoding` describes the steepest drop above 14 kHz. A drop of tens of decibels near 16 to 20 kHz in a FLAC file suggests a lossy origin. It is not proof.

## Exit codes

`0` success, `1` runtime failure, `2` invalid input, `127` missing `ffmpeg` or `uv`. Errors go to stderr. After `checksum mismatch`, delete the named model file and run the command again. If it repeats, stop: the published model changed.

`ORFEO_MODEL_DIR` moves the model files to another folder.

## Required follow-up reads

| Need | Read | When |
| --- | --- | --- |
| Scores, run times, and rejected models | The newest `references/model-snapshot-<date>.md` | The user asks how good a recipe is or why it uses these models |
| Replacing a model or upgrading the separator | `MAINTENANCE.md` | The user asks for a better model, or a fresh download fails its checksum twice |
