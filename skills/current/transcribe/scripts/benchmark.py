# /// script
# requires-python = ">=3.14"
# dependencies = ["num2words==0.5.14", "pyarrow==27.0.0", "transcribe-cpp==0.6.0"]
# ///
"""Compare speech engines on 55 public clips. For maintainers.

`prepare` downloads 1.2 GB once and cuts the clips, encoded like voice notes.
`run` writes one engine's drafts and resumes where it stopped.
`score` prints the word error rate of every engine and scenario.
"""

import argparse
import json
import random
import re
import subprocess
import sys
from collections import defaultdict
from importlib import import_module
from pathlib import Path
from typing import TYPE_CHECKING, cast

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from lib.transcribe import groq, web
from lib.transcribe.audio import samples, upload_copy
from lib.transcribe.errors import TranscribeError, UsageError
from lib.transcribe.local import Engine, download, ensure, load_config
from lib.transcribe.scoring import Score, align, normalize

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

    from lib.transcribe.draft import Line

    type Row = dict[str, object]

_HUB = "https://huggingface.co/datasets"
_BANGOR = "BrunoHays/Bangor-Miami-Spanish-English-Corpus"
_EARNINGS = "ArtificialAnalysis/Earnings22-Cleaned-AA"
_EARNINGS_REVISION = "5999936ee3d8d3cde160e3c65a8cc6ff5b7c5276"
# Local name: dataset, revision, file, and checksum.
SOURCES = {
    "bangor.parquet": (
        _BANGOR,
        "84aea8c6b97addf31a62906eef292bbebfc0a73c",
        "mixed/train-00000-of-00001.parquet",
        "fb4d3d8ab2ed2d47b1e7426f5cb8d7cd0a227c1d69e234524e9abc45a4532b1e",
    ),
    "tele.parquet": (
        "ciempiess/tele_con_ciencia",
        "d870d927f530f6fc855b8787f2676b42b57e5dc4",
        "tele_con_ciencia/train-00002-of-00005.parquet",
        "22b6e39268bc9eb551b5a265e831cf40bb000b6350f3bff56ec41e440542f8d5",
    ),
    "edacc.parquet": (
        "edinburghcstr/edacc",
        "d9ae7bd344f0562b766ec93ee5ce8f2f9568ce66",
        "data/test-00002-of-00010-2b021baedb4deb8a.parquet",
        "c165a89a35511863acf301fbca747a92b44a2694a344ebf3edc0586de337ba26",
    ),
    "media.parquet": (
        "ymoslem/MediaSpeech",
        "4008a968760f2187b0c5b2b2db965f1283433059",
        "es/train-00000-of-00002.parquet",
        "0b0f9314ed19220656eee80305d3d79b29680312a1e740c785c1fe1ce8ed64f1",
    ),
    "earnings.mp3": (
        _EARNINGS,
        _EARNINGS_REVISION,
        "audio/4468919_trimmed_v2.mp3",
        "6ef341d8de3e48a59b3dd7090fefabcd275257d34be13fe092c7d1ce9c88077c",
    ),
    "earnings.jsonl": (
        _EARNINGS,
        _EARNINGS_REVISION,
        "earnings22_cleaned_aa_v1.jsonl",
        "9679063e2c2a20d1218c1e11ea2b30ac2cd04b80ac5e655491c115b813eaad34",
    ),
}
# YouTube talks whose captions a person wrote: ID, seconds, and clips.
TALKS = (
    ("kieXqiOwIr0", 600, 5),
    ("znq3ql6wqnE", 608, 5),
    ("jji0ycFJQW0", 371, 3),
    ("8-Mv5ih5hTE", 742, 6),
)
SCENARIOS = {
    "spg": "Spontaneous Spanish and English",
    "tec": "Technical talks",
    "sci": "Science on television",
    "med": "Spanish media",
    "acc": "English, Mexican accent",
    "biz": "English business call, Argentine accent",
}
ENGLISH = ("acc", "biz")
CLIP = 75


