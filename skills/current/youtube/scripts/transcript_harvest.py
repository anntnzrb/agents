# /// script
# requires-python = ">=3.14"
# dependencies = ["requests>=2.32", "defusedxml>=0.7"]
# ///
"""Mass-harvest YouTube transcripts and metadata through the innertube API.

Why this exists: yt-dlp caption mass-downloads trip HTTP 429 within about ten
rapid fetches because yt-dlp fires four to six requests per video (watch page,
several player clients, m3u8, JS challenge solving). This script uses exactly
two requests per video (one innertube player POST plus one timedtext GET) and
an adaptive AIMD delay that finds the sustainable rate instead of guessing it.
See references/transcript-harvest.md for the measured rate-limit anatomy and
the fallback ladder when timedtext is already blocked.

Usage:
    uv run --script transcript_harvest.py transcripts <ids-file> <outdir>
    uv run --script transcript_harvest.py meta <ids-file> <outdir>

The ids file holds one video id or watch/share/shorts URL per line. Output is
one `<id>.json` per video; existing files are skipped, so reruns resume.
Transcripts write `{"video_id", "language", "generated", "snippets"}` where
each snippet has `text`, `start`, and `duration` in seconds. Meta writes
title, upload_date, duration_s, views, keywords, description, and category.
Videos without captions or that permanently fail write `<id>.fail` with the
reason, so reruns skip them too; rate-limited videos are retried on rerun.
"""

import argparse
import json
import os
import re
import sys
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from secrets import SystemRandom
from typing import TypedDict, TypeIs, cast

import requests
from defusedxml import ElementTree

BASE_URL = os.environ.get("TRANSCRIPT_HARVEST_BASE", "https://www.youtube.com")
PLAYER_URL = BASE_URL + "/youtubei/v1/player?key={key}"
WATCH_URL = BASE_URL + "/watch?v={video_id}"
KEY_PATTERN = re.compile(r'"INNERTUBE_API_KEY":\s*"([a-zA-Z0-9_-]+)"')
VERSION_PATTERN = re.compile(r'"INNERTUBE_CONTEXT_CLIENT_VERSION":"([^"]+)"')
ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{11}$")
URL_ID_PATTERN = re.compile(r"(?:v=|youtu\.be/|/shorts/)([A-Za-z0-9_-]{11})")
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
ANDROID_CONTEXT: dict[str, object] = {
    "client": {"clientName": "ANDROID", "clientVersion": "20.10.38"}
}
# Endpoint split measured on 2026-12-04: the ANDROID player response carries
# captionTracks but no microformat; the WEB response carries microformat
# (uploadDate) but zero captionTracks. Never assume one client serves both.
WEB_CLIENT_NAME = "WEB"
HTTP_OK = 200
HTTP_TOO_MANY = 429
MAX_ROUNDS = 6

Json = dict[str, object]


def is_json_map(val: object) -> TypeIs[Json]:
    """Narrow an unknown JSON value to an object map."""
    return isinstance(val, dict)


def is_list(val: object) -> TypeIs[list[object]]:
    """Narrow an unknown JSON value to a list."""
    return isinstance(val, list)


def as_str(val: object) -> str | None:
    """Return the value as a string when it is one."""
    return val if isinstance(val, str) else None


class Snippet(TypedDict):
    """One caption chunk."""

    text: str
    start: float
    duration: float


@dataclass
class FetchOutcome:
    """Result of one video fetch attempt."""

    kind: str  # "ok", "permanent", "blocked", "error"
    detail: str = ""


class RateLimitedError(Exception):
    """HTTP 429 from any endpoint."""


class RateController:
    """AIMD delay shared across workers: shrink on success, double on 429."""

    def __init__(self) -> None:
        """Start at a conservative one second."""
        self.delay: float = 1.0
        self.lock: threading.Lock = threading.Lock()

    def success(self) -> None:
        """Additive decrease toward the floor."""
        with self.lock:
            self.delay = max(0.5, self.delay - 0.08)

    def blocked(self) -> None:
        """Multiplicative increase toward the ceiling."""
        with self.lock:
            self.delay = min(12.0, self.delay * 2)

    def current(self) -> float:
        """Read the current delay."""
        with self.lock:
            return self.delay


