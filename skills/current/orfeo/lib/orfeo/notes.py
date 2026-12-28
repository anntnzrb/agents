"""Describe a song folder: a README for people and JSON for agents."""

import json
import math
from dataclasses import asdict, dataclass
from typing import TYPE_CHECKING, cast

import numpy as np

from .audio import peak, read_audio
from .errors import UsageError
from .media import SAMPLE_RATE, ffmpeg, probe, read_tags
from .naming import song_title

if TYPE_CHECKING:
    from pathlib import Path

    from numpy.typing import NDArray

    from .audio import Audio

LAYERS_DIR = "layers"
VERSIONS_DIR = "versions"
METADATA_FILE = "metadata.json"
_README = "README.md"
# Each mark shows that a file came from here and may be replaced.
_MARK = "<!-- Generated file. Changes are lost on the next update. -->"
_METADATA_MARK = '"sound_above_dbfs"'
_AUDIO = {
    ".aac",
    ".aif",
    ".aiff",
    ".flac",
    ".m4a",
    ".mp3",
    ".oga",
    ".ogg",
    ".opus",
    ".wav",
}
_MEDIA = _AUDIO | {".mkv", ".mov", ".mp4", ".webm"}
_STANDARD_LAYERS = ("Vocals", "Drums", "Bass", "Guitar", "Piano", "Other")
_WINDOW_S = 0.5
# Quieter windows than this count as silence.
_SOUND_DBFS = -55.0
# Shorter pauses do not split a range.
_PAUSE_S = 2.0
_THROUGHOUT = 0.9
_RANGES_SHOWN = 5
_QUIET_DB = -12.0
_FAINT_DB = -25.0


@dataclass(frozen=True, slots=True, kw_only=True)
class FileNote:
    """What one audio file contains and when."""

    path: str
    kind: str
    name: str
    codec: str
    size_bytes: int
    duration_s: float
    rms_dbfs: float
    peak_dbfs: float
    loudest_s: float
    loudest_dbfs: float
    sound_s: list[tuple[float, float]]
    comment: str


def _decibels(power: float) -> float:
    return round(10 * math.log10(max(power, 1e-12)), 1)


def _windows(audio: Audio) -> NDArray[np.float64]:
    """Return the level of every window in dBFS."""
    size = int(_WINDOW_S * SAMPLE_RATE)
    power = np.mean(np.square(audio, dtype=np.float64), axis=1)
    starts = np.arange(0, len(power), size)
    lengths = np.minimum(size, len(power) - starts)
    means = np.add.reduceat(power, starts) / lengths
    return np.asarray(10 * np.log10(np.maximum(means, 1e-12)), dtype=np.float64)


def sound_ranges(levels: NDArray[np.float64]) -> list[tuple[float, float]]:
    """Return the times with sound, joined across short pauses."""
    ranges: list[tuple[float, float]] = []
    for index in np.flatnonzero(levels > _SOUND_DBFS).tolist():
        start = index * _WINDOW_S
        if ranges and start - ranges[-1][1] <= _PAUSE_S:
            start = ranges.pop()[0]
        ranges.append((start, (index + 1) * _WINDOW_S))
    return ranges


def _describe(path: Path, root: Path, kind: str, scratch: Path) -> FileNote:
    facts = probe(path)
    tags = read_tags(path, scratch)
    decoded = scratch / "decoded.wav"
    ffmpeg(
        *("-i", str(path), "-map", "0:a:0", "-ar", str(SAMPLE_RATE), "-ac", "2"),
        *("-c:a", "pcm_f32le", str(decoded)),
    )
    audio = read_audio(decoded)
    levels = _windows(audio)
    loudest = int(np.argmax(levels)) if len(levels) else 0
    title = song_title(tags, path)
    # M4A files keep the version only in the title.
    ending = title[max(title.rfind("("), title.rfind("[")) + 1 : -1]
    version = tags.first("version") or (ending if title.endswith((")", "]")) else "")
    return FileNote(
        path=path.relative_to(root).as_posix(),
        kind=kind,
        name="Original" if kind == "original" else version or path.stem,
        codec=facts.codec,
        size_bytes=path.stat().st_size,
        duration_s=round(len(audio) / SAMPLE_RATE, 2),
        rms_dbfs=_decibels(cast("float", np.mean(np.square(audio, dtype=np.float64)))),
        peak_dbfs=_decibels(peak(audio) ** 2),
        loudest_s=loudest * _WINDOW_S,
        loudest_dbfs=round(cast("float", levels[loudest]), 1)
        if len(levels)
        else -120.0,
        sound_s=[
            (start, round(min(end, len(audio) / SAMPLE_RATE), 2))
            for start, end in sound_ranges(levels)
        ],
        comment=tags.first("comment", "description"),
    )


