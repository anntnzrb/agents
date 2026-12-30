"""Run the CLI against a local stand-in for Groq."""

import json
import os
import subprocess
import sys
import threading
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import TYPE_CHECKING, override

if TYPE_CHECKING:
    from collections.abc import Generator

ROOT = Path(__file__).resolve().parents[1]


def cli(*args: str, **env: str) -> subprocess.CompletedProcess[str]:
    """Run the public command."""
    return subprocess.run(
        [sys.executable, str(ROOT / "scripts" / "cli.py"), *args],
        check=False,
        capture_output=True,
        encoding="utf-8",
        env={**os.environ, **env},
    )


def make_audio(path: Path, *, seconds: float = 2) -> Path:
    """Create a stereo file at 48 kHz with a title tag."""
    source = f"sine=frequency=440:duration={seconds}"
    _ = subprocess.run(
        [
            *("ffmpeg", "-v", "error", "-f", "lavfi", "-i", source, "-ar", "48000"),
            *("-ac", "2", "-metadata", "title=Private title", str(path)),
        ],
        check=True,
    )
    return path


class Service(ThreadingHTTPServer):
    """Answers with the queued replies and records what it received."""

    def __init__(self, replies: list[tuple[int, dict[str, str], object]]) -> None:
        """Listen on a free loopback port."""
        super().__init__(("127.0.0.1", 0), Handler)
        self.replies: list[tuple[int, dict[str, str], object]] = replies
        self.bodies: list[bytes] = []
        self.keys: list[str] = []

    @property
    def url(self) -> str:
        """Return the base URL."""
        return f"http://127.0.0.1:{self.server_port}"


class Handler(BaseHTTPRequestHandler):
    """Serves one queued reply per request."""

    def _reply(self) -> None:
        service = self.server
        assert isinstance(service, Service)
        size = int(self.headers.get("Content-Length") or 0)
        service.bodies.append(self.rfile.read(size))
        service.keys.append(self.headers.get("Authorization") or "")
        status, headers, content = service.replies.pop(0)
        body = json.dumps(content).encode()
        self.send_response(status)
        for name, value in {**headers, "Content-Length": str(len(body))}.items():
            self.send_header(name, value)
        self.end_headers()
        _ = self.wfile.write(body)

    def do_GET(self) -> None:
        """Answer a read."""
        self._reply()

    def do_POST(self) -> None:
        """Answer an upload."""
        self._reply()

    @override
    def log_message(self, format: str, *args: object) -> None:
        """Keep the test output clean."""


@contextmanager
def serve(*replies: tuple[int, dict[str, str], object]) -> Generator[Service]:
    """Run the service while the block lasts."""
    service = Service(list(replies))
    thread = threading.Thread(target=service.serve_forever, daemon=True)
    thread.start()
    try:
        yield service
    finally:
        service.shutdown()
        service.server_close()
