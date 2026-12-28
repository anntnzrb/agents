"""Split a song into tagged stems."""

import json
import os
import subprocess
import time
import tomllib
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, cast

import numpy as np

from .audio import peak, read_audio, write_audio, write_layer, write_song
from .errors import MissingToolError, OrfeoError, UsageError
from .media import (
    SAMPLE_RATE,
    Json,
    ffmpeg,
    probe,
    publish,
    read_tags,
    require_file,
)
from .mixing import SONG_PEAK
from .naming import slug, song_name, song_title, version_title
from .notes import LAYERS_DIR, VERSIONS_DIR
from .progress import Progress, cache_dir

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

    from .audio import Audio
    from .media import Tags

    type Separate = Callable[[Path, Path, Recipe, Progress], dict[str, Path]]

SKILL_DIR = Path(__file__).resolve().parents[2]
# Models see peaks of 0.5, so that no stem clips inside the separator.
_MODEL_PEAK = 0.5
_LAYER_PEAK = 0.99
_SILENCE = 1e-6
# A layer that never gets within 60 dB of the loudest sample is empty.
_EMPTY_LAYER = _MODEL_PEAK / 1000


@dataclass(frozen=True, slots=True, kw_only=True)
class Model:
    """One checkpoint, its checksum, and its relative run time."""

    name: str
    sha256: str
    cost: float


@dataclass(frozen=True, slots=True, kw_only=True)
class Recipe:
    """The models that produce one kind of split."""

    name: str
    models: tuple[Model, ...]
    layers: bool = False


@dataclass(frozen=True, slots=True, kw_only=True)
class Stem:
    """One output of a split."""

    version: str
    audio: Audio


def _object(value: object) -> dict[str, Json]:
    return cast("dict[str, Json]", value) if isinstance(value, dict) else {}


def load_recipes(path: Path = SKILL_DIR / "models.toml") -> dict[str, Recipe]:
    """Read the recipes and the models they use."""
    with path.open("rb") as file:
        data = tomllib.load(file)
    models: dict[str, Model] = {}
    for name, raw in _object(data.get("models")).items():
        entry = _object(raw)
        cost = entry.get("cost")
        models[name] = Model(
            name=name,
            sha256=str(entry["sha256"]),
            cost=float(cost) if isinstance(cost, int | float) else 1.0,
        )
    recipes: dict[str, Recipe] = {}
    for name, raw in _object(data.get("recipes")).items():
        entry = _object(raw)
        listed = entry.get("models")
        names = [str(item) for item in listed] if isinstance(listed, list) else []
        if not names or any(item not in models for item in names):
            raise UsageError(f"recipe {name!r} needs models listed in {path}")
        recipes[name] = Recipe(
            name=name,
            models=tuple(models[item] for item in names),
            layers=entry.get("layers") is True,
        )
    return recipes


def model_dir() -> Path:
    """Return the model directory: `ORFEO_MODEL_DIR`, or one in the cache."""
    configured = os.environ.get("ORFEO_MODEL_DIR")
    return Path(configured).expanduser() if configured else cache_dir() / "models"


def follow(lines: Iterable[str], recipe: Recipe, progress: Progress) -> None:
    """Turn the separator's JSON events into progress over all models."""
    total = sum(model.cost for model in recipe.models)
    work_s = 0.0
    mark = 0.0
    for line in lines:
        event = _object(cast("object", json.loads(line)))
        index = int(cast("int", event["model"]))
        done = float(cast("float", event["done"]))
        before = sum(model.cost for model in recipe.models[: index - 1])
        stage = str(event["stage"])
        now = time.monotonic()
        label = f"{stage} model {index} of {len(recipe.models)}"
        fraction = before / total
        if stage == "running":
            if done > 0:
                work_s += now - mark
            fraction += recipe.models[index - 1].cost / total * done
        elif done > 0:
            label += f" ({done:.0%})"
        mark = now
        progress.update(label, fraction, work_s)


def separator_command(
    mix: Path, folder: Path, recipe: Recipe, models: Path
) -> list[str]:
    """Return the command that runs a recipe's models on a mix."""
    script = SKILL_DIR / "scripts" / "separate.py"
    command = ["uv", "run", "--script", str(script), str(mix), str(folder)]
    command += ["--model-dir", str(models), "--model"]
    command += [f"{model.name}={model.sha256}" for model in recipe.models]
    return [*command, "--layers"] if recipe.layers else command


def run_separator(
    mix: Path, folder: Path, recipe: Recipe, progress: Progress
) -> dict[str, Path]:
    """Run the models in their own environment and return the stem files."""
    progress.update("preparing the separator", 0)
    # Low priority keeps the computer usable. The script lowers its own on POSIX.
    priority = cast("int", getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0))
    try:
        process = subprocess.Popen(
            separator_command(mix, folder, recipe, model_dir()),
            stdout=subprocess.PIPE,
            encoding="utf-8",
            env={**os.environ, "PYTHONWARNINGS": "ignore"},
            creationflags=priority,
        )
    except FileNotFoundError as err:
        raise MissingToolError("uv is not on PATH") from err
    with process:
        if process.stdout is not None:
            follow(process.stdout, recipe, progress)
    if process.returncode != 0:
        raise OrfeoError(
            f"separation failed with exit code {process.returncode}; see the log above"
        )
    return {path.stem: path for path in sorted(folder.glob("*.wav"))}