def normalize_video_id(raw: str) -> str | None:
    """Accept a bare id or any common YouTube URL form."""
    raw = raw.strip()
    if ID_PATTERN.match(raw):
        return raw
    match = URL_ID_PATTERN.search(raw)
    if match:
        return match.group(1)
    return None


def load_ids(path: Path) -> list[str]:
    """Read and normalize the ids file, dropping unparseable lines."""
    ids: list[str] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip() or line.strip().startswith("#"):
            continue
        vid = normalize_video_id(line)
        if vid:
            ids.append(vid)
    return ids


def fresh_session() -> requests.Session:
    """Browser-like session so requests blend into normal traffic."""
    session = requests.Session()
    session.headers.update({"User-Agent": USER_AGENT})
    return session


def acquire_key_and_version(
    session: requests.Session, sample_id: str
) -> tuple[str, str]:
    """Scrape the innertube key and current client version once per process.

    The key is global across videos; extracting it once keeps the per-video
    cost at one player POST instead of a watch-page fetch per video.
    """
    html = session.get(WATCH_URL.format(video_id=sample_id), timeout=20).text
    key_match = KEY_PATTERN.search(html)
    if not key_match:
        msg = "innertube api key not found in watch page"
        raise RuntimeError(msg)
    client_version = "2.20241201.00.00"
    version_match = VERSION_PATTERN.search(html)
    if version_match:
        # the version string sits bare in the page config; parsing the whole
        # ytcfg object with a regex is fragile because of nested braces
        client_version = version_match.group(1)
    return key_match.group(1), client_version


def context_for(mode: str, client_version: str) -> Json:
    """Build the innertube context for the harvest mode.

    Transcripts need ANDROID: it is the client whose player response includes
    captionTracks. Metadata needs WEB: only its response includes microformat
    with the upload date. Using the wrong client silently yields nothing.
    """
    if mode == "transcripts":
        return dict(ANDROID_CONTEXT)
    return {
        "client": {
            "clientName": WEB_CLIENT_NAME,
            "clientVersion": client_version,
            "hl": "en",
        }
    }


def player_post(
    session: requests.Session, key: str, context: Json, video_id: str
) -> Json:
    """POST the innertube player endpoint and return the parsed object."""
    resp = session.post(
        PLAYER_URL.format(key=key),
        data=json.dumps({"context": context, "videoId": video_id}),
        headers={"Content-Type": "application/json"},
        timeout=20,
    )
    if resp.status_code == HTTP_TOO_MANY:
        msg = "player 429"
        raise RateLimitedError(msg)
    parsed = cast("object", resp.json())
    if not is_json_map(parsed):
        msg = "player response is not a json object"
        raise RateLimitedError(msg)
    return parsed


def caption_track_url(player: Json) -> str | None:
    """Find the English caption track URL in a player response."""
    captions = player.get("captions")
    if not is_json_map(captions):
        return None
    renderer = captions.get("playerCaptionsTracklistRenderer")
    if not is_json_map(renderer):
        return None
    tracks = renderer.get("captionTracks")
    if not is_list(tracks):
        return None
    for track in tracks:
        if not is_json_map(track):
            continue
        language = track.get("languageCode")
        if isinstance(language, str) and language.startswith("en"):
            return as_str(track.get("baseUrl"))
    return None


def parse_timedtext_xml(xml_text: str) -> list[Snippet]:
    """Parse timedtext XML into snippets.

    Caption tracks serve `<text start="1.5" dur="2.0">` elements with times in
    seconds. Snippets overlap in time but never in text, so no dedupe is
    needed; concatenation in start order reconstructs the transcript.
    """
    root = ElementTree.fromstring(xml_text)
    snippets: list[Snippet] = []
    for node in root.iter("text"):
        text = (node.text or "").strip()
        if not text:
            continue
        start_raw = node.get("start")
        dur_raw = node.get("dur")
        snippets.append(
            {
                "text": text,
                "start": float(start_raw) if start_raw else 0.0,
                "duration": float(dur_raw) if dur_raw else 0.0,
            }
        )
    return snippets


