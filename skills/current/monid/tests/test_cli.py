"""Exercise the Monid command against a local HTTP service."""

import json
import os
import subprocess
import sys
from collections import deque
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from typing import TYPE_CHECKING, override

import pytest

if TYPE_CHECKING:
    from collections.abc import Iterator

CLI = Path(__file__).resolve().parents[1] / "scripts" / "cli.py"
RUN_ID = "01M9BMSWK0JGZHX3QP7KHXKGA7"
KEY = "test-workspace-key"
RUN_KEY = "smoke-001"
USAGE_ERROR = 2


class MonidFixture:
    """Record calls and serve queued JSON responses."""

    def __init__(self) -> None:
        """Initialize the fixture for an independent test."""
        self.calls: list[tuple[str, str, str | None, str | None, str]] = []
        self.responses: deque[tuple[int, dict[str, object]]] = deque()
        self.url: str = ""

    def invoke(
        self, *args: str, authenticated: bool = True
    ) -> subprocess.CompletedProcess[str]:
        """Run the actual CLI without inheriting workspace credentials."""
        env = {
            key: value for key, value in os.environ.items() if key != "MONID_API_KEY"
        }
        env["MONID_BASE_URL"] = self.url
        if authenticated:
            env["MONID_API_KEY"] = KEY
        return subprocess.run(
            [sys.executable, str(CLI), *args],
            env=env,
            text=True,
            capture_output=True,
            check=False,
            timeout=10,
        )


@pytest.fixture
def monid() -> Iterator[MonidFixture]:
    """Serve provider fixtures over HTTP on loopback."""
    fixture = MonidFixture()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self._reply()

        def do_POST(self) -> None:
            self._reply()

        def _reply(self) -> None:
            size = int(self.headers.get("Content-Length", "0"))
            fixture.calls.append(
                (
                    self.command,
                    self.path,
                    self.headers.get("Authorization"),
                    self.headers.get("Idempotency-Key"),
                    self.rfile.read(size).decode(),
                )
            )
            status, body = fixture.responses.popleft()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            if status == HTTPStatus.TOO_MANY_REQUESTS:
                self.send_header("Retry-After", "0")
            self.end_headers()
            _ = self.wfile.write(json.dumps(body).encode())

        @override
        def log_message(self, format: str, *_args: object) -> None:
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        fixture.url = f"http://127.0.0.1:{server.server_port}"
        server_thread = Thread(target=server.serve_forever, daemon=True)
        server_thread.start()
        try:
            yield fixture
        finally:
            server.shutdown()
            server_thread.join(timeout=2)


def test_catalog_filters_without_credentials(monid: MonidFixture) -> None:
    """Public catalog forwards filters without disclosing the configured key."""
    monid.responses.append((200, {"items": [], "cursor": "next"}))
    result = monid.invoke("catalog", "cat videos", "--provider", "sft", "--free")
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == {"items": [], "cursor": "next"}
    [(method, path, auth, _, _)] = monid.calls
    assert method == "GET"
    assert path.startswith("/public/v1/endpoints?")
    assert all(
        part in path
        for part in ("q=cat+videos", "provider=sft", "tags=free", "readonly=true")
    )
    assert auth is None


def test_catalog_forwards_response_cursor(monid: MonidFixture) -> None:
    """The catalog response's cursor can be passed to the next page."""
    monid.responses.append((200, {"items": [], "cursor": "page-2"}))
    result = monid.invoke("catalog", "video", "--cursor", "page-1")
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == {"items": [], "cursor": "page-2"}
    assert "cursor=page-1" in monid.calls[0][1]


