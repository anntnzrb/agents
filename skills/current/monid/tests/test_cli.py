"""Exercise the Monid command against a local HTTP service."""

import json
import os
import subprocess
import sys
from collections import deque
from contextlib import suppress
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from socketserver import TCPServer
from threading import Thread
from time import sleep
from typing import TYPE_CHECKING, cast, final, override

import pytest

if TYPE_CHECKING:
    from collections.abc import Iterator

CLI = Path(__file__).resolve().parents[1] / "scripts" / "cli.py"
RUN_ID = "01M9BMSWK0JGZHX3QP7KHXKGA7"
KEY = "test-workspace-key"
RUN_KEY = "smoke-001"
USAGE_ERROR = 2
TIMEOUT_EXIT = 124


@final
class LoopbackServer(ThreadingHTTPServer):
    """Skip HTTPServer's reverse DNS lookup, which can stall for 35 seconds."""

    @override
    def server_bind(self) -> None:
        TCPServer.server_bind(self)
        self.server_name = "127.0.0.1"
        self.server_port = self.server_address[1]


class MonidFixture:
    """Record calls and serve queued JSON responses."""

    def __init__(self) -> None:
        """Initialize the fixture for an independent test."""
        self.calls: list[tuple[str, str, str | None, str | None, str]] = []
        self.responses: deque[tuple[int, str | dict[str, object]]] = deque()
        self.delays: deque[float] = deque()
        self.url: str = ""

    def invoke(
        self,
        *args: str,
        authenticated: bool = True,
        stdin: str | None = None,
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
            input=stdin,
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
            if fixture.delays:
                sleep(fixture.delays.popleft())
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            if status == HTTPStatus.TOO_MANY_REQUESTS:
                self.send_header("Retry-After", "0")
            if status == HTTPStatus.FOUND:
                self.send_header("Location", "/v1/redirected")
            self.end_headers()
            with suppress(OSError):
                _ = self.wfile.write(
                    (body if isinstance(body, str) else json.dumps(body)).encode()
                )

        @override
        def log_message(self, format: str, *_args: object) -> None:
            pass

    with LoopbackServer(("127.0.0.1", 0), Handler) as server:
        fixture.url = f"http://127.0.0.1:{server.server_port}"
        server_thread = Thread(
            target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True
        )
        server_thread.start()
        try:
            yield fixture
        finally:
            server.shutdown()
            server_thread.join(timeout=2)


def result_json(result: subprocess.CompletedProcess[str]) -> dict[str, object]:
    """Validate the protocol envelope independently of the upstream payload."""
    value = cast("dict[str, object]", json.loads(result.stdout))
    assert value["schema"] == "monid.cli/v1"
    assert value["exitCode"] == result.returncode
    assert value["ok"] is (result.returncode == 0)
    return value


def test_catalog_filters_without_credentials(monid: MonidFixture) -> None:
    """Public catalog forwards filters without disclosing the configured key."""
    monid.responses.append((200, {"items": [], "cursor": "next"}))
    result = monid.invoke("catalog", "cat videos", "--provider", "sft", "--free")
    assert result.returncode == 0, result.stderr
    assert result_json(result)["data"] == {"items": [], "cursor": "next"}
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
    assert result_json(result)["data"] == {"items": [], "cursor": "page-2"}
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
    assert result_json(result)["data"] == payload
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


def test_run_reads_stdin_and_generates_key(monid: MonidFixture) -> None:
    """A heredoc input and an omitted key still send an idempotent submission."""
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
    result = monid.invoke(
        "run",
        "tinyfish",
        "/free/search",
        "--input",
        "-",
        stdin='{"queryParams":{"query":"cats"}}\n',
    )
    assert result.returncode == 0, result.stderr
    assert result_json(result)["recovery"] is None
    [(_, _, _, key, body)] = monid.calls
    assert key
    assert json.loads(body)["input"] == {"queryParams": {"query": "cats"}}


def test_synchronous_submit_is_bounded_by_wait(monid: MonidFixture) -> None:
    """A synchronous run holds the POST, so --wait bounds it and the key replays."""
    monid.responses.append((200, {"runId": RUN_ID, "status": "COMPLETED"}))
    monid.delays.append(2.5)
    result = monid.invoke("run", "sft", "/free/x/post", "--wait", "1")
    assert result.returncode == TIMEOUT_EXIT
    response = result_json(result)
    assert response["errorCode"] == "wait_expired"
    key = monid.calls[0][3]
    assert response["recovery"] == {"action": "retry_same_key", "idempotencyKey": key}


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


@pytest.mark.parametrize(
    "payload", [{"status": "RUNNING"}, {"runId": "bad/id", "status": "RUNNING"}]
)
def test_active_run_requires_safe_run_id_even_without_wait(
    monid: MonidFixture, payload: dict[str, object]
) -> None:
    """An accepted active run without a usable ID cannot be resumed safely."""
    monid.responses.append((202, payload))
    result = monid.invoke("run", "sft", "/free/x/post", "--idempotency-key", RUN_KEY)
    assert result.returncode == 1
    assert result_json(result)["data"] == payload
    assert result_json(result)["errorCode"] == "invalid_response"
    assert len(monid.calls) == 1


def test_rate_limited_run_surfaces_retry_after_without_retry(
    monid: MonidFixture,
) -> None:
    """A 429 advertises manual retry timing without replaying the submission."""
    monid.responses.append((429, {"errorCode": "RATE_LIMITED"}))
    result = monid.invoke("run", "sft", "/free/x/post", "--idempotency-key", RUN_KEY)
    assert result.returncode == 1
    response = result_json(result)
    assert response["retryAfterSeconds"] == 0
    assert response["recovery"] == {
        "action": "retry_same_key",
        "idempotencyKey": RUN_KEY,
    }
    assert len(monid.calls) == 1


def test_rate_limited_run_id_uses_status_recovery_hint(monid: MonidFixture) -> None:
    """A rate-limited response with a run ID points to status, not resubmission."""
    monid.responses.append((429, {"runId": RUN_ID, "errorCode": "RATE_LIMITED"}))
    result = monid.invoke("run", "sft", "/free/x/post", "--idempotency-key", RUN_KEY)
    assert result.returncode == 1
    response = result_json(result)
    assert response["retryAfterSeconds"] == 0
    assert response["recovery"] == {"action": "status", "runId": RUN_ID}
    assert len(monid.calls) == 1


def test_poll_failure_keeps_run_id_available_without_resubmission(
    monid: MonidFixture,
) -> None:
    """A failed status request still leaves the accepted run ID to resume."""
    monid.responses.extend(
        ((202, {"runId": RUN_ID, "status": "READY"}), (503, {"error": "offline"}))
    )
    result = monid.invoke(
        "run", "sft", "/free/x/post", "--idempotency-key", RUN_KEY, "--wait", "5"
    )
    assert result.returncode == 1
    event = cast("object", json.loads(result.stderr))
    assert event == {"schema": "monid.cli/v1", "event": "run_accepted", "runId": RUN_ID}
    assert result_json(result)["recovery"] == {"action": "status", "runId": RUN_ID}
    assert result_json(result)["httpStatus"] == HTTPStatus.SERVICE_UNAVAILABLE
    assert result_json(result)["data"] == {"error": "offline"}
    assert [call[0] for call in monid.calls] == ["POST", "GET"]


def test_poll_request_timing_out_at_wait_deadline_returns_latest_response(
    monid: MonidFixture,
) -> None:
    """A status GET that exceeds --wait returns the accepted response and 124."""
    accepted: dict[str, object] = {"runId": RUN_ID, "status": "READY"}
    running: dict[str, object] = {"runId": RUN_ID, "status": "RUNNING"}
    monid.responses.extend(((202, accepted), (200, running)))
    monid.delays.extend((0, 1.2))
    result = monid.invoke(
        "run", "sft", "/free/x/post", "--idempotency-key", RUN_KEY, "--wait", "1"
    )
    assert result.returncode == TIMEOUT_EXIT, result.stderr
    assert result_json(result)["data"] == accepted
    assert result_json(result)["errorCode"] == "wait_expired"
    assert result_json(result)["recovery"] == {"action": "status", "runId": RUN_ID}
    assert [call[0] for call in monid.calls] == ["POST", "GET"]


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
    assert result_json(result)["data"] == payload
    assert len(monid.calls) == 1


@pytest.mark.parametrize("amount", ["-1", "1e-7", "NaN", "Infinity"])
def test_invalid_estimate_never_submits(monid: MonidFixture, amount: str) -> None:
    """Reject unusable USD estimates at the CLI boundary."""
    result = monid.invoke(
        "run", "sft", "/free/x/post", "--idempotency-key", RUN_KEY, "--max-cost", amount
    )
    assert result.returncode == USAGE_ERROR
    assert result_json(result)["errorCode"] == "usage_error"
    assert not monid.calls


def test_missing_credentials_never_submits(monid: MonidFixture) -> None:
    """Authenticated commands fail before sending traffic without a key."""
    result = monid.invoke("inspect", "sft", "/free/x/post", authenticated=False)
    assert result.returncode == USAGE_ERROR
    assert result_json(result)["errorCode"] == "missing_credentials"
    assert result_json(result)["data"] is None
    assert not result.stderr
    assert not monid.calls


def test_wait_timeout_keeps_pending_run(monid: MonidFixture) -> None:
    """Return the latest run at the deadline so it can be resumed."""
    pending: dict[str, object] = {"runId": RUN_ID, "status": "RUNNING"}
    monid.responses.append((200, pending))
    result = monid.invoke("status", RUN_ID, "--wait", "1")
    assert result.returncode == TIMEOUT_EXIT
    assert result_json(result)["data"] == pending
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
    assert result_json(result)["errorCode"] == "usage_error"
    assert not monid.calls


def test_help_is_json(monid: MonidFixture) -> None:
    """The help path uses the same result envelope."""
    result = monid.invoke("run", "--help", authenticated=False)
    assert result.returncode == 0
    data = result_json(result)["data"]
    assert isinstance(data, dict)
    assert "--idempotency-key" in str(cast("dict[str, object]", data).get("help"))
    assert not monid.calls


def test_non_json_response_is_machine_readable(monid: MonidFixture) -> None:
    """A gateway serving HTML still produces a classified JSON failure."""
    monid.responses.append((502, "<html>gateway error</html>"))
    result = monid.invoke("catalog")
    assert result.returncode == 1
    assert result_json(result)["errorCode"] == "invalid_response"
    assert result_json(result)["httpStatus"] == HTTPStatus.BAD_GATEWAY
    assert result_json(result)["data"] is None
    assert not result.stderr


def test_provider_json_preserves_exact_decimal(monid: MonidFixture) -> None:
    """Nesting the response in the envelope preserves upstream precision."""
    decimal_text = "0.12345678901234567890"
    monid.responses.append((200, '{"balance":' + decimal_text + "}"))
    result = monid.invoke("balance")
    assert result.returncode == 0
    assert decimal_text in result.stdout
    assert result_json(result)["data"] is not None


@pytest.mark.parametrize(
    ("route", "auth"),
    [("/public/v1/providers", None), ("/v1/resources", f"Bearer {KEY}")],
)
def test_get_forwards_query_and_scopes_auth(
    monid: MonidFixture, route: str, auth: str | None
) -> None:
    """Read the requested path and encode its opaque query parameter."""
    monid.responses.append((200, {"items": []}))
    result = monid.invoke("get", route, "--param", "cursor=a&b")
    assert result.returncode == 0
    assert result_json(result)["data"] == {"items": []}
    assert monid.calls == [("GET", f"{route}?cursor=a%26b", auth, None, "")]


@pytest.mark.parametrize(
    "route",
    [
        "https://outside.example/v1/resources",
        "//outside.example/v1/runs",
        "/v1/../outside",
        "/public/v1/%2e%2e/v1/resources",
        "/v1/runs?limit=1",
    ],
)
def test_get_rejects_non_api_path(monid: MonidFixture, route: str) -> None:
    """A malformed path cannot change the authenticated request target."""
    result = monid.invoke("get", route)
    assert result.returncode == USAGE_ERROR
    assert result_json(result)["errorCode"] == "usage_error"
    assert not monid.calls


def test_get_does_not_follow_download_redirect(monid: MonidFixture) -> None:
    """A signed download redirect does not forward the workspace session."""
    route = f"/v1/resources/{RUN_ID}/files/download-url"
    monid.responses.append((302, {}))
    result = monid.invoke(
        "get", route, "--param", "path=report.pdf", "--param", "redirect=true"
    )
    assert result.returncode == 1
    assert result_json(result)["httpStatus"] == HTTPStatus.FOUND
    assert monid.calls == [
        ("GET", f"{route}?path=report.pdf&redirect=true", f"Bearer {KEY}", None, "")
    ]


@pytest.mark.parametrize(
    ("command", "path"),
    [
        ("stop", f"/v1/runs/{RUN_ID}/stop"),
        ("release", f"/v1/resources/{RUN_ID}/release"),
    ],
)
def test_lifecycle_targets_exact_id(
    monid: MonidFixture, command: str, path: str
) -> None:
    """Send one POST to the explicit target and preserve the operation receipt."""
    monid.responses.append((202, {"message": "accepted"}))
    result = monid.invoke(command, RUN_ID)
    assert result.returncode == 0
    assert result_json(result)["httpStatus"] == HTTPStatus.ACCEPTED
    assert monid.calls == [("POST", path, f"Bearer {KEY}", None, "")]