class Arguments(argparse.Namespace):
    """Typed command-line arguments."""

    command: str = ""
    folder: Path = Path()
    engine: str = ""
    model: Path | None = None
    cpu: bool = False


def ffmpeg(*args: str) -> None:
    """Run ffmpeg and stop on an error."""
    _ = subprocess.run(["ffmpeg", "-v", "error", "-y", *args], check=True)


def language(clip: str) -> str:
    """Return the main language of a clip."""
    return "en" if clip.startswith(ENGLISH) else "es"


class Clips:
    """Writes clips and collects their references."""

    def __init__(self, folder: Path) -> None:
        """Create the working folders."""
        self.audio: Path = folder / "clips"
        self.raw: Path = folder / "raw"
        self.references: dict[str, dict[str, str | bool]] = {}
        self.audio.mkdir(parents=True, exist_ok=True)
        self.raw.mkdir(parents=True, exist_ok=True)

    def _encode(self, name: str, *source: str) -> None:
        opus = ("-c:a", "libopus", "-b:a", "16k", "-application", "voip")
        target = str(self.audio / f"{name}.opus")
        ffmpeg(*source, "-ar", "16000", "-ac", "1", *opus, target)

    def cut(self, name: str, source: Path, start: int, transcript: str) -> None:
        """Take a clip from a recording that has one transcript for all of it."""
        self._encode(name, "-ss", str(start), "-t", str(CLIP), "-i", str(source))
        self.references[name] = {"text": transcript, "excerpt": True}

    def join(self, name: str, rows: Iterable[Row], key: str) -> None:
        """Join short utterances into one clip."""
        parts: list[Path] = []
        texts: list[str] = []
        for index, row in enumerate(rows):
            part = self.raw / f"{name}.{index}.wav"
            data = self.raw / f"{name}.{index}"
            _ = data.write_bytes(sound(row))
            pad = ("-ar", "16000", "-ac", "1", "-af", "apad=pad_dur=0.4")
            ffmpeg("-i", str(data), *pad, str(part))
            parts.append(part)
            texts.append(str(row[key]))
        names = self.raw / f"{name}.txt"
        listing = "".join(f"file '{part.name}'\n" for part in parts)
        _ = names.write_text(listing, encoding="utf-8")
        whole = self.raw / f"{name}.wav"
        ffmpeg("-f", "concat", "-i", str(names), "-c", "copy", str(whole))
        self._encode(name, "-i", str(whole))
        self.references[name] = {"text": " ".join(texts), "excerpt": False}


def sound(row: Row) -> bytes:
    """Return the audio file inside a dataset row."""
    return cast("dict[str, bytes]", row["audio"])["bytes"]


def table(path: Path) -> list[Row]:
    """Read a Parquet file."""
    module = import_module("pyarrow.parquet")
    read = cast("Callable[[Path], object]", vars(module)["read_table"])
    to_rows = cast("Callable[[], list[Row]]", getattr(read(path), "to_pylist"))  # noqa: B009
    return to_rows()


def clean(transcript: str) -> str:
    """Remove the annotation marks of the Bangor corpus."""
    marks = r"\[[^\]]*\]|&=?\S+|\+\S*|\(\.+\)|\bxxx\b|\bwww\b"
    text = re.sub(marks, " ", transcript).replace("o_k", "ok").replace("_", " ")
    return re.sub(r"\s+", " ", re.sub(r'[()<>"]', "", text))


def by_speaker(rows: list[Row], count: int, target: float = 70) -> list[list[Row]]:
    """Group about 70 seconds of each of the first speakers."""
    groups: defaultdict[str, list[Row]] = defaultdict(list)
    for row in rows:
        groups[str(row["speaker_id"])].append(row)
    speakers = sorted(groups)
    random.shuffle(speakers)
    chosen: list[list[Row]] = []
    for speaker in speakers:
        group: list[Row] = []
        length = 0.0
        for row in groups[speaker]:
            if length >= target:
                break
            group.append(row)
            length += cast("float", row["duration"])
        if length >= target * 0.8 and len(chosen) < count:
            chosen.append(group)
    return chosen