def test_run_polls_existing_id_and_preserves_provider_output(
    monid: MonidFixture,
    tmp_path: Path,
) -> None:
    """A rate-limited poll resumes the accepted run without a second POST."""
    payload: dict[str, object] = {
        "runId": RUN_ID,
        "status": "COMPLETED",
        "output": {"text": "a result"},
        "providerResponse": {"httpStatus": 200},
        "cost": {"value": 0},
    }
    monid.responses.extend(
        (
            (202, {"runId": RUN_ID, "status": "READY"}),
            (429, {"errorCode": "RATE_LIMITED"}),
            (200, payload),
        )
    )
    input_path = tmp_path / "input.json"
    _ = input_path.write_text(
        '{"body":{"query":"cats"},"queryParams":{"limit":3}}', encoding="utf-8"
    )
    result = monid.invoke(
        "run",
        "sft",
        "/free/tiktok/search",
        "--input",
        str(input_path),
        "--idempotency-key",
        RUN_KEY,
        "--wait",
        "5",
    )
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == payload
    [(method, path, auth, idem, body), *polls] = monid.calls
    assert (method, path, auth, idem) == ("POST", "/v1/run", f"Bearer {KEY}", RUN_KEY)
    assert json.loads(body) == {
        "provider": "sft",
        "endpoint": "/free/tiktok/search",
        "maxCost": 0,
        "input": {"body": {"query": "cats"}, "queryParams": {"limit": 3}},
    }
    assert [(p[0], p[1], p[3]) for p in polls] == [
        ("GET", f"/v1/runs/{RUN_ID}", None),
        ("GET", f"/v1/runs/{RUN_ID}", None),
    ]


def test_idempotency_key_accepts_printable_ascii_contract(monid: MonidFixture) -> None:
    """Header keys can contain printable punctuation allowed by Monid."""
    monid.responses.append(
        (
            200,
            {
                "runId": RUN_ID,
                "status": "COMPLETED",
                "providerResponse": {"httpStatus": 200},
            },
        )
    )
    key = "wf_01JGXYZ:step-3"
    result = monid.invoke("run", "sft", "/free/x/post", "--idempotency-key", key)
    assert result.returncode == 0, result.stderr
    assert monid.calls[0][3] == key


def test_provider_error_keeps_run_id(monid: MonidFixture) -> None:
    """A completed provider failure remains machine-readable."""
    payload: dict[str, object] = {
        "runId": RUN_ID,
        "status": "COMPLETED",
        "providerResponse": {"httpStatus": 404},
    }
    monid.responses.append((404, payload))
    result = monid.invoke("run", "sft", "/free/x/post", "--idempotency-key", RUN_KEY)
    assert result.returncode == 1
    assert json.loads(result.stdout) == payload
    assert len(monid.calls) == 1


@pytest.mark.parametrize("amount", ["-1", "1e-7", "NaN", "Infinity"])
def test_invalid_estimate_never_submits(monid: MonidFixture, amount: str) -> None:
    """Reject unusable USD estimates at the CLI boundary."""
    result = monid.invoke(
        "run", "sft", "/free/x/post", "--idempotency-key", RUN_KEY, "--max-cost", amount
    )
    assert result.returncode == USAGE_ERROR
    assert not monid.calls


def test_missing_credentials_never_submits(monid: MonidFixture) -> None:
    """Authenticated commands fail before sending traffic without a key."""
    result = monid.invoke("inspect", "sft", "/free/x/post", authenticated=False)
    assert result.returncode == USAGE_ERROR
    assert "MONID_API_KEY" in result.stderr
    assert not monid.calls


def test_wait_timeout_keeps_pending_run(monid: MonidFixture) -> None:
    """Return the latest run at the deadline so it can be resumed."""
    pending: dict[str, object] = {"runId": RUN_ID, "status": "RUNNING"}
    monid.responses.append((200, pending))
    result = monid.invoke("status", RUN_ID, "--wait", "1")
    timeout_exit = 124
    assert result.returncode == timeout_exit
    assert json.loads(result.stdout) == pending
    assert len(monid.calls) == 1


@pytest.mark.parametrize(
    "payload", ['{"query":"cats"}', '{"body":[]}', '{"body":{"limit":NaN}}']
)
def test_invalid_input_never_submits(
    monid: MonidFixture, tmp_path: Path, payload: str
) -> None:
    """Reject malformed composite input before charging a wallet."""
    input_path = tmp_path / "input.json"
    _ = input_path.write_text(payload, encoding="utf-8")
    result = monid.invoke(
        "run",
        "sft",
        "/free/tiktok/search",
        "--input",
        str(input_path),
        "--idempotency-key",
        RUN_KEY,
    )
    assert result.returncode == USAGE_ERROR
    assert not monid.calls
