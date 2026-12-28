# /// script
# requires-python = "==3.12.*"
# dependencies = [
#   "audio-separator[cpu]==0.49.2",
#   "numpy",
#   "remotezip",
#   "soundfile",
#   "torch==2.14.1",
#   "torchvision==0.29.1",
# ]
#
# [[tool.uv.index]]
# name = "pytorch-cu126"
# url = "https://download.pytorch.org/whl/cu126"
# explicit = true
#
# [tool.uv.sources]
# torch = { index = "pytorch-cu126", marker = "sys_platform != 'darwin'" }
# torchvision = { index = "pytorch-cu126", marker = "sys_platform != 'darwin'" }
# ///
"""Compare candidate models with the current `best` recipe. For maintainers.

Downloads a 45 second clip of 16 MUSDB18-HQ test songs once, then scores the
instrumental of every model and blend by its signal-to-distortion ratio (SDR).
Choose on the 8 tuning songs and decide on the 8 hidden ones.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib
import io
import itertools
import json
import sys
import tomllib
from pathlib import Path
from typing import TYPE_CHECKING, cast

import numpy as np
import soundfile as sf  # pyright: ignore[reportMissingTypeStubs]
from separate import (  # pyright: ignore[reportImplicitRelativeImport]
    RATE,
    instrumental,
    separate,
)

if TYPE_CHECKING:
    from collections.abc import Callable
    from contextlib import AbstractContextManager
    from zipfile import ZipFile

    from numpy.typing import NDArray

    Audio = NDArray[np.float32]

ARCHIVE = "https://zenodo.org/api/records/3338373/files/musdb18hq.zip/content"
SECONDS = 45
TUNING = (
    "Side Effects Project - Sing With Me",
    "M.E.R.C. Music - Knockout",
    "Al James - Schoolboy Facination",
    "BKS - Too Much",
    "Punkdisco - Oral Hygiene",
    "Raft Monk - Tiring",
    "Cristina Vane - So Easy",
    "The Easton Ellises - Falcon 69",
)
HIDDEN = (
    "Little Chicago's Finest - My Own",
    "Triviul feat. The Fiend - Widow",
    "Arise - Run Run Run",
    "AM Contra - Heart Peripheral",
    "Mu - Too Bright",
    "Georgia Wonder - Siren",
    "Timboz - Pony",
    "Secretariat - Over The Top",
)


class Arguments(argparse.Namespace):
    """Typed command-line arguments."""

    folder: Path = Path()
    model_dir: Path = Path()
    candidate: tuple[str, ...] = ()


def _read(source: Path | io.BytesIO) -> Audio:
    return cast("Audio", sf.read(source, dtype="float32", always_2d=True)[0])


def fetch(song: str, folder: Path) -> tuple[Audio, Audio]:
    """Return the mix and the true instrumental of a song's most vocal passage."""
    mix_path, truth_path = folder / f"{song}.mix.wav", folder / f"{song}.truth.wav"
    if not truth_path.exists():
        module = importlib.import_module("remotezip")
        remote = cast(
            "Callable[[str], AbstractContextManager[ZipFile]]",
            vars(module)["RemoteZip"],
        )
        with remote(ARCHIVE) as archive:
            mix, vocals = (
                _read(io.BytesIO(archive.read(f"test/{song}/{stem}.wav")))
                for stem in ("mixture", "vocals")
            )
        size = SECONDS * RATE
        energy = np.cumsum(np.sum(vocals.astype(np.float64) ** 2, axis=1))
        start = int(np.argmax(energy[size:] - energy[:-size]))
        mix, vocals = mix[start : start + size], vocals[start : start + size]
        gain = np.float32(0.5 / cast("float", np.max(np.abs(mix))))
        sf.write(mix_path, mix * gain, RATE, subtype="FLOAT")
        sf.write(truth_path, (mix - vocals) * gain, RATE, subtype="FLOAT")
    return _read(mix_path), _read(truth_path)


def sdr(estimate: Audio, truth: Audio) -> float:
    """Return the signal-to-distortion ratio in dB."""
    signal = np.sum(truth.astype(np.float64) ** 2)
    noise = np.sum((truth.astype(np.float64) - estimate) ** 2)
    return float(cast("float", 10 * np.log10(signal / noise)))


def estimate(
    model: str, checksum: str, song: str, mix: Audio, args: Arguments
) -> Audio:
    """Return a model's instrumental, computed once per checkpoint and song."""
    key = hashlib.sha256(f"{checksum}/{song}".encode()).hexdigest()[:16]
    path = args.folder / f"{key}.npy"
    if not path.exists():
        stems = separate(mix, model, checksum, args.model_dir)
        np.save(path, instrumental(mix, stems))
    return cast("Audio", np.load(path))


def report(label: str, gains: NDArray[np.float64], mean: float) -> None:
    """Print one blend's hidden-song result against the current recipe."""
    picks = np.random.default_rng(0).integers(0, len(gains), (10_000, len(gains)))
    spread = np.sort(gains[picks].mean(axis=1))
    low, high = cast("float", spread[250]), cast("float", spread[9_749])
    wins = int(np.count_nonzero(gains > 0))
    print(f"{label}: {mean:.2f} dB")
    print(f"    against current: {float(gains.mean()):+.2f} dB, better on {wins}")
    print(f"    95% interval: {low:+.2f} to {high:+.2f} dB")


def main() -> int:
    """Score the current recipe, every candidate, and every blend of two or three."""
    parser = argparse.ArgumentParser(description=__doc__)
    _ = parser.add_argument("folder", type=Path, help="Folder for clips and results")
    _ = parser.add_argument("--model-dir", type=Path, required=True)
    _ = parser.add_argument("--candidate", nargs="+", metavar="NAME=SHA256")
    args = parser.parse_args(namespace=Arguments())
    args.folder.mkdir(parents=True, exist_ok=True)
    args.model_dir.mkdir(parents=True, exist_ok=True)
    config = tomllib.loads(
        (Path(__file__).resolve().parents[1] / "models.toml").read_text("utf-8")
    )
    current = tuple(cast("list[str]", config["recipes"]["best"]["models"]))
    models = {name: cast("str", config["models"][name]["sha256"]) for name in current}
    models |= dict(entry.split("=", 1) for entry in args.candidate)

    blends = [
        blend for size in (1, 2, 3) for blend in itertools.combinations(models, size)
    ]
    scores: dict[tuple[str, ...], list[float]] = {blend: [] for blend in blends}
    for number, song in enumerate(TUNING + HIDDEN, start=1):
        print(f"song {number} of {len(TUNING + HIDDEN)}: {song}", file=sys.stderr)
        mix, truth = fetch(song, args.folder)
        parts = {
            name: estimate(name, checksum, song, mix, args)
            for name, checksum in models.items()
        }
        for blend in blends:
            average = np.mean([parts[name] for name in blend], axis=0)
            scores[blend].append(sdr(average, truth))

    table = {blend: np.asarray(values) for blend, values in scores.items()}
    for title, songs in (
        ("Tuning songs", slice(0, len(TUNING))),
        ("Hidden songs", slice(len(TUNING), None)),
    ):
        print(f"\n{title}")
        ranked = sorted(blends, key=lambda item: -table[item][songs].mean())
        for blend in ranked:
            values = table[blend][songs]
            label = " + ".join(blend) + (" (current)" if blend == current else "")
            report(label, values - table[current][songs], float(values.mean()))
    _ = (args.folder / "scores.json").write_text(
        json.dumps({" + ".join(blend): values for blend, values in scores.items()}),
        encoding="utf-8",
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
