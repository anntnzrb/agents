# /// script
# requires-python = "==3.12.*"
# dependencies = [
#   "audio-separator[cpu]==0.49.2",
#   "numpy",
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
"""Run separation models on a 44.1 kHz stereo WAV. Called by `cli.py split`.

This runs apart from `cli.py`, because its dependencies are large and do not
support the Python version of the rest of the skill.
"""

import argparse
import gc
import hashlib
import importlib
import json
import logging
import os
import sys
import tempfile
from pathlib import Path
from typing import TYPE_CHECKING, Protocol, cast

import numpy as np
import soundfile as sf  # pyright: ignore[reportMissingTypeStubs]

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator, Sequence

    from numpy.typing import NDArray

    Audio = NDArray[np.float32]

RATE = 44_100
# Chunk length divided by step. The package allows only whole numbers, and 2 takes
# a third longer without scoring better.
OVERLAP = 1.5
# Configuration files are not worth reporting, and their sizes can be wrong.
_SMALL_DOWNLOAD = 10_000_000


class Separator(Protocol):
    """The part of audio-separator's Separator used here."""

    torch_device: object

    def download_model_files(self, model_filename: str) -> object:
        """Download a model unless it is cached."""
        ...

    def load_model(self, model_filename: str) -> None:
        """Load a downloaded model."""
        ...

    def separate_numpy(self, audio: "Audio", sample_rate: int) -> dict[str, "Audio"]:
        """Return the stems of an audio array."""
        ...


class SeparatorFactory(Protocol):
    """Constructor signature of the Separator class."""

    def __call__(
        self,
        *,
        log_level: int,
        model_file_dir: str,
        output_dir: str,
        normalization_threshold: float,
        use_native_fp16: bool,
    ) -> Separator:
        """Create a separator."""
        ...


class Chunker(Protocol):
    """The class that plans where audio-separator's chunks start."""

    _roformer_chunk_starts: "Callable[[int, int, int], list[int]]"


class Arguments(argparse.Namespace):
    """Typed command-line arguments."""

    mix: Path = Path()
    out: Path = Path()
    model: tuple[str, ...] = ()
    model_dir: Path = Path()
    layers: bool = False


class Meter:
    """Stand-in for `tqdm` that prints progress events as JSON lines.

    audio-separator wraps its chunk loop and its downloads in tqdm bars. This
    class covers both uses: iteration, and `update` with a known total.
    """

    model: int = 0

    def __init__(
        self, items: "Sequence[int]" = (), *, total: int = 0, **_: object
    ) -> None:
        """Wrap items, or count towards total."""
        self._items: Sequence[int] = items
        self._total: int = total
        self._done: int = 0
        self._shown: int = -1

    def __iter__(self) -> "Iterator[int]":
        """Yield the items and report each finished one."""
        emit("running", 0)
        for index, item in enumerate(self._items, start=1):
            yield item
            emit("running", index / len(self._items))

    def update(self, count: int) -> None:
        """Report the progress of a model download, once per percent."""
        self._done += count
        if self._total < _SMALL_DOWNLOAD:
            return
        percent = min(100, 100 * self._done // self._total)
        if percent != self._shown:
            self._shown = percent
            emit("downloading", percent / 100)

    def close(self) -> None:
        """Match the tqdm interface."""


def emit(stage: str, done: float) -> None:
    """Print one progress event for `cli.py`."""
    print(
        json.dumps({"model": Meter.model, "stage": stage, "done": round(done, 4)}),
        flush=True,
    )


def set_overlap(chunker: type[Chunker]) -> None:
    """Make the chunk planner use `OVERLAP` instead of the model's own step."""
    plan = chunker._roformer_chunk_starts  # pyright: ignore[reportPrivateUsage]

    def starts(length: int, size: int, _step: int) -> list[int]:
        return plan(length, size, int(size / OVERLAP))

    chunker._roformer_chunk_starts = staticmethod(starts)  # pyright: ignore[reportPrivateUsage]


def verify(path: Path, checksum: str) -> None:
    """Refuse a checkpoint that differs from the reviewed one.

    Loading a checkpoint can run code, so this happens before the load.
    """
    with path.open("rb") as file:
        actual = hashlib.file_digest(file, "sha256").hexdigest()
    if actual != checksum:
        problem = f"checksum mismatch: {path} has {actual}, expected {checksum}"
        raise SystemExit(f"{problem}. Delete the file and retry.")


def separate(
    mix: "Audio", name: str, checksum: str, models: Path
) -> dict[str, "Audio"]:
    """Return the stems that one model finds, keyed by lowercase name."""
    module = importlib.import_module("audio_separator.separator.separator")
    chunks = importlib.import_module(
        "audio_separator.separator.architectures.mdxc_separator"
    )
    vars(module)["tqdm"] = Meter
    vars(chunks)["tqdm"] = Meter
    set_overlap(cast("type[Chunker]", vars(chunks)["MDXCSeparator"]))
    factory = cast("SeparatorFactory", vars(module)["Separator"])
    separator = factory(
        log_level=logging.ERROR,
        model_file_dir=str(models),
        output_dir=tempfile.gettempdir(),
        normalization_threshold=1.0,
        # Faster on a GPU, with inaudible differences; ignored on a CPU.
        use_native_fp16=True,
    )
    emit("loading", 0)
    _ = separator.download_model_files(name)
    verify(models / name, checksum)
    separator.load_model(name)
    stems = separator.separate_numpy(mix, RATE)
    return {key.lower(): audio[: len(mix)] for key, audio in stems.items()}


def instrumental(mix: "Audio", stems: dict[str, "Audio"]) -> "Audio":
    """Return the instrumental stem, or the mix without its vocals."""
    if "instrumental" in stems:
        return stems["instrumental"]
    if "vocals" in stems:
        return mix - stems["vocals"]
    raise SystemExit(f"model returned no vocals or instrumental: {sorted(stems)}")


def main() -> int:
    """Write `instrumental.wav`, or one WAV per layer."""
    parser = argparse.ArgumentParser(description=__doc__)
    _ = parser.add_argument("mix", type=Path)
    _ = parser.add_argument("out", type=Path)
    _ = parser.add_argument("--model", nargs="+", required=True)
    _ = parser.add_argument("--model-dir", type=Path, required=True)
    _ = parser.add_argument("--layers", action="store_true")
    args = parser.parse_args(namespace=Arguments())
    if sys.platform != "win32":
        _ = os.nice(10)
    args.model_dir.mkdir(parents=True, exist_ok=True)
    mix = cast("Audio", sf.read(args.mix, dtype="float32", always_2d=True)[0])

    results: list[dict[str, Audio]] = []
    for index, entry in enumerate(args.model, start=1):
        name, _, checksum = entry.partition("=")
        Meter.model = index
        results.append(separate(mix, name, checksum, args.model_dir))
        _ = gc.collect()

    if args.layers:
        outputs = results[0]
    else:
        parts = [instrumental(mix, stems) for stems in results]
        outputs = {"instrumental": np.mean(parts, axis=0, dtype=np.float32)}
    for name, audio in outputs.items():
        sf.write(args.out / f"{name}.wav", audio, RATE, subtype="FLOAT")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
