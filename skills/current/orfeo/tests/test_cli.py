"""Drive sort, trim, analyze, and status through the public command."""

import json
import time
from typing import TYPE_CHECKING, cast

import pytest

from .helpers import codecs, make_song, make_video, orfeo, seconds

if TYPE_CHECKING:
    from pathlib import Path

    from lib.orfeo.media import Json

@pytest.mark.parametrize(
    ("name", "tolerance"), [("song.flac", 0.001), ("song.mp3", 0.06)]
)
def test_trim_audio_keeps_the_codec(
    tmp_path: Path, name: str, tolerance: float
) -> None:
    """Lossless audio is cut exactly; compressed audio is not encoded again."""
    song = make_song(tmp_path / name)
    result = orfeo("trim", str(song), "--start", "1", "--end", "0:02.5")
    assert result.returncode == 0, result.stderr
    output = song.with_name(f"song [0m01s-0m02.5s]{song.suffix}")
    assert result.stdout.strip() == str(output)
    assert seconds(output) == pytest.approx(1.5, abs=tolerance)
    assert codecs(output) == codecs(song)


def test_trim_video_is_exact(tmp_path: Path) -> None:
    """A video cut starts at the requested frame, not at a keyframe."""
    video = make_video(tmp_path / "clip.mp4")
    result = orfeo("trim", str(video), "--start", "1.2", "--end", "3.2")
    assert result.returncode == 0, result.stderr
    output = tmp_path / "clip [0m01.2s-0m03.2s].mp4"
    assert seconds(output) == pytest.approx(2.0, abs=0.05)
    assert codecs(output) == ["h264", "aac"]


@pytest.mark.parametrize(
    "span", [("3", "2"), ("0", "99"), ("abc", "2"), ("1:75", "2:00")]
)
def test_trim_rejects_a_bad_range(tmp_path: Path, span: tuple[str, str]) -> None:
    """A range outside the file is a usage error and writes nothing."""
    song = make_song(tmp_path / "song.flac")
    result = orfeo("trim", str(song), "--start", span[0], "--end", span[1])
    assert result.returncode == 2
    assert list(tmp_path.iterdir()) == [song]


def test_analyze_finds_tempo_and_key(tmp_path: Path) -> None:
    """An A major chord pulsing twice per second has a known answer."""
def test_split_rejects_an_unknown_recipe(tmp_path: Path) -> None:
    """The error names the recipes that exist."""
    song = make_song(tmp_path / "song.flac")
    result = orfeo("split", str(song), "--recipe", "nope")
    assert result.returncode == 2
    assert "best, fast, layers" in result.stderr


def test_status_lists_active_runs(tmp_path: Path) -> None:
    """A status file shows up with its age; an abandoned one is removed."""
    assert orfeo("status", runs=tmp_path).stdout.strip() == "[]"
    fresh = {"source": "song.flac", "percent": 40, "updated_at": time.time() - 30}
    old = {**fresh, "updated_at": time.time() - 7 * 3600}
    _ = (tmp_path / "11.json").write_text(json.dumps(fresh), encoding="utf-8")
    _ = (tmp_path / "12.json").write_text(json.dumps(old), encoding="utf-8")
    runs = cast(
        "list[dict[str, Json]]", json.loads(orfeo("status", runs=tmp_path).stdout)
    )
    assert [(run["pid"], run["percent"]) for run in runs] == [(11, 40)]
    assert cast("int", runs[0]["updated_s_ago"]) >= 30
    assert not (tmp_path / "12.json").exists()
