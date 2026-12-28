"""Run the separator script against a stand-in for audio-separator."""

import hashlib
import json
import os
import subprocess
import sys
from typing import TYPE_CHECKING, cast

import numpy as np
import pytest
import soundfile as sf  # pyright: ignore[reportMissingTypeStubs]

from lib.orfeo.splitting import Model, Recipe, separator_command

from .helpers import ROOT

if TYPE_CHECKING:
    from pathlib import Path

    from numpy.typing import NDArray

    from lib.orfeo.media import Json

CHECKPOINT = b"weights"
# The real package wraps its downloads and its chunk loop in these tqdm names.
SEPARATOR = """
from pathlib import Path
from tqdm import tqdm
from audio_separator.separator.architectures import mdxc_separator

class Separator:
    def __init__(self, *, model_file_dir, **options):
        assert options["use_native_fp16"] is True
        self.folder = Path(model_file_dir)

    def download_model_files(self, name):
        for total in (100, 20_000_000):
            bar = tqdm(total=total, unit="iB")
            bar.update(total)
            bar.close()
        (self.folder / name).write_bytes(b"weights")

    def load_model(self, name):
        self.name = name

    def separate_numpy(self, audio, rate):
        mdxc_separator.run()
        if self.name == "vocals.ckpt":
            return {"Vocals": audio * 0.4}
        return {"Instrumental": audio * 0.8, "Vocals": audio * 0.2}
"""
CHUNKS = """
from tqdm import tqdm

class MDXCSeparator:
    @staticmethod
    def _roformer_chunk_starts(length, size, step):
        return list(range(0, length, step))

def run():
    # An overlap of 2 gives four chunks here, and 1.5 gives three.
    for _ in tqdm(MDXCSeparator._roformer_chunk_starts(300, 150, 75)):
        pass
"""


def recipe(*names: str, sha256: str | None = None, layers: bool = False) -> Recipe:
    """Return a recipe whose models all contain the stand-in checkpoint."""
    checksum = sha256 or hashlib.sha256(CHECKPOINT).hexdigest()
    models = tuple(Model(name=name, sha256=checksum, cost=1) for name in names)
    return Recipe(name="test", models=models, layers=layers)


def read(path: Path) -> NDArray[np.float32]:
    """Read a stem."""
    return np.asarray(sf.read(path, dtype="float32")[0], dtype=np.float32)


def run(tmp_path: Path, item: Recipe) -> subprocess.CompletedProcess[str]:
    """Run the command that `split` builds, without its heavy environment."""
    package = tmp_path / "fakes" / "audio_separator" / "separator"
    (package / "architectures").mkdir(parents=True)
    for folder in (package.parent, package, package / "architectures"):
        _ = (folder / "__init__.py").write_text("", encoding="utf-8")
    _ = (package / "separator.py").write_text(SEPARATOR, encoding="utf-8")
    chunks = package / "architectures" / "mdxc_separator.py"
    _ = chunks.write_text(CHUNKS, encoding="utf-8")
    _ = (tmp_path / "fakes" / "tqdm.py").write_text("tqdm = None", encoding="utf-8")

    out = tmp_path / "out"
    out.mkdir()
    ramp = np.linspace(-0.5, 0.5, 2_000, dtype=np.float32)
    mix = np.stack([ramp, ramp], axis=1)
    sf.write(tmp_path / "mix.wav", mix, 44_100, subtype="FLOAT")
    command = separator_command(tmp_path / "mix.wav", out, item, tmp_path / "models")
    script = command.index(str(ROOT / "scripts" / "separate.py"))
    return subprocess.run(
        [sys.executable, *command[script:]],
        check=False,
        capture_output=True,
        encoding="utf-8",
        env={**os.environ, "PYTHONPATH": str(tmp_path / "fakes")},
    )


def test_models_are_averaged(tmp_path: Path) -> None:
    """A vocal model and an instrumental model contribute equally."""
    result = run(tmp_path, recipe("vocals.ckpt", "both.ckpt"))
    assert result.returncode == 0, result.stderr
    mix, stem = read(tmp_path / "mix.wav"), read(tmp_path / "out/instrumental.wav")
    assert stem == pytest.approx(mix * 0.7, abs=1e-6)


def test_layers_keep_every_stem(tmp_path: Path) -> None:
    """The layers recipe writes the stems without averaging."""
    result = run(tmp_path, recipe("both.ckpt", layers=True))
    assert result.returncode == 0, result.stderr
    names = sorted(path.name for path in (tmp_path / "out").iterdir())
    assert names == ["instrumental.wav", "vocals.wav"]


def test_events_cover_download_and_chunks(tmp_path: Path) -> None:
    """Small downloads are silent, and every chunk is one event."""
    result = run(tmp_path, recipe("both.ckpt"))
    events = [
        cast("dict[str, Json]", json.loads(line)) for line in result.stdout.splitlines()
    ]
    assert [(event["stage"], event["done"]) for event in events] == [
        ("loading", 0),
        ("downloading", 1),
        ("running", 0),
        ("running", 0.3333),
        ("running", 0.6667),
        ("running", 1),
    ]


def test_wrong_checkpoint_is_refused(tmp_path: Path) -> None:
    """A checkpoint with another checksum is never loaded."""
    result = run(tmp_path, recipe("both.ckpt", sha256="0" * 64))
    assert result.returncode == 1
    assert "checksum mismatch" in result.stderr
    assert not list((tmp_path / "out").iterdir())
