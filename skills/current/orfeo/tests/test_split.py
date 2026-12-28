"""Test the split pipeline with a stand-in for the models."""

import json
from typing import TYPE_CHECKING, cast

import numpy as np
import pytest
import soundfile as sf  # pyright: ignore[reportMissingTypeStubs]

from lib.orfeo.errors import UsageError
from lib.orfeo.media import open_flac
from lib.orfeo.progress import Progress, active_runs
from lib.orfeo.splitting import Model, Recipe, follow, load_recipes, split

from .helpers import codecs, ffmpeg, make_song, make_video, probe, seconds

if TYPE_CHECKING:
    from pathlib import Path

    from numpy.typing import NDArray

BEST = Recipe(
    name="best",
    models=(
        Model(name="a.ckpt", sha256="", cost=3),
        Model(name="b.ckpt", sha256="", cost=1),
    ),
)
WITH_EMPTY = Recipe(name="empty", models=BEST.models[:1], layers=True)


def read(path: Path) -> NDArray[np.float64]:
    """Read a file as float samples."""
    return np.asarray(sf.read(path, dtype="float64")[0], dtype=np.float64)


def separate(
    mix: Path, folder: Path, recipe: Recipe, progress: Progress
) -> dict[str, Path]:
    """Return fixed fractions of the mix as stems."""
    progress.update("running", 0.5, 1)
    shares = {"vocals": 0.5, "drums": 0.3, "bass": 0.2}
    if not recipe.layers:
        shares = {"instrumental": 0.6}
    elif recipe is WITH_EMPTY:
        shares["guitar"] = 1e-5
    for name, share in shares.items():
        sf.write(folder / f"{name}.wav", read(mix) * share, 44_100, subtype="FLOAT")
    return {name: folder / f"{name}.wav" for name in shares}


@pytest.fixture(name="scratch")
def _scratch(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("ORFEO_RUNS_DIR", str(tmp_path / "runs"))
    folder = tmp_path / "scratch"
    folder.mkdir()
    return folder


def run(song: Path, scratch: Path, recipe: Recipe = BEST) -> list[Path]:
    """Split a song with the stand-in models."""
    with Progress(song, recipe.name) as progress:
        return split(song, scratch, recipe, progress, separate=separate)


def test_songs_are_m4a_with_the_metadata(tmp_path: Path, scratch: Path) -> None:
    """Both songs carry the source tags and cover, and their share of the mix."""
    plain = make_song(tmp_path / "plain.flac")
    cover = tmp_path / "cover.png"
    ffmpeg("-f", "lavfi", "-i", "color=red:size=32x32", "-frames:v", "1", str(cover))
    song = tmp_path / "song.flac"
    ffmpeg(
        *("-i", str(plain), "-i", str(cover), "-map", "0", "-map", "1"),
        *("-c", "copy", "-disposition:v", "attached_pic", str(song)),
    )

    outputs = run(song, scratch)

    assert [path.name for path in outputs] == [
        "Artist - Song (Instrumental).m4a",
        "Artist - Song (A Cappella).m4a",
    ]
    peaks: list[float] = []
    for output in outputs:
        decoded = tmp_path / f"{output.stem}.wav"
        ffmpeg("-i", str(output), "-map", "0:a", "-c:a", "pcm_f32le", str(decoded))
        peaks.append(float(np.std(read(decoded))))
    assert peaks[0] / peaks[1] == pytest.approx(0.6 / 0.4, rel=0.01)

    container = cast("dict[str, dict[str, str]]", probe(outputs[0])["format"])
    tags = {key.lower(): value for key, value in container["tags"].items()}
    assert tags["title"] == "Song (Instrumental)"
    assert tags["album"] == "Album"
    assert tags["track"] == "2"
    assert tags["rating"] == "0"
    assert "isrc" not in tags
    assert "UKELY1700052" in tags["comment"]
    assert codecs(outputs[0]) == ["aac", "png"]
    assert not active_runs()


def test_layers_add_up_and_skip_empty_ones(tmp_path: Path, scratch: Path) -> None:
    """Layers are 16-bit files that sum to a scaled copy of the source."""
    song = make_song(tmp_path / "song.flac")
    outputs = run(song, scratch, WITH_EMPTY)
    folder = tmp_path / "Artist - Song" / "Layers"
    assert sorted(outputs) == [
        folder / "Artist - Song (Bass).flac",
        folder / "Artist - Song (Drums).flac",
        folder / "Artist - Song (Vocals).flac",
    ]
    assert all(sf.info(path).subtype == "PCM_16" for path in outputs)
    total = np.sum([read(path) for path in outputs], axis=0)
    source = read(song)
    gain = float(np.sum(total * source) / np.sum(source * source))
    # Three files, each off by at most one and a half 16-bit steps.
    assert np.max(np.abs(total - gain * source)) < 4.6 / 32768
    tags = {key.lower(): value for key, value in open_flac(outputs[0]).tags or []}
    assert tags["version"] in {"Bass", "Drums", "Vocals"}


def test_video_also_gets_an_instrumental_copy(tmp_path: Path, scratch: Path) -> None:
    """The picture is copied and the soundtrack replaced."""
    video = make_video(tmp_path / "clip.mp4")
    outputs = run(video, scratch)
    assert outputs[-1].name == "Artist - Clip (Instrumental).mp4"
    assert codecs(outputs[-1]) == ["h264", "aac"]
    assert seconds(outputs[-1]) == pytest.approx(seconds(video), abs=0.1)


def test_existing_output_stops_the_run_first(tmp_path: Path, scratch: Path) -> None:
    """Nothing is separated or replaced when an output exists."""
    song = make_song(tmp_path / "song.flac")
    taken = tmp_path / "Artist - Song" / "Versions" / "Artist - Song (Instrumental).m4a"
    taken.parent.mkdir(parents=True)
    _ = taken.write_bytes(b"mine")
    with pytest.raises(UsageError, match="already exists"):
        _ = run(song, scratch)
    assert taken.read_bytes() == b"mine"


def test_progress_covers_all_models(
    scratch: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """Percentages follow the cost of each model and never go back."""
    events = [
        {"model": 1, "stage": "loading", "done": 0},
        {"model": 1, "stage": "downloading", "done": 0.5},
        *({"model": 1, "stage": "running", "done": done} for done in (0, 0.5, 1)),
        {"model": 2, "stage": "loading", "done": 0},
        *({"model": 2, "stage": "running", "done": done} for done in (0, 1)),
    ]
    with Progress(scratch, "best") as progress:
        follow((json.dumps(event) for event in events), BEST, progress)
        assert active_runs()[0]["percent"] == 100
    lines = capsys.readouterr().err.splitlines()
    percents = [int(line.split()[1].rstrip("%")) for line in lines]
    assert percents == [0, 0, 0, 37, 75, 75, 75, 100]
    assert "downloading model 1 of 2 (50%)" in lines[1]


def test_shipped_recipes_are_complete() -> None:
    """Every shipped recipe names models with a SHA-256 checksum."""
    recipes = load_recipes()
    assert list(recipes) == ["best", "fast", "layers"]
    sums = [model.sha256 for recipe in recipes.values() for model in recipe.models]
    assert all(len(value) == 64 for value in sums)
