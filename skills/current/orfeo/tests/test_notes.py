"""Test the notes of a song folder through the public command."""

import json
from typing import TYPE_CHECKING, cast

import pytest

from .helpers import make_song, orfeo

if TYPE_CHECKING:
    from pathlib import Path

    from lib.orfeo.media import Json

# Silence, except for a faint tone from second 8 to second 11.
FAINT = "aevalsrc=exprs='0.006*sin(2*PI*440*t)*between(t,8,11)':duration=20"
FULL = "sine=frequency=440:duration=20"


@pytest.fixture(name="song")
def _song(tmp_path: Path) -> Path:
    """Create a song folder with an original, a drum layer, and a faint guitar."""
    folder = tmp_path / "Artist - Song"
    (folder / "Layers").mkdir(parents=True)
    _ = make_song(folder / "Artist - Song.flac", source=FULL)
    for name, source in {"Drums": FULL, "Guitar": FAINT}.items():
        tags = {"title": f"Song ({name})", "artist": "Artist", "version": name}
        path = folder / "Layers" / f"Artist - Song ({name}).flac"
        _ = make_song(path, source=source, tags=tags)
    return folder


def files(song: Path) -> dict[str, dict[str, Json]]:
    """Return the entries of metadata.json by name."""
    text = (song / "metadata.json").read_text(encoding="utf-8")
    data = cast("dict[str, list[dict[str, Json]]]", json.loads(text))
    return {str(item["name"]): item for item in data["files"]}


def test_notes_say_where_a_faint_layer_plays(song: Path) -> None:
    """Both notes give the time of the only sound in a mostly silent file."""
    result = orfeo("notes", str(song))
    assert result.returncode == 0, result.stderr
    assert result.stdout.splitlines() == [
        str(song / "README.md"),
        str(song / "metadata.json"),
    ]
    entries = files(song)
    assert list(entries) == ["Original", "Drums", "Guitar"]
    assert entries["Guitar"]["sound_s"] == [[8.0, 11.0]]
    assert entries["Drums"]["sound_s"] == [[0.0, 20.0]]

    rows = (song / "README.md").read_text(encoding="utf-8").splitlines()
    guitar = "[Guitar](<Layers/Artist - Song (Guitar).flac>)"
    row = next(line for line in rows if guitar in line)
    assert "| Faint | 0:08-0:11 |" in row
    assert any("| Clear | The whole song |" in line for line in rows)
    assert "No file for Vocals, Bass, Piano, Other: nothing was found." in rows


def test_notes_follow_the_folder(song: Path) -> None:
    """A mix adds its entry, and a deleted file loses its own."""
    assert orfeo("mix", str(song), "--without", "guitar").returncode == 0
    assert list(files(song)) == ["Original", "No Guitar", "Drums", "Guitar"]
    (song / "Layers" / "Artist - Song (Guitar).flac").unlink()
    assert orfeo("notes", str(song)).returncode == 0
    assert list(files(song)) == ["Original", "No Guitar", "Drums"]


@pytest.mark.parametrize("name", ["README.md", "metadata.json"])
def test_notes_keep_a_file_from_someone_else(song: Path, name: str) -> None:
    """Only generated notes are replaced."""
    _ = (song / name).write_text("mine", encoding="utf-8")
    result = orfeo("notes", str(song))
    assert len(result.stdout.splitlines()) == 1
    assert (song / name).read_text(encoding="utf-8") == "mine"


def test_notes_need_a_song_folder(tmp_path: Path) -> None:
    """A folder of unrelated songs gets no notes."""
    song = make_song(tmp_path / "song.flac")
    result = orfeo("notes", str(tmp_path))
    assert result.returncode == 2
    assert list(tmp_path.iterdir()) == [song]
