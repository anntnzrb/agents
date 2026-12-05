# Mass transcript harvesting

Read before downloading transcripts or captions for more than a handful of videos, or when a caption fetch returns HTTP 429. These facts were measured live on 2026-12-04/05 against a residential connection; YouTube tuning changes constantly, so re-verify a block before trusting any fixed number here.

## Section index

- [Endpoint anatomy](#endpoint-anatomy)
- [Measured rate-limit behavior](#measured-rate-limit-behavior)
- [Dead ends, verified](#dead-ends-verified)
- [The working primary path](#the-working-primary-path)
- [Fallback ladder when timedtext is blocked](#fallback-ladder-when-timedtext-is-blocked)
- [Pacing and parallelism guidance](#pacing-and-parallelism-guidance)

## Endpoint anatomy

A transcript fetch needs at most these calls:

1. `GET youtube.com/watch?v=ID` once per process: scrape `INNERTUBE_API_KEY` and `INNERTUBE_CONTEXT_CLIENT_VERSION` from the page config. Both are global across videos. Do not re-fetch per video.
2. `POST youtubei/v1/player?key=KEY` per video with `{"context": ..., "videoId": ...}`. The response shape depends on the client in the context:
   - `ANDROID` client: `captions.playerCaptionsTracklistRenderer.captionTracks` is present, but there is no `microformat` (no upload date).
   - `WEB` client: `microformat.playerMicroformatRenderer.uploadDate` is present, but `captionTracks` is empty. Never assume one client serves both.
3. `GET <captionTracks[n].baseUrl>` per video: the timedtext XML with `<text start="1.5" dur="2.0">` elements in seconds. Snippet durations describe on-screen time, not speech; snippets overlap in time but never in text, so concatenation in start order reconstructs the transcript with no dedupe work.

So one transcript costs two requests after a one-time key scrape, and one metadata record costs one.

## Measured rate-limit behavior

- yt-dlp subtitle downloads trip HTTP 429 after roughly ten rapid caption fetches. yt-dlp fires four to six requests per video (watch page, several player clients, m3u8, JS challenge solving), which heats the IP far beyond the caption count itself. Do not use plain yt-dlp for mass caption harvesting.
- The block is endpoint-surgical: with timedtext returning 429, the watch page and the player API still returned 200. The player API stayed clean through hundreds of paced requests (321 metadata records in 97 seconds, zero failures).
- The 429 body is Google's generic abuse page ("your computer or network may be sending automated queries"). It applies per network, not per single address: the same block appeared over IPv4 and IPv6.
- Recovery is slow and resets on contact: still 429 after one hour of near-zero traffic, clear after roughly four idle hours. Every probe during a block risks extending it; probe at most once per 30-60 minutes when measuring recovery.
- TVHTML5 and other alternative player clients did not expose caption tracks for the tested videos; client switching is not a bypass.

## Dead ends, verified

- `--cookies-from-browser` on Chrome or Edge on Windows: Chromium 127+ encrypts cookies with app-bound encryption. yt-dlp cannot decrypt them (yt-dlp issue 10927), regardless of how the process is launched. Firefox uses a different scheme, but only helps if the user actually has a Firefox profile with a YouTube session.
- `youtubei/v1/get_transcript`: returns 400 "Precondition check failed" in every tested variant (params raw or decoded, click-tracking params, fresh client version, visitor data, full browser headers). The maintained `innertube` PyPI client fails the same way, and the equivalent issue is open on LuanRT/YouTube.js (#1102). Do not burn time here.
- YouTube Data API `captions.download`: restricted to the video owner. Useless for third-party channels.
- IPv6 rotation: pointless against a network-level abuse verdict. A whole /64 does not help.

## The working primary path

`scripts/transcript_harvest.py` implements it:

```bash
uv run --script <skill-dir>/scripts/transcript_harvest.py transcripts ids.txt outdir
uv run --script <skill-dir>/scripts/transcript_harvest.py meta ids.txt outdir
```

- ids file: one video id or URL per line, `#` comments allowed.
- Two requests per video (player POST plus timedtext GET), key scraped once.
- AIMD pacing: the delay shrinks on success and doubles on any 429, so the script finds the sustainable rate instead of relying on a guessed fixed pace. Two workers by default.
- Resume: existing `<id>.json` and `<id>.fail` files are skipped, so reruns continue where a block interrupted. Permanent failures (no captions, deleted videos) write `.fail`; 429s never do.
- Expected throughput when unblocked: 12 videos in 11 seconds in the reference measurement. When blocked, the script backs off and requeues instead of hammering.

Listing a channel's videos is a separate step and is not rate-limited: `yt-dlp --flat-playlist --dump-single-json "https://www.youtube.com/@HANDLE/videos"` (and `/shorts`, `/streams` for the other tabs) produces the id list in one cheap call. The flat entries lack upload dates; harvest them with the `meta` mode.

## Fallback ladder when timedtext is blocked

Ordered by proven reliability in the reference incident:

1. **Wait it out with the primary path.** Blocks clear in hours when traffic stops. Resume is free because of checkpointing. Best fidelity: proper casing and punctuation in the XML.
2. **Mirror sites through scraping infrastructure.** `youtubetotranscript.com/transcript?v=ID` serves the transcript as server-rendered HTML. It 403s plain scripted clients, but scraping services with real browsers (Firecrawl, Parallel) render it fine; this moves the request volume off the user's network entirely. Caveats: the mirror itself gets randomly rate-limited by YouTube ("YouTube's blocking is random", retry passes are mandatory), fidelity is slightly lower (casing and punctuation degradation), and AI-feature footer junk needs stripping in post. Measured: 281 of 321 pages extracted in one batch, remainder recovered on retry; a second service extracted 60 of 60 with no failures at four-way concurrency.
3. **Browser automation as last resort.** A real browser opening the transcript panel is legitimate traffic and essentially unblockable, but slow (tens of seconds per video). Only worth it for small counts.

Never hammer a blocked endpoint hoping the block lifts; every 429 extends it.

## Pacing and parallelism guidance

- Parallelism multiplies risk because the budget is per network. Prefer few workers with adaptive delay over many workers with fixed delay.
- The player API is cheap, timedtext is the scarce resource. Any pipeline step that only needs metadata (triage, dating, dedupe) should run against the player API, which tolerated hundreds of paced requests without a single 429 in the reference measurement.
- Batch metadata and transcript passes separately: metadata first (fast, safe), transcripts second (scarce, adaptive).
- Keep raw harvest output and cleaning separate: store the JSON per video, derive text downstream. Never re-harvest because the cleaner changed.
