"""Run a pinned speech model on this computer."""

import hashlib
import os
import sys
import tomllib
from contextlib import suppress
from dataclasses import dataclass
from http.client import HTTPException
from importlib import import_module
from pathlib import Path
from typing import TYPE_CHECKING, Protocol, cast

import transcribe_cpp

from . import web
from .audio import seconds
from .draft import Line
from .errors import TranscribeError

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping

SKILL_DIR = Path(__file__).resolve().parents[2]
_CHUNK = 1 << 20
_STEP = 10
CUT_NOTE = "(this draft is incomplete: the model stopped early)"


class _Runtime(Protocol):
    """The part of the runtime whose own types are incomplete."""

    def set_log_callback(self, handler: Callable[[int, str], None] | None) -> None: ...


class _Session(Protocol):
    def run(
        self, pcm: memoryview[float], *, language: str | None
    ) -> transcribe_cpp.Result: ...


@dataclass(frozen=True, slots=True, kw_only=True)
class LocalModel:
    """One model file and where it comes from."""

    name: str
    repo: str
    revision: str
    file: str
    sha256: str


@dataclass(frozen=True, slots=True, kw_only=True)
class Hosted:
    """The Groq model and the longest file that its free plan accepts."""

    model: str
    max_seconds: float


@dataclass(frozen=True, slots=True, kw_only=True)
class Config:
    """The contents of `models.toml`."""

    main: LocalModel
    backup: LocalModel
    groq: Hosted


def load_config(path: Path = SKILL_DIR / "models.toml") -> Config:
    """Read the engines."""
    with path.open("rb") as file:
        data = cast("Mapping[str, Mapping[str, str | int]]", tomllib.load(file))

    def model(section: str) -> LocalModel:
        entry = data[section]
        return LocalModel(
            name=str(entry["name"]),
            repo=str(entry["repo"]),
            revision=str(entry["revision"]),
            file=str(entry["file"]),
            sha256=str(entry["sha256"]),
        )

    groq = data["groq"]
    return Config(
        main=model("main"),
        backup=model("backup"),
        groq=Hosted(model=str(groq["model"]), max_seconds=float(groq["max_seconds"])),
    )


def model_dir() -> Path:
    """Return the model directory: `TRANSCRIBE_MODEL_DIR`, or one in the cache."""
    configured = os.environ.get("TRANSCRIBE_MODEL_DIR")
    if configured:
        return Path(configured).expanduser()
    if sys.platform == "win32":
        base = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Caches"
    else:
        base = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache")
    return base / "transcribe" / "models"


def download(url: str, target: Path, sha256: str) -> None:
    """Download a file and keep it only when its checksum matches."""
    partial = target.with_name(f"{target.name}.{os.getpid()}.part")
    digest = hashlib.sha256()
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        with (
            web.fetch(url, 60) as reply,
            partial.open("wb") as out,
        ):
            total = int(reply.headers.get("Content-Length") or 0)
            done = shown = 0
            while chunk := reply.read(_CHUNK):
                _ = out.write(chunk)
                digest.update(chunk)
                done += len(chunk)
                percent = 100 * done // total if total else 0
                if percent >= shown + _STEP:
                    shown = percent
                    print(
                        f"transcribe: downloading {target.name}, {percent}%",
                        file=sys.stderr,
                        flush=True,
                    )
        if digest.hexdigest() != sha256:
            raise TranscribeError(
                f"checksum mismatch: {url} has {digest.hexdigest()}, expected {sha256}"
            )
        _ = partial.replace(target)
    except (OSError, HTTPException) as err:
        raise TranscribeError(f"cannot download {url}: {err}") from err
    finally:
        with suppress(OSError):
            partial.unlink(missing_ok=True)


def ensure(model: LocalModel) -> Path:
    """Return the model file, downloading it on first use."""
    target = model_dir() / model.file
    if not target.exists():
        url = (
            f"https://huggingface.co/{model.repo}/resolve/{model.revision}/{model.file}"
        )
        download(url, target, model.sha256)
    return target


def _threads() -> int:
    """Leave half of the processor to the person at the computer."""
    return max(1, (os.process_cpu_count() or 2) // 2)


class Engine:
    """A loaded model that transcribes many files."""

    def __init__(self, path: Path, *, cpu: bool = False) -> None:
        """Load the model on the GPU when one works, or on the CPU."""
        cast(
            "_Runtime", cast("object", import_module("transcribe_cpp"))
        ).set_log_callback(None)
        try:
            self._model: transcribe_cpp.Model = transcribe_cpp.Model(
                path, backend="cpu" if cpu else "auto"
            )
        except transcribe_cpp.TranscribeError as err:
            raise TranscribeError(f"cannot load {path}: {err}") from err

    @property
    def device(self) -> str:
        """Name the processor that runs the model."""
        device = self._model.device
        return device.description if device else "unknown device"

    def transcribe(self, pcm: bytes, language: str | None) -> list[Line]:
        """Transcribe decoded samples."""
        note: list[Line] = []
        try:
            with self._model.session(n_threads=_threads()) as opened:
                session = cast("_Session", cast("object", opened))
                result = session.run(memoryview(pcm).cast("f"), language=language)
        except transcribe_cpp.OutputTruncated as err:
            partial = err.partial_result
            if partial is None:
                raise TranscribeError(f"the local model failed: {err}") from err
            result = partial
            note = [Line(seconds(pcm), CUT_NOTE)]
        except transcribe_cpp.TranscribeError as err:
            raise TranscribeError(f"the local model failed: {err}") from err
        lines = [Line(item.t0_ms / 1000, item.text) for item in result.segments]
        return [*(lines or [Line(0, result.text)]), *note]
