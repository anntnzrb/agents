"""Drive the drafts with a stand-in for the local engine."""

import hashlib
from typing import TYPE_CHECKING

import pytest

from lib.transcribe import groq, local
from lib.transcribe.draft import Line
from lib.transcribe.errors import TranscribeError
from scripts import cli as command

from .helpers import cli, make_audio, serve

if TYPE_CHECKING:
    from pathlib import Path

REPLY = {"text": "from groq"}


class FakeEngine:
    """Names the model file instead of transcribing."""

    device: str = "test processor"

    def __init__(self, path: Path, *, cpu: bool = False) -> None:
        """Remember the model."""
        self.text: str = f"{path.name} cpu={cpu}"

    def transcribe(self, pcm: bytes, language: str | None) -> list[Line]:
        """Return a fixed line."""
        assert pcm
        return [Line(0, f"{self.text} language={language}")]


@pytest.fixture
def note(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Replace the engine and the downloads, and create one short file."""

    def ensure(model: local.LocalModel) -> Path:
        return tmp_path / model.name

    monkeypatch.setattr(command, "Engine", FakeEngine)
    monkeypatch.setattr(command, "ensure", ensure)
    monkeypatch.setenv("GROQ_API_KEY", "secret")
    return make_audio(tmp_path / "note.opus")


def test_groq_gives_the_second_draft(
    note: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """Each file gets one heading and two drafts."""
    with serve((200, {}, REPLY)) as service:
        monkeypatch.setattr(groq, "API", service.url)
        assert command.main(["run", str(note), "--language", "es"]) == 0
    assert capsys.readouterr().out == (
        "# note.opus (0:02)\n\n"
        "## cohere\n\n[0:00] cohere cpu=False language=es\n\n"
        "## groq\n\n[0:00] from groq\n\n"
    )


def test_local_uploads_nothing(
    note: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """The backup model replaces Groq."""
    with serve() as service:
        monkeypatch.setattr(groq, "API", service.url)
        assert command.main(["run", str(note), "--local", "--cpu"]) == 0
    assert service.bodies == []
    assert "## nano\n\n[0:00] nano cpu=True" in capsys.readouterr().out


def test_a_missing_key_is_reported(
    note: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """The run continues and says why Groq is absent."""
    monkeypatch.delenv("GROQ_API_KEY")
    assert command.main(["run", str(note)]) == 0
    printed = capsys.readouterr()
    assert "## nano" in printed.out
    assert "GROQ_API_KEY is not set; using nano instead" in printed.err


def test_a_failed_upload_copy_uses_the_backup(
    note: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """An ffmpeg without Opus still leaves two local drafts."""

    def broken(pcm: bytes) -> bytes:
        assert pcm
        raise TranscribeError("no Opus encoder")

    monkeypatch.setattr(command, "upload_copy", broken)
    assert command.main(["run", str(note)]) == 0
    assert "## nano" in capsys.readouterr().out


def test_a_long_file_skips_groq(
    note: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """A file over the hourly allowance is never uploaded."""

    def hours(pcm: bytes) -> float:
        assert pcm
        return 7200

    monkeypatch.setattr(command, "seconds", hours)
    with serve() as service:
        monkeypatch.setattr(groq, "API", service.url)
        assert command.main(["run", str(note)]) == 0
    assert service.bodies == []
    assert "longer than 30:00" in capsys.readouterr().err


def test_one_bad_file_does_not_stop_the_rest(
    note: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """The exit code still reports the failure."""
    missing = str(note.with_name("missing.opus"))
    assert command.main(["run", missing, str(note), "--local"]) == 2
    assert "# note.opus" in capsys.readouterr().out


def test_a_failed_second_draft_keeps_the_first(
    note: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """Minutes of local work survive a failed download."""

    def ensure(model: local.LocalModel) -> Path:
        if model.name == "nano":
            raise TranscribeError("cannot download")
        return note

    monkeypatch.setattr(command, "ensure", ensure)
    assert command.main(["run", str(note), "--local"]) == 1
    printed = capsys.readouterr()
    assert "## cohere" in printed.out
    assert "cannot download" in printed.err


def test_public_command_rejects_bad_input() -> None:
    """The subprocess entrypoint keeps the documented exit codes."""
    assert cli("--help").returncode == 0
    assert cli("run").returncode == 2
    assert cli("run", "x.opus", "--context", "a" * 601).returncode == 2


def test_download_keeps_only_a_matching_file(tmp_path: Path) -> None:
    """A changed model file never reaches the engine."""
    target = tmp_path / "models" / "model.gguf"
    with (
        serve((200, {}, "model")) as service,
        pytest.raises(TranscribeError, match="checksum mismatch"),
    ):
        local.download(service.url, target, "0" * 64)
    assert list(target.parent.iterdir()) == []

    actual = hashlib.sha256(b'"model"').hexdigest()
    with serve((200, {}, "model")) as service:
        local.download(service.url, target, actual)
    assert target.read_bytes() == b'"model"'


def test_a_bad_model_folder_is_an_error(tmp_path: Path) -> None:
    """The configured folder can be a file."""
    blocked = tmp_path / "file"
    blocked.touch()
    with pytest.raises(TranscribeError):
        local.download("http://127.0.0.1:9", blocked / "model.gguf", "0" * 64)
    with pytest.raises(TranscribeError):
        local.download("http://127.0.0.1:9", tmp_path / "model.gguf", "0" * 64)


def test_config_is_pinned() -> None:
    """Every model file carries a full commit and checksum."""
    config = local.load_config()
    for model in (config.main, config.backup):
        assert len(model.revision) == 40
        assert len(model.sha256) == 64