def fetch_transcript(
    session: requests.Session, key: str, context: Json, video_id: str
) -> FetchOutcome:
    """Fetch one transcript payload. Two requests total."""
    try:
        player = player_post(session, key, context, video_id)
    except RateLimitedError:
        return FetchOutcome("blocked", "player 429")
    except (requests.RequestException, json.JSONDecodeError) as exc:
        return FetchOutcome("error", f"player {type(exc).__name__}")
    url = caption_track_url(player)
    if not url:
        return FetchOutcome("permanent", "no en caption track")
    try:
        resp = session.get(url, timeout=20)
    except requests.RequestException as exc:
        return FetchOutcome("error", f"timedtext {type(exc).__name__}")
    if resp.status_code == HTTP_TOO_MANY:
        return FetchOutcome("blocked", "timedtext 429")
    if resp.status_code != HTTP_OK or not resp.text.strip():
        return FetchOutcome("permanent", f"timedtext {resp.status_code}")
    try:
        snippets = parse_timedtext_xml(resp.text)
    except Exception as exc:  # noqa: BLE001 - malformed xml variants
        return FetchOutcome("error", f"parse {type(exc).__name__}")
    if not snippets:
        return FetchOutcome("permanent", "empty transcript")
    payload = {
        "video_id": video_id,
        "language": "en",
        "generated": True,
        "snippets": snippets,
    }
    return FetchOutcome("ok", json.dumps(payload))


def meta_as_int(value: object) -> int:
    """Coerce a JSON number-ish value, defaulting to zero."""
    try:
        return int(str(value or 0))
    except ValueError:
        return 0


def extract_meta(player: Json, video_id: str) -> Json:
    """Project the player response into flat metadata."""
    details_raw = player.get("videoDetails")
    details = details_raw if is_json_map(details_raw) else {}
    micro_container = player.get("microformat")
    micro: Json = {}
    if is_json_map(micro_container):
        micro_raw = micro_container.get("playerMicroformatRenderer")
        if is_json_map(micro_raw):
            micro = micro_raw
    keywords_raw = details.get("keywords")
    keywords = keywords_raw if is_list(keywords_raw) else []
    return {
        "id": video_id,
        "title": details.get("title"),
        "author": details.get("author"),
        "duration_s": meta_as_int(details.get("lengthSeconds")),
        "views": meta_as_int(details.get("viewCount")),
        "keywords": keywords,
        "description": as_str(details.get("shortDescription")) or "",
        "upload_date": micro.get("uploadDate") or micro.get("publishDate"),
        "category": micro.get("category"),
    }


def fetch_meta(
    session: requests.Session, key: str, context: Json, video_id: str
) -> FetchOutcome:
    """Fetch metadata for one video. One request."""
    try:
        player = player_post(session, key, context, video_id)
    except RateLimitedError:
        return FetchOutcome("blocked", "player 429")
    except (requests.RequestException, json.JSONDecodeError) as exc:
        return FetchOutcome("error", f"player {type(exc).__name__}")
    details = player.get("videoDetails")
    if is_json_map(details) and details.get("title"):
        # playability errors like "the page needs to be reloaded" are transient
        # staleness signals, not dead videos; content presence decides
        return FetchOutcome("ok", json.dumps(extract_meta(player, video_id)))
    status = player.get("playabilityStatus")
    reason = as_str(status.get("reason")) if is_json_map(status) else None
    return FetchOutcome("permanent", reason or "no video details")


class Stats:
    """Harvest counters shared across workers."""

    def __init__(self) -> None:
        """Zero every counter."""
        self.lock: threading.Lock = threading.Lock()
        self.ok: int = 0
        self.permanent: int = 0
        self.blocked: int = 0
        self.error: int = 0
        self.done: int = 0

    def record(self, kind: str, total: int, start: float) -> None:
        """Count one outcome and print progress every 25 completions."""
        with self.lock:
            self.done += 1
            if kind == "ok":
                self.ok += 1
            elif kind == "permanent":
                self.permanent += 1
            elif kind == "blocked":
                self.blocked += 1
            else:
                self.error += 1
            if self.done % 25 == 0:
                elapsed = time.time() - start
                print(
                    (
                        f"[{self.done}/{total}] {elapsed:.0f}s ok={self.ok} "
                        f"perm={self.permanent} blocked={self.blocked} err={self.error}"
                    ),
                    flush=True,
                )


Fetcher = Callable[[requests.Session, str, Json, str], FetchOutcome]