def clock(seconds: float) -> str:
    """Format a player position, such as `1:05`."""
    minutes, rest = divmod(int(seconds), 60)
    return f"{minutes}:{rest:02d}"


def _span(start: float, end: float) -> str:
    """Format a range, or one position when both ends look the same."""
    first, last = clock(start), clock(end)
    return first if first == last else f"{first}-{last}"


def _where(note: FileNote) -> str:
    """Say where to click in the player."""
    if not note.sound_s:
        return "Nothing you can hear"
    covered = sum(end - start for start, end in note.sound_s)
    if covered >= _THROUGHOUT * note.duration_s:
        return "The whole song"
    longest = sorted(note.sound_s, key=lambda item: item[0] - item[1])
    shown = sorted(longest[:_RANGES_SHOWN])
    text = ", ".join(_span(start, end) for start, end in shown)
    hidden = len(note.sound_s) - len(shown)
    return f"{text}, and {hidden} shorter" if hidden else text


def _volume(note: FileNote, reference: float) -> str:
    below = note.loudest_dbfs - reference
    if below < _FAINT_DB:
        return "Faint"
    return "Quiet" if below < _QUIET_DB else "Clear"


def _table(notes: list[FileNote], reference: float) -> list[str]:
    lines = ["| Play | Volume | Where the sound is | Loudest at |"]
    lines.append("| --- | --- | --- | --- |")
    for note in notes:
        cells = [
            f"[{note.name}](<{note.path}>)",
            _volume(note, reference),
            _where(note),
            clock(note.loudest_s) if note.sound_s else "",
        ]
        lines.append(f"| {' | '.join(cells)} |")
    return lines


def _readme(title: str, artist: str, notes: list[FileNote]) -> str:
    originals = [note for note in notes if note.kind == "original"]
    versions = [note for note in notes if note.kind == "version"]
    layers = [note for note in notes if note.kind == "layer"]
    reference = max(note.loudest_dbfs for note in originals or notes)
    lines = [_MARK, "", f"# {title}", ""]
    facts = [artist, clock(max(note.duration_s for note in notes))]
    lines += [", ".join(fact for fact in facts if fact), ""]
    if originals:
        lines += [f"Original: [{originals[0].path}](<{originals[0].path}>)", ""]
    if versions:
        lines += ["## Versions", "", *_table(versions, reference), ""]
    if layers:
        lines += ["## Layers", "", *_table(layers, reference), ""]
        names = {note.name for note in layers}
        if missing := [name for name in _STANDARD_LAYERS if name not in names]:
            lines += [f"No file for {', '.join(missing)}: nothing was found.", ""]
        if any(_volume(note, reference) == "Faint" for note in layers):
            text = "A faint layer can hold scraps of another instrument."
            lines += [f"{text} Keep it if you want to mix.", ""]
    return "\n".join(lines)


def _write(path: Path, text: str, mark: str) -> list[Path]:
    """Write a generated file, unless someone else wrote the present one."""
    if path.exists() and mark not in path.read_text(encoding="utf-8"):
        return []
    _ = path.write_text(text, encoding="utf-8")
    return [path]


def write_notes(root: Path, scratch: Path) -> list[Path]:
    """Measure every file of a song folder and write both notes."""
    if not root.is_dir():
        raise UsageError(f"not a folder: {root}")
    places = [("original", root), ("version", root / VERSIONS_DIR)]
    places.append(("layer", root / LAYERS_DIR))
    found = [
        (kind, path)
        for kind, folder in places
        if folder.is_dir()
        for path in sorted(folder.iterdir())
        if path.is_file() and path.suffix.lower() in _MEDIA
    ]
    if all(kind == "original" for kind, _ in found):
        raise UsageError(f"no {VERSIONS_DIR} or {LAYERS_DIR} in {root}")
    notes: list[FileNote] = []
    for index, (kind, path) in enumerate(found):
        work = scratch / f"note-{index}"
        work.mkdir()
        notes.append(_describe(path, root, kind, work))
        # Decoded audio is large, so it does not wait for the end of the run.
        (work / "decoded.wav").unlink()

    kind, path = found[0]
    tags = read_tags(path, scratch / "note-0")
    title = song_title(tags, path)
    if kind != "original":
        name = notes[0].name
        title = title.removesuffix(f" ({name})").removesuffix(f" [{name}]")
    artist = tags.first("albumartist", "album_artist", "artist")
    data = {
        "format": 1,
        "title": title,
        "artist": artist,
        "sound_above_dbfs": _SOUND_DBFS,
        "window_s": _WINDOW_S,
        "files": [asdict(note) for note in notes],
    }
    metadata = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    return [
        *_write(root / _README, _readme(title, artist, notes), _MARK),
        *_write(root / METADATA_FILE, metadata, _METADATA_MARK),
    ]
