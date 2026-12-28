"""Report how far a long run is, on stderr and in a status file."""

import json
import os
import sys
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Self, cast

if TYPE_CHECKING:
    from types import TracebackType

    from .media import Json

# Files this old belong to runs that were killed before they could clean up.
_ABANDONED_S = 6 * 3600
_PRINT_STEP = 5
_MINUTE = 60


def cache_dir() -> Path:
    """Return Orfeo's directory in the platform cache."""
    if sys.platform == "win32":
        base = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Caches"
    else:
        base = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache")
    return base / "orfeo"


def runs_dir() -> Path:
    """Return the status directory: `ORFEO_RUNS_DIR`, or one in the cache."""
    configured = os.environ.get("ORFEO_RUNS_DIR")
    return Path(configured).expanduser() if configured else cache_dir() / "runs"


def duration(seconds: float) -> str:
    """Format seconds for a person, such as `45s` or `3m 05s`."""
    minutes, rest = divmod(round(seconds), _MINUTE)
    return f"{minutes}m {rest:02}s" if minutes else f"{rest}s"


@dataclass(frozen=True, slots=True, kw_only=True)
class Status:
    """The state of one run."""

    source: str
    recipe: str
    stage: str
    percent: int
    elapsed_s: int
    left_s: int | None
    updated_at: float


class Progress:
    """Track one run. The status file exists only while the run is active."""

    def __init__(self, source: Path, recipe: str) -> None:
        """Start the clock for a run on source."""
        self._source: Path = source
        self._recipe: str = recipe
        self._file: Path = runs_dir() / f"{os.getpid()}.json"
        self._started: float = time.monotonic()
        self._last: tuple[str, int] = ("", -_PRINT_STEP)

    def __enter__(self) -> Self:
        """Create the status directory."""
        self._file.parent.mkdir(parents=True, exist_ok=True)
        return self

    def __exit__(
        self,
        kind: type[BaseException] | None,
        error: BaseException | None,
        trace: TracebackType | None,
    ) -> None:
        """Remove the status file."""
        self._file.unlink(missing_ok=True)

    def update(self, stage: str, fraction: float, work_s: float = 0.0) -> None:
        """Record the stage and the finished fraction of the separation work.

        `work_s` is the time spent on that fraction. It excludes downloads and
        model loading, which would distort the estimate of the time left.
        """
        percent = int(100 * fraction)
        left = work_s * (1 - fraction) / fraction if fraction > 0 and work_s else None
        status = Status(
            source=str(self._source),
            recipe=self._recipe,
            stage=stage,
            percent=percent,
            elapsed_s=round(time.monotonic() - self._started),
            left_s=None if left is None else round(left),
            updated_at=time.time(),
        )
        self._write(status)
        last_stage, last_percent = self._last
        if stage != last_stage or percent >= last_percent + _PRINT_STEP:
            self._last = (stage, percent)
            remaining = "" if left is None else f", about {duration(left)} left"
            print(
                f"orfeo: {percent}% {stage}, {duration(status.elapsed_s)} elapsed"
                + remaining,
                file=sys.stderr,
                flush=True,
            )

    def _write(self, status: Status) -> None:
        # A reader on Windows can block the replacement; the next update retries.
        temporary = self._file.with_suffix(".tmp")
        try:
            _ = temporary.write_text(json.dumps(asdict(status)), encoding="utf-8")
            _ = temporary.replace(self._file)
        except PermissionError:
            temporary.unlink(missing_ok=True)


def active_runs() -> list[dict[str, Json]]:
    """Return the state of every active run, with the age of its last update."""
    runs: list[dict[str, Json]] = []
    for path in sorted(runs_dir().glob("*.json")):
        try:
            state = cast("dict[str, Json]", json.loads(path.read_text("utf-8")))
        except FileNotFoundError, PermissionError:
            continue  # The run finished or is writing right now.
        age = time.time() - float(cast("float", state.pop("updated_at")))
        if age > _ABANDONED_S:
            path.unlink(missing_ok=True)
            continue
        runs.append({"pid": int(path.stem), **state, "updated_s_ago": round(age)})
    return runs