def _decode(source: Path, target: Path, *, video: bool) -> Audio:
    """Decode the first audio stream as 44.1 kHz stereo float."""
    # Pad a late audio track, so that stems stay in sync with the picture.
    sync = ["-af", "aresample=async=1:first_pts=0"] if video else []
    ffmpeg(
        *("-i", str(source), "-map", "0:a:0", *sync),
        *("-ar", str(SAMPLE_RATE), "-ac", "2", "-c:a", "pcm_f32le", str(target)),
    )
    return read_audio(target)


def _stems(mix: Audio, files: dict[str, Path], recipe: Recipe) -> list[Stem]:
    audio = {name: read_audio(path) for name, path in files.items()}
    expected = {"instrumental"} if not recipe.layers else {"vocals", "drums", "bass"}
    if not expected <= audio.keys():
        raise OrfeoError(f"separator returned {sorted(audio)}, expected {expected}")
    if any(stem.shape != mix.shape for stem in audio.values()):
        raise OrfeoError("separator returned a stem of a different length")
    if recipe.layers:
        return [
            Stem(version=name.replace("_", " ").title(), audio=stem)
            for name, stem in audio.items()
        ]
    instrumental = audio["instrumental"]
    return [
        Stem(version="Instrumental", audio=instrumental),
        Stem(version="A Cappella", audio=mix - instrumental),
    ]


def _video_audio_codec(suffix: str) -> list[str]:
    if suffix == ".webm":
        return ["-c:a", "libopus", "-b:a", "256k"]
    if suffix == ".mkv":
        return ["-c:a", "flac"]
    return ["-c:a", "aac", "-b:a", "320k"]


def song_folder(source: Path, tags: Tags) -> Path:
    """Return the song's own folder, which `sort` creates around the source."""
    name = song_name(tags, source)
    return source.parent if source.parent.name == name else source.parent / name


def split(  # noqa: PLR0913 - one linear pipeline
    path: Path,
    scratch: Path,
    recipe: Recipe,
    progress: Progress,
    *,
    out: Path | None = None,
    separate: Separate = run_separator,
) -> list[Path]:
    """Write one tagged file per stem, plus an instrumental copy of a video.

    Songs become M4A files in `versions`. Layers become FLAC files in `layers`,
    and empty ones are left out. All stems share one gain, so their sum is a scaled
    copy of the source.
    """
    source = require_file(path)
    facts = probe(source)
    tags = read_tags(source, scratch)
    title = song_title(tags, source)
    folder = (out or song_folder(source, tags)) / (
        LAYERS_DIR if recipe.layers else VERSIONS_DIR
    )
    extension = ".flac" if recipe.layers else ".m4a"

    def target(version: str, suffix: str) -> Path:
        # A layer stays in its folder, so it needs no song name.
        prefix = "" if recipe.layers else f"{song_name(tags, source)}-"
        return folder / f"{prefix}{slug(version)}{suffix}"

    planned = [] if recipe.layers else ["Instrumental", "A Cappella"]
    outputs = [target(version, extension) for version in planned]
    if facts.has_video and not recipe.layers:
        outputs.append(target("Instrumental", source.suffix.lower()))
    if taken := [str(item) for item in outputs if item.exists()]:
        raise UsageError(f"already exists: {', '.join(taken)}")

    progress.update("decoding", 0)
    mix = _decode(source, scratch / "decoded.wav", video=facts.has_video)
    loudest = peak(mix)
    if loudest < _SILENCE:
        raise UsageError(f"the audio is silent: {source}")
    mix *= _MODEL_PEAK / loudest
    write_audio(scratch / "mix.wav", mix, "FLOAT")
    stem_dir = scratch / "stems"
    stem_dir.mkdir()
    stems = _stems(
        mix, separate(scratch / "mix.wav", stem_dir, recipe, progress), recipe
    )

    progress.update("writing files", 1)
    if recipe.layers:
        stems = [stem for stem in stems if peak(stem.audio) >= _EMPTY_LAYER]
    loudest = max(peak(stem.audio) for stem in stems)
    gain = (_LAYER_PEAK if recipe.layers else SONG_PEAK) / max(loudest, _MODEL_PEAK)
    write = write_layer if recipe.layers else write_song
    origin = tags.first("isrc")
    models = ", ".join(model.name for model in recipe.models)
    comment = f"Unofficial AI separation{f' of ISRC {origin}' if origin else ''}"
    written: list[Path] = []
    for stem in stems:
        work = scratch / f"{slug(stem.version)}{extension}"
        changes = {
            "TITLE": version_title(title, stem.version),
            "VERSION": stem.version,
            "COMMENT": f"{comment}. Models: {models}",
        }
        if stem.version != "A Cappella" and tags.first("itunesadvisory"):
            changes["ITUNESADVISORY"] = "1" if stem.version == "Vocals" else "0"
        write(work, stem.audio * np.float32(gain), tags, changes)
        written.append(publish(work, target(stem.version, extension)))

    if facts.has_video and not recipe.layers:
        suffix = source.suffix.lower()
        work = scratch / f"video{suffix}"
        ffmpeg(
            # The lossless master, so that the soundtrack is encoded only once.
            *("-i", str(source), "-i", str(scratch / "instrumental.flac")),
            *("-map", "0:V:0", "-map", "1:a:0", "-map_metadata", "0"),
            *("-c:v", "copy", *_video_audio_codec(suffix), str(work)),
        )
        written.append(publish(work, target("Instrumental", suffix)))
    return written