@dataclass
class Job:
    """Shared harvest state for every worker in the pool."""

    fetcher: Fetcher
    session: requests.Session
    key: str
    context: Json
    outdir: Path
    ctl: RateController
    stats: Stats
    total: int
    start: float


def make_worker(job: Job) -> Callable[[str], str]:
    """Build the per-video worker closure shared by all pool rounds."""
    rng = SystemRandom()

    def worker(video_id: str) -> str:
        outcome = job.fetcher(job.session, job.key, job.context, video_id)
        job.stats.record(outcome.kind, job.total, job.start)
        if outcome.kind == "ok":
            tmp = job.outdir / f"{video_id}.json.tmp"
            _ = tmp.write_text(outcome.detail, encoding="utf-8")
            _ = tmp.replace(job.outdir / f"{video_id}.json")
            job.ctl.success()
        elif outcome.kind == "permanent":
            _ = (job.outdir / f"{video_id}.fail").write_text(
                outcome.detail, encoding="utf-8"
            )
            job.ctl.success()
        elif outcome.kind == "blocked":
            job.ctl.blocked()
            return video_id  # requeue
        time.sleep(job.ctl.current() * rng.uniform(0.7, 1.3))
        return ""

    return worker


def run(mode: str, ids_path: Path, outdir: Path, workers: int) -> int:
    """Harvest loop with adaptive pacing and resume. Returns the exit code."""
    ids = load_ids(ids_path)
    if not ids:
        print("no usable video ids in input", file=sys.stderr)
        return 1
    outdir.mkdir(parents=True, exist_ok=True)
    pending = [
        vid
        for vid in ids
        if not (outdir / f"{vid}.json").exists()
        and not (outdir / f"{vid}.fail").exists()
    ]
    if not pending:
        print(f"all {len(ids)} videos already harvested")
        return 0
    session = fresh_session()
    try:
        key, client_version = acquire_key_and_version(session, pending[0])
    except (requests.RequestException, RuntimeError) as exc:
        print(f"cannot acquire innertube key: {exc}", file=sys.stderr)
        return 1
    stats = Stats()
    job = Job(
        fetcher=fetch_transcript if mode == "transcripts" else fetch_meta,
        session=session,
        key=key,
        context=context_for(mode, client_version),
        outdir=outdir,
        ctl=RateController(),
        stats=stats,
        total=len(pending),
        start=time.time(),
    )
    print(
        f"harvesting {job.total} videos ({len(ids) - job.total} already done)",
        flush=True,
    )
    worker = make_worker(job)

    rounds = 0
    queue: list[str] = list(pending)
    while queue and rounds < MAX_ROUNDS:
        batch = queue
        queue = []
        rounds += 1
        with ThreadPoolExecutor(max_workers=workers) as pool:
            for requeue in pool.map(worker, batch):
                if requeue:
                    queue.append(requeue)
        if queue:
            cooldown = min(120, 20 * rounds)
            print(
                f"round {rounds}: {len(queue)} rate-limited, cooling {cooldown}s",
                flush=True,
            )
            time.sleep(cooldown)

    elapsed = time.time() - job.start
    print(
        (
            f"DONE in {elapsed:.0f}s: ok={stats.ok} permanent={stats.permanent} "
            f"unfetched={len(queue)} errors={stats.error}"
        ),
        flush=True,
    )
    return 0 if not queue else 2


def main() -> int:
    """Parse arguments and run the harvest."""
    parser = argparse.ArgumentParser(description=__doc__)
    _ = parser.add_argument("mode", choices=["transcripts", "meta"])
    _ = parser.add_argument(
        "ids", type=Path, help="file with one video id or URL per line"
    )
    _ = parser.add_argument("outdir", type=Path)
    _ = parser.add_argument("--workers", type=int, default=2)
    args = parser.parse_args()
    mode: str = str(args.mode)  # pyright: ignore[reportAny]
    ids: Path = Path(str(args.ids))  # pyright: ignore[reportAny]
    outdir: Path = Path(str(args.outdir))  # pyright: ignore[reportAny]
    workers: int = int(args.workers)  # pyright: ignore[reportAny]
    return run(mode, ids, outdir, workers)


if __name__ == "__main__":
    sys.exit(main())
