"""Drive sort, trim, analyze, and status through the public command."""

import json
import time
from typing import TYPE_CHECKING, cast

import pytest

from .helpers import codecs, make_song, make_video, orfeo, seconds

if TYPE_CHECKING:
    from pathlib import Path

    from lib.orfeo.media import Json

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
