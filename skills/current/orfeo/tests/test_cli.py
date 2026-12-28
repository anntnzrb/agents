"""Drive sort, trim, analyze, and status through the public command."""

import json
import time
from typing import TYPE_CHECKING, cast

import pytest

from .helpers import codecs, make_song, make_video, orfeo, seconds

if TYPE_CHECKING:
    from pathlib import Path

    from lib.orfeo.media import Json

CHORD = (
    "aevalsrc=exprs='0.2*(sin(2*PI*220*t)+sin(2*PI*277.18*t)+sin(2*PI*329.63*t))"
    "*exp(-6*mod(t,0.5))':duration=20"
)


def measure(path: Path, *args: str) -> dict[str, Json]:
    """Return the JSON that `analyze` prints."""
    result = orfeo("analyze", str(path), *args)
    assert result.returncode == 0, result.stderr
    return cast("dict[str, Json]", json.loads(result.stdout))


def test_sort_moves_a_song_into_its_own_folder(tmp_path: Path) -> None:
    """The tags name the folder and the file, without the track number."""
    song = make_song(tmp_path / "02 - whatever.flac")
    expected = tmp_path / "artist-song" / "artist-song.flac"

    preview = orfeo("sort", str(song), "--dry-run")
    assert preview.stdout.strip() == str(expected)
    assert song.exists()

    result = orfeo("sort", str(song))
    assert result.returncode == 0, result.stderr
    assert expected.exists()
    assert not song.exists()

    again = orfeo("sort", str(expected))
    assert again.stdout.strip() == str(expected)


def test_sort_without_tags_uses_the_file_name(tmp_path: Path) -> None:
    """Only a leading track number is removed."""
    song = make_song(tmp_path / "02 - Some Artist - A Song.flac", tags={})
    result = orfeo("sort", str(song), "--dry-run")
    name = "some-artist-a-song"
    assert result.stdout.strip() == str(tmp_path / name / f"{name}.flac")


def test_sort_uses_the_song_artist_on_a_compilation(tmp_path: Path) -> None:
    """A soundtrack by various artists does not name the song."""
    tags = {"title": "Song", "artist": "Artist", "album_artist": "Various Artists"}
    song = make_song(tmp_path / "song.flac", tags=tags)
    result = orfeo("sort", str(song), "--dry-run")
    assert result.stdout.strip() == str(tmp_path / "artist-song" / "artist-song.flac")


def test_sort_never_replaces_a_file(tmp_path: Path) -> None:
    """A second copy of a song stays where it is."""
    first = make_song(tmp_path / "a.flac")
    second = make_song(tmp_path / "b.flac")
    assert orfeo("sort", str(first)).returncode == 0
    result = orfeo("sort", str(second))
    assert result.returncode == 2
    assert "already exists" in result.stderr
    assert second.exists()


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
    output = song.with_name(f"song-0m01s-0m02.5s{song.suffix}")
    assert result.stdout.strip() == str(output)
    assert seconds(output) == pytest.approx(1.5, abs=tolerance)
    assert codecs(output) == codecs(song)


def test_trim_video_is_exact(tmp_path: Path) -> None:
    """A video cut starts at the requested frame, not at a keyframe."""
    video = make_video(tmp_path / "clip.mp4")
    result = orfeo("trim", str(video), "--start", "1.2", "--end", "3.2")
    assert result.returncode == 0, result.stderr
    output = tmp_path / "clip-0m01.2s-0m03.2s.mp4"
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
    result = measure(make_song(tmp_path / "chord.flac", source=CHORD))
    tempo = cast("float", result["tempo_bpm"])
    assert min(abs(tempo - bpm) for bpm in (60, 120, 240)) < 4
    key = cast("dict[str, Json]", result["key"])
    assert key["name"] == "A major"


def test_analyze_reports_no_key_for_silence(tmp_path: Path) -> None:
    """Silence has no tempo and no key."""
    song = make_song(tmp_path / "silence.flac", source="anullsrc=duration=5")
    result = measure(song)
    assert result["tempo_bpm"] is None
    assert result["key"] is None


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
