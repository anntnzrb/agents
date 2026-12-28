"""Test mixing layers through the public command."""

from typing import TYPE_CHECKING

import numpy as np
import pytest
import soundfile as sf  # pyright: ignore[reportMissingTypeStubs]

from .helpers import codecs, ffmpeg, make_song, orfeo

if TYPE_CHECKING:
    from pathlib import Path

TONES = {"Drums": 440, "Bass": 880, "Other": 1760}


@pytest.fixture(name="layers")
def _layers(tmp_path: Path) -> Path:
    """Create three layers, each a different tone."""
    folder = tmp_path / "Layers"
    folder.mkdir()
    for name, tone in TONES.items():
        tags = {"title": f"Song ({name})", "artist": "Artist", "version": name}
        source = f"sine=frequency={tone}:duration=4"
        _ = make_song(folder / f"{name}.flac", source=source, tags=tags)
    return folder


def level(path: Path, tone: int, start: float, end: float) -> float:
    """Return the amplitude of a tone in a time range."""
    decoded = path.with_suffix(".wav")
    ffmpeg("-i", str(path), "-c:a", "pcm_f32le", str(decoded))
    samples = np.asarray(sf.read(decoded, dtype="float64")[0], dtype=np.float64)
    part = samples[int(start * 44_100) : int(end * 44_100), 0]
    wave = np.exp(-2j * np.pi * tone * np.arange(len(part)) / 44_100)
    return float(2 * abs(np.mean(part * wave)))


@pytest.mark.parametrize(
    ("args", "name", "expected"),
    [
        (["--without", "drums"], "No Drums", (0, 1, 1)),
        (["--only", "Bass", "other"], "Only Bass + Other", (0, 1, 1)),
        (["--gain", "drums=-6"], "Drums -6 dB", (0.501, 1, 1)),
    ],
)
def test_mix_changes_only_the_named_layers(
    layers: Path, args: list[str], name: str, expected: tuple[float, ...]
) -> None:
    """Every other layer keeps its volume."""
    result = orfeo("mix", str(layers), *args)
    assert result.returncode == 0, result.stderr
    output = layers.parent / "Versions" / f"Artist - Song ({name}).m4a"
    assert result.stdout.splitlines()[0] == str(output)
    assert codecs(output) == ["aac"]
    changes = [
        level(output, tone, 0.5, 3.5) / level(layers / f"{layer}.flac", tone, 0.5, 3.5)
        for layer, tone in TONES.items()
    ]
    assert changes == pytest.approx(expected, abs=0.02)


def test_mix_can_change_a_time_range(layers: Path) -> None:
    """The layer is gone inside the range and unchanged around it."""
    result = orfeo(
        "mix", str(layers), "--without", "drums", "--start", "1", "--end", "3"
    )
    assert result.returncode == 0, result.stderr
    output = layers.parent / "Versions" / "Artist - Song (No Drums, 0m01s-0m03s).m4a"
    spans = [(0.2, 0.8), (1.2, 2.8), (3.2, 3.8)]
    drums = layers / "Drums.flac"
    changes = [level(output, 440, *span) / level(drums, 440, *span) for span in spans]
    assert changes == pytest.approx([1, 0, 1], abs=0.02)


@pytest.mark.parametrize(
    ("args", "message"),
    [
        ([], "nothing to change"),
        (["--without", "guitar"], "no layer guitar; found bass, drums, other"),
        (["--without", "drums", "bass", "other"], "no layer is left"),
        (["--gain", "drums"], "invalid gain"),
        (["--without", "drums", "--end", "99"], "outside"),
    ],
)
def test_mix_rejects_bad_requests(layers: Path, args: list[str], message: str) -> None:
    """A usage error writes nothing."""
    result = orfeo("mix", str(layers), *args)
    assert result.returncode == 2
    assert message in result.stderr
    assert list(layers.parent.iterdir()) == [layers]
