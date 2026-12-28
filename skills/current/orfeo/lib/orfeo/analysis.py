"""Measure tempo, key, loudness, structure, and encoding traces of a recording."""

from dataclasses import dataclass
from itertools import pairwise
from typing import TYPE_CHECKING, cast

import librosa
import numpy as np

from .errors import UsageError
from .media import Probe, ffmpeg, probe, require_file

if TYPE_CHECKING:
    from pathlib import Path

    from numpy.typing import NDArray

    type Floats = NDArray[np.float64]

_NOTES = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")
# Krumhansl-Kessler key profiles.
_MAJOR = (6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88)
_MINOR = (6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17)
_ANALYSIS_RATE = 22_050
_SILENCE_DB = -80.0
_MIN_SECONDS = 3.0
_FLAT = 1e-9
_SECTION_SECONDS = 25.0
_MAX_SECTIONS = 12
_MIN_BEATS = 16
# A lossy encoder's low-pass shows as a steep drop above this frequency.
_CUTOFF_FLOOR_HZ = 14_000
_CUTOFF_BAND_HZ = 500


@dataclass(frozen=True, slots=True, kw_only=True)
class Key:
    """The best matching key and how clearly it beats the next one."""

    name: str
    correlation: float
    runner_up: str
    margin: float


@dataclass(frozen=True, slots=True, kw_only=True)
class Encoding:
    """The steepest high-frequency drop, a hint of an earlier lossy encode."""

    steepest_drop_db: float
    at_hz: int


@dataclass(frozen=True, slots=True, kw_only=True)
class Analysis:
    """All measurements of one file or range."""

    path: str
    start_s: float
    duration_s: float
    source: Probe
    peak_dbfs: float
    rms_dbfs: float
    dynamic_range_db: float
    tempo_bpm: float | None
    beats: int
    key: Key | None
    sections_s: list[float]
    encoding: Encoding | None


def _decibels(value: float) -> float:
    return round(20 * float(cast("float", np.log10(max(value, 1e-10)))), 1)


def _load(path: Path, target: Path, start: float, length: float | None) -> Floats:
    span = [] if length is None else ["-t", f"{length:.6f}"]
    ffmpeg(
        *("-ss", f"{start:.6f}", "-i", str(path), *span, "-map", "0:a:0"),
        *("-c:a", "pcm_f32le", "-f", "f32le", str(target)),
    )
    return np.fromfile(target, dtype="<f4").astype(np.float64)


def estimate_key(chroma: Floats) -> Key | None:
    """Match a mean chroma vector against all 24 keys; None when it is flat."""
    centered = chroma - chroma.mean()
    norm = float(np.linalg.norm(centered))
    if norm < _FLAT:
        return None
    scores: list[tuple[float, str]] = []
    for mode, profile in (("major", _MAJOR), ("minor", _MINOR)):
        shape = np.asarray(profile) - np.mean(profile)
        shape /= np.linalg.norm(shape)
        scores += [
            (
                float(cast("float", np.dot(centered / norm, np.roll(shape, shift)))),
                f"{note} {mode}",
            )
            for shift, note in enumerate(_NOTES)
        ]
    (best, name), (second, runner_up), *_ = sorted(scores, reverse=True)
    return Key(
        name=name,
        correlation=round(best, 3),
        runner_up=runner_up,
        margin=round(best - second, 3),
    )


def encoding_trace(audio: Floats, rate: int) -> Encoding | None:
    """Find the steepest drop between neighboring bands above 14 kHz."""
    if rate / 2 < _CUTOFF_FLOOR_HZ + 4 * _CUTOFF_BAND_HZ:
        return None
    spectrum = np.abs(librosa.stft(audio, n_fft=4096, hop_length=4096))
    loud = np.percentile(spectrum, 95, axis=1)
    width = round(_CUTOFF_BAND_HZ * 4096 / rate)
    first = round((_CUTOFF_FLOOR_HZ - _CUTOFF_BAND_HZ) * 4096 / rate)
    # The top band is the converter's own filter, so it says nothing.
    last = round((min(rate / 2, 22_050) - _CUTOFF_BAND_HZ) * 4096 / rate)
    bands = [
        20 * float(cast("float", np.log10(loud[index : index + width].mean() + 1e-7)))
        for index in range(first, last - width + 1, width)
    ]
    drops = [a - b for a, b in pairwise(bands)]
    steepest = int(np.argmax(drops))
    edge = (first + (steepest + 1) * width) * rate / 4096
    return Encoding(
        steepest_drop_db=round(drops[steepest], 1), at_hz=int(round(edge, -2))
    )


