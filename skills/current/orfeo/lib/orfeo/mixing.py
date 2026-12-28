"""Combine the layers of a song into a new version."""

import math
from dataclasses import dataclass
from typing import TYPE_CHECKING

import numpy as np

from .audio import peak, read_audio, write_song
from .errors import UsageError
from .media import SAMPLE_RATE, publish, read_tags
from .naming import slug, song_name, time_label, version_title
from .notes import LAYERS_DIR, VERSIONS_DIR

if TYPE_CHECKING:
    from pathlib import Path

    from numpy.typing import NDArray

    from .audio import Audio
    from .media import Tags

# AAC can overshoot, so a finished song stays 1 dB below full scale.
SONG_PEAK = 0.89
_FADE_S = 0.02


@dataclass(frozen=True, slots=True, kw_only=True)
class Change:
    """What happens to the layers, and between which times."""

    without: tuple[str, ...] = ()
    only: tuple[str, ...] = ()
    gains: tuple[tuple[str, float], ...] = ()
    start: float = 0.0
    end: float | None = None


def parse_gain(text: str) -> tuple[str, float]:
    """Parse `vocals=-6` as a layer and its change in decibels."""
    name, _, value = text.partition("=")
    try:
        gain = float(value)
    except ValueError:
        gain = math.nan
    if not name or not math.isfinite(gain):
        raise UsageError(f"invalid gain {text!r}; use a form such as vocals=-6")
    return name.strip().lower(), gain


def _layers(folder: Path) -> dict[str, tuple[Path, Tags]]:
    """Find the layers in a folder by their version tag."""
    if not folder.is_dir():
        raise UsageError(f"not a folder: {folder}")
    found: dict[str, tuple[Path, Tags]] = {}
    for path in sorted(folder.glob("*.flac")):
        # A FLAC file needs no scratch copy to read its tags.
        tags = read_tags(path, folder)
        name = tags.first("version").lower()
        if not name:
            continue
        if name in found:
            raise UsageError(f"two {name} layers in {folder}; keep one song per folder")
        found[name] = (path, tags)
    if not found:
        raise UsageError(f"no layers in {folder}; run split --recipe layers first")
    return found


def _factors(names: list[str], change: Change) -> dict[str, float]:
    """Return the volume factor of every layer."""
    gains = dict(change.gains)
    asked = [*change.without, *change.only, *gains]
    if not asked:
        raise UsageError("nothing to change; use --without, --only, or --gain")
    if unknown := sorted(set(asked) - set(names)):
        raise UsageError(f"no layer {', '.join(unknown)}; found {', '.join(names)}")
    kept = [
        name
        for name in names
        if name not in change.without and (not change.only or name in change.only)
    ]
    if not kept:
        raise UsageError("no layer is left")
    return {
        name: 10 ** (gains.get(name, 0.0) / 20) if name in kept else 0.0
        for name in names
    }


def _label(change: Change, stop: float) -> str:
    parts = [f"No {name.title()}" for name in change.without]
    if change.only:
        parts.append(f"Only {' + '.join(name.title() for name in change.only)}")
    parts += [f"{name.title()} {gain:+g} dB" for name, gain in change.gains]
    label = ", ".join(parts)
    if change.start > 0 or change.end is not None:
        label += f", {time_label(change.start)}-{time_label(stop)}"
    return label


def _inside(length: int, start: float, stop: float) -> NDArray[np.float32]:
    """Return 1 inside the range and 0 outside, with short fades at its edges."""
    seconds = np.arange(length, dtype=np.float64) / SAMPLE_RATE
    rise = np.ones(length) if start <= 0 else (seconds - start) / _FADE_S + 0.5
    whole = stop >= length / SAMPLE_RATE
    fall = np.ones(length) if whole else (stop - seconds) / _FADE_S + 0.5
    return np.clip(np.minimum(rise, fall), 0, 1).astype(np.float32)[:, None]


def mix(folder: Path, scratch: Path, change: Change, *, out: Path | None) -> Path:
    """Write a version of the song with some layers removed or changed."""
    root = folder.resolve()
    root = root.parent if root.name == LAYERS_DIR else root
    layers = _layers(root / LAYERS_DIR)
    factors = _factors(list(layers), change)
    audio = {name: read_audio(path) for name, (path, _) in layers.items()}
    if len({item.shape for item in audio.values()}) != 1:
        raise UsageError(f"the layers in {folder} have different lengths")
    length = len(next(iter(audio.values())))
    duration = length / SAMPLE_RATE
    stop = duration if change.end is None else change.end
    if not 0 <= change.start < stop <= duration + 0.05:
        raise UsageError(f"range {change.start:g}-{stop:g}s is outside 0-{duration:g}s")

    first, tags = next(iter(layers.values()))
    version = _label(change, stop)
    layer = tags.first("version")
    title = tags.first("title").removesuffix(f" ({layer})").removesuffix(f" [{layer}]")
    name = f"{song_name(tags, first, title)}-{slug(version)}"
    title = version_title(title, version)
    target = (out or root) / VERSIONS_DIR / f"{name}.m4a"
    if target.exists():
        raise UsageError(f"already exists: {target}")

    inside = _inside(length, change.start, stop)
    total: Audio = np.zeros_like(audio[layer.lower()])
    for name, samples in audio.items():
        total += samples * (1 + inside * np.float32(factors[name] - 1))
    total *= np.float32(min(1.0, SONG_PEAK / max(peak(total), 1e-9)))
    work = scratch / "mix.m4a"
    write_song(work, total, tags, {"TITLE": title, "VERSION": version})
    return publish(work, target)