def accented(rows: list[Row]) -> list[list[Row]]:
    """Group the utterances of the Mexican speaker, about 170 words each."""
    groups: list[list[Row]] = []
    group: list[Row] = []
    size = 0
    for row in rows:
        text = str(row["text"])
        words = len(text.split())
        spoken = "IGNORE" not in text and "<" not in text and words > 4  # noqa: PLR2004
        if "Spanish" not in str(row["l1"]) or not spoken:
            continue
        group.append(row)
        size += words
        if size >= 170:  # noqa: PLR2004
            groups.append(group)
            group, size = [], 0
    return groups


def captions(folder: Path, video: str) -> tuple[Path, str]:
    """Download a talk with its uploaded captions."""

    def saved() -> tuple[list[Path], list[Path]]:
        found = sorted(folder.glob(f"{video}.*"))
        texts = [path for path in found if path.suffix == ".json3"]
        done = (".json3", ".part", ".ytdl")
        return texts, [path for path in found if path.suffix not in done]

    if not all(saved()):
        options = ("--write-subs", "--sub-langs", "es.*,-live_chat")
        _ = subprocess.run(
            [
                *("uvx", "yt-dlp@latest", "-q", "-f", "ba", *options),
                *("--sub-format", "json3", "-o", f"{folder}/%(id)s.%(ext)s"),
                *("--", video),
            ],
            check=True,
        )
    subtitles, audio = saved()
    if not subtitles or not audio:
        raise TranscribeError(f"{video} came without its audio or captions")
    data = cast("dict[str, list[Row]]", json.loads(subtitles[0].read_bytes()))
    spoken = [
        "".join(part["utf8"] for part in cast("list[dict[str, str]]", event["segs"]))
        for event in data["events"]
        if event.get("segs")
    ]
    text = " ".join(spoken).replace("\n", " ")
    return audio[0], re.sub(r"\([^)]*\)|\[[^\]]*\]", " ", text)