def _tempo(audio: Floats) -> tuple[float | None, NDArray[np.int64]]:
    tempo, beats = librosa.beat.beat_track(y=audio, sr=_ANALYSIS_RATE)
    frames = np.asarray(beats, dtype=np.int64)
    bpm = float(cast("float", np.atleast_1d(np.asarray(tempo, dtype=np.float64))[0]))
    return (round(bpm, 1) if bpm > 0 and frames.size > 1 else None), frames


def _sections(audio: Floats, beats: NDArray[np.int64], seconds: float) -> list[float]:
    """Return the start times of the most distinct passages, without labels."""
    count = min(_MAX_SECTIONS, round(seconds / _SECTION_SECONDS))
    if count < 2 or beats.size < max(_MIN_BEATS, count):  # noqa: PLR2004
        return [0.0]
    chroma = librosa.feature.chroma_cqt(y=audio, sr=_ANALYSIS_RATE)
    timbre = librosa.feature.mfcc(y=audio, sr=_ANALYSIS_RATE, n_mfcc=13)  # pyright: ignore[reportUnknownMemberType]
    frames = min(len(chroma.T), len(timbre.T))
    features = np.vstack(
        [
            librosa.util.normalize(np.asarray(part[:, :frames]), axis=1)
            for part in (chroma, timbre)
        ]
    )
    synced = librosa.util.sync(
        features, cast("list[int]", beats.tolist()), aggregate=np.median
    )
    bounds = librosa.segment.agglomerative(synced, count)
    starts = np.concatenate([[0], beats])[bounds]
    times = librosa.frames_to_time(starts, sr=_ANALYSIS_RATE)
    return sorted(
        set(
            cast(
                "list[float]", np.atleast_1d(times).astype(np.float64).round(1).tolist()
            )
        )
    )


def analyze(
    path: Path, scratch: Path, *, start: float = 0.0, end: float | None = None
) -> Analysis:
    """Measure a file, or the range from start to end."""
    source = require_file(path)
    facts = probe(source)
    stop = facts.duration_s if end is None else end
    if not 0 <= start < stop:
        raise UsageError(f"empty range: {start:g}-{stop:g}s")
    length = None if end is None else stop - start
    raw = _load(source, scratch / "audio.f32", start, length)
    frames = raw.reshape(-1, facts.channels)
    seconds = len(frames) / facts.sample_rate_hz
    if seconds < _MIN_SECONDS:
        raise UsageError(f"need at least {_MIN_SECONDS:g}s of audio, got {seconds:g}s")
    mono = frames.mean(axis=1)
    rms = cast("Floats", librosa.feature.rms(y=mono)[0])
    quiet, loud = (float(cast("float", np.percentile(rms, p))) for p in (10, 95))
    level = _decibels(float(cast("float", np.sqrt(np.mean(frames**2)))))
    silent = level < _SILENCE_DB
    audio = librosa.resample(
        mono, orig_sr=facts.sample_rate_hz, target_sr=_ANALYSIS_RATE
    )
    tempo, beats = (None, np.empty(0, dtype=np.int64)) if silent else _tempo(audio)
    key = None
    if not silent:
        harmonic = librosa.effects.harmonic(audio)
        chroma = librosa.feature.chroma_cqt(y=harmonic, sr=_ANALYSIS_RATE)
        key = estimate_key(np.asarray(chroma, dtype=np.float64).mean(axis=1))
    return Analysis(
        path=str(source),
        start_s=start,
        duration_s=round(seconds, 3),
        source=facts,
        peak_dbfs=_decibels(float(cast("float", np.max(np.abs(frames))))),
        rms_dbfs=level,
        dynamic_range_db=round(_decibels(loud) - _decibels(quiet), 1),
        tempo_bpm=tempo,
        beats=int(beats.size),
        key=key,
        sections_s=[round(start + s, 1) for s in _sections(audio, beats, seconds)],
        encoding=None if silent else encoding_trace(mono, facts.sample_rate_hz),
    )