def cut_recordings(clips: Clips, source: Path) -> None:
    """Cut clips from conversations, a business call, and talks."""
    number = 0
    for row in table(source / "bangor.parquet"):
        if row["file_name"] == "maria20":  # The transcript leaves out a speaker.
            continue
        whole = clips.raw / str(row["file_name"])
        _ = whole.write_bytes(sound(row))
        for place in (0.2, 0.5, 0.8):
            number += 1
            start = round(cast("float", row["duration_s"]) * place)
            clips.cut(f"spg{number}", whole, start, clean(str(row["transcript"])))
    lines = (source / "earnings.jsonl").read_text("utf-8").splitlines()
    call = next(line for line in lines if "Loma Negra Third" in line)
    transcript = cast("dict[str, str]", json.loads(call))["transcript"]
    for number, start in enumerate((120, 360, 600, 840), 1):
        clips.cut(f"biz{number}", source / "earnings.mp3", start, transcript)
    number = 0
    for video, length, count in TALKS:
        audio, text = captions(source, video)
        for index in range(count):
            number += 1
            clips.cut(f"tec{number}", audio, 25 + index * (length - 110) // count, text)


def join_utterances(clips: Clips, source: Path) -> None:
    """Join short utterances. The snapshot's clips depend on the random order."""
    random.seed(11)
    groups = by_speaker(table(source / "tele.parquet"), 10)
    for number, group in enumerate(groups, 1):
        clips.join(f"sci{number}", group, "normalized_text")
    media = table(source / "media.parquet")
    random.shuffle(media)
    for number in range(8):
        rows = media[number * 5 : number * 5 + 5]
        clips.join(f"med{number + 1}", rows, "sentence")
    for number, group in enumerate(accented(table(source / "edacc.parquet")), 1):
        clips.join(f"acc{number}", group, "text")


def prepare(folder: Path) -> None:
    """Download the sources and write the clips and references."""
    source = folder / "sources"
    source.mkdir(parents=True, exist_ok=True)
    for name, (dataset, revision, file, sha256) in SOURCES.items():
        if not (source / name).exists():
            url = f"{_HUB}/{dataset}/resolve/{revision}/{file}"
            download(url, source / name, sha256)
    clips = Clips(folder)
    cut_recordings(clips, source)
    join_utterances(clips, source)
    data = json.dumps(clips.references, ensure_ascii=False, indent=1)
    _ = (folder / "references.json").write_text(data, encoding="utf-8")


def references(folder: Path) -> dict[str, dict[str, str | bool]]:
    """Read the clips that `prepare` made."""
    return cast(
        "dict[str, dict[str, str | bool]]",
        json.loads((folder / "references.json").read_bytes()),
    )


def run(folder: Path, args: Arguments) -> None:
    """Write one engine's drafts, without telling it the language or the terms."""
    config = load_config()
    name = args.model.stem if args.model else args.engine
    target = folder / "drafts" / name
    target.mkdir(parents=True, exist_ok=True)
    engine: Engine | None = None
    if args.model:
        engine = Engine(args.model, cpu=args.cpu)
    elif args.engine != "groq":
        pinned = {model.name: model for model in (config.main, config.backup)}
        if args.engine not in pinned:
            raise UsageError(f"--engine must be groq, {', '.join(pinned)}")
        engine = Engine(ensure(pinned[args.engine]), cpu=args.cpu)

    def draft(clip: Path) -> list[Line]:
        if engine:
            return engine.transcribe(samples(clip), None)
        return groq.transcribe(
            upload_copy(samples(clip)),
            model=config.groq.model,
            language=None,
            context="",
        )

    for entry in sorted(references(folder)):
        clip = folder / "clips" / f"{entry}.opus"
        output = target / f"{clip.stem}.txt"
        if not output.exists():
            text = " ".join(line.text for line in draft(clip))
            _ = output.write_text(text, encoding="utf-8")
            print(f"{name} {clip.stem}", file=sys.stderr, flush=True)


def score(folder: Path) -> None:
    """Print a Markdown table with one row per engine."""
    speller = cast("Callable[..., str]", vars(import_module("num2words"))["num2words"])

    def spell(number: str, code: str) -> str:
        return speller(number, lang=code)

    data = references(folder)
    print("| Engine |", " | ".join(SCENARIOS), "|")
    print("| --- |", " | ".join("---" for _ in SCENARIOS), "|")
    for engine in sorted((folder / "drafts").iterdir()):
        cells: list[str] = []
        for scenario in SCENARIOS:
            total = Score()
            done = 0
            clips = [name for name in data if name.startswith(scenario)]
            for name in clips:
                draft = engine / f"{name}.txt"
                if draft.exists() and draft.read_text("utf-8").strip():
                    done += 1
                    code = language(name)
                    total += align(
                        normalize(str(data[name]["text"]), code, spell),
                        normalize(draft.read_text("utf-8"), code, spell),
                        excerpt=data[name]["excerpt"] is True,
                    )
            partial = "" if done == len(clips) else f" ({done} of {len(clips)})"
            missing = f"{total.rate:.1f}%, {total.missing} missing{partial}"
            cells.append(missing if done else "")
        print(f"| {engine.name} |", " | ".join(cells), "|")
    print()
    for scenario, meaning in SCENARIOS.items():
        print(f"- {scenario}: {meaning}")


def main() -> int:
    """Parse arguments and run one step."""
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("prepare", "run", "score"):
        item = commands.add_parser(name)
        _ = item.add_argument("folder", type=Path)
        if name == "run":
            choice = item.add_mutually_exclusive_group(required=True)
            _ = choice.add_argument("--engine", help="groq, or a name in models.toml")
            _ = choice.add_argument("--model", type=Path, help="A GGUF file to test")
            _ = item.add_argument("--cpu", action="store_true")
    args = parser.parse_args(namespace=Arguments())
    web.use_system_certificates()
    folder = args.folder.resolve()
    try:
        match args.command:
            case "prepare":
                prepare(folder)
            case "run":
                run(folder, args)
            case _:
                score(folder)
    except TranscribeError as err:
        print(f"benchmark: {err}", file=sys.stderr)
        return err.exit_code
    except (OSError, subprocess.CalledProcessError) as err:
        print(f"benchmark: {err}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
