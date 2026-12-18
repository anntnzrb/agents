# /// script
# requires-python = ">=3.14"
# dependencies = ["httpx2>=2.13.1,<3"]
# ///
"""Call the Monid catalog and workspace API."""

import argparse
import json
import os
import re
import sys
from dataclasses import dataclass
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from http import HTTPStatus
from math import isfinite
from pathlib import Path
from time import monotonic, sleep
from typing import TYPE_CHECKING, Literal, Never, TypedDict, cast, override
from urllib.parse import urlencode, urlsplit
from uuid import uuid4

import httpx2

if TYPE_CHECKING:
    from _typeshed import SupportsWrite

SCHEMA = "monid.cli/v1"
BASE_URL = "https://api.monid.ai"
ACTIVE = ("READY", "RUNNING", "STOPPING")
REQUEST_TIMEOUT = 30
# Synchronous runs hold the submit request open until the provider answers, so
# the default leaves room for a multi-URL fetch while staying under common
# agent shell timeouts.
RUN_WAIT = 90
type JsonObject = dict[str, object]


@dataclass(frozen=True, slots=True, kw_only=True)
class Error:
    """Machine classification and optional details for a failed command."""

    code: str
    message: str | None = None
    http_status: int | None = None


class StatusRecovery(TypedDict):
    """Recovery through the known run ID."""

    action: Literal["status"]
    runId: str


class RetryRecovery(TypedDict):
    """Recovery by repeating the original submission with its key."""

    action: Literal["retry_same_key"]
    idempotencyKey: str


type Recovery = StatusRecovery | RetryRecovery


class UsageError(ValueError):
    """Invalid arguments, credentials, or configuration."""


class MissingCredentialsError(UsageError):
    """Workspace credentials are unavailable."""


class ApiError(Exception):
    """Invalid or unavailable API response."""

    def __init__(self, http_status: int) -> None:
        """Retain the HTTP status when a response has no usable body."""
        super().__init__("expected a JSON object")
        self.http_status: int = http_status


class Parser(argparse.ArgumentParser):
    """Render argparse outcomes using the CLI protocol."""

    @override
    def error(self, message: str) -> Never:
        raise UsageError(message)

    @override
    def print_help(self, file: SupportsWrite[str] | None = None) -> None:
        if file is None:
            _ = emit(0, data={"help": self.format_help()})
        else:
            super().print_help(file)


class Args(argparse.Namespace):
    """Fields supplied by the selected argument parser."""

    command: str = ""
    query: str | None = None
    provider: str | None = None
    category: str | None = None
    limit: int = 5
    cursor: str | None = None
    free: bool = False
    include_actions: bool = False
    endpoint: str = ""
    input: str | None = None
    max_cost: str = "0"
    idempotency_key: str | None = None
    tag: str | None = None
    run_id: str = ""
    wait: int = 0
    route: str = ""
    params: list[tuple[str, str]] | None = None
    resource_id: str = ""


@dataclass(frozen=True, slots=True)
class Reply:
    """HTTP status and original JSON returned by the API."""

    status: int
    raw: str
    body: JsonObject
    retry_after: str | None

    @property
    def ok(self) -> bool:
        """Return whether the server returned a 2xx status."""
        return HTTPStatus.OK <= self.status < HTTPStatus.MULTIPLE_CHOICES


def positive(value: str) -> int:
    """Parse a positive integer."""
    amount = int(value)
    if not 1 <= amount <= sys.maxsize:
        raise argparse.ArgumentTypeError("expected a positive machine-sized integer")
    return amount


def budget(value: str) -> str:
    """Validate exact USD decimal syntax accepted by Monid."""
    if not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.[0-9]{1,6})?", value):
        raise argparse.ArgumentTypeError(
            "expected nonnegative USD with up to six decimals"
        )
    return value


def identifier(value: str) -> str:
    """Keep target IDs safe in HTTP path segments."""
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", value):
        raise argparse.ArgumentTypeError(
            "expected an ID with 1 to 128 letters, digits, '-' or '_'"
        )
    return value


def idempotency_key(value: str) -> str:
    """Validate the printable ASCII idempotency-key header contract."""
    if not re.fullmatch(r"[\x20-\x7E]{1,255}", value):
        raise argparse.ArgumentTypeError("expected 1 to 255 printable ASCII characters")
    return value


def api_path(value: str) -> str:
    """Accept only a path on the configured Monid API origin."""
    if not re.fullmatch(r"/(?:public/)?v1(?:/[A-Za-z0-9_.~-]+)+", value) or any(
        part in (".", "..") for part in value.split("/")
    ):
        raise argparse.ArgumentTypeError("expected a /v1/ or /public/v1/ API path")
    return value


def query_parameter(value: str) -> tuple[str, str]:
    """Parse a query parameter without interpreting its value."""
    key, separator, item = value.partition("=")
    if not separator or not key:
        raise argparse.ArgumentTypeError("expected NAME=VALUE")
    return key, item


def parse_args() -> Args:
    """Define the supported catalog and wallet operations."""
    parser = Parser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    catalog = commands.add_parser("catalog", help="search the public catalog")
    discover = commands.add_parser("discover", help="rank endpoints by meaning")
    _ = catalog.add_argument("query", nargs="?")
    _ = catalog.add_argument("--provider")
    _ = catalog.add_argument("--cursor")
    _ = discover.add_argument("query")
    for search in (catalog, discover):
        _ = search.add_argument("--category")
        _ = search.add_argument("--limit", type=positive, default=5)
        _ = search.add_argument("--free", action="store_true")
        _ = search.add_argument("--include-actions", action="store_true")

    inspect = commands.add_parser("inspect", help="read the live schema and price")
    run = commands.add_parser("run", help="submit one idempotent provider run")
    status = commands.add_parser("status", help="read an existing run")
    for endpoint_command in (inspect, run):
        _ = endpoint_command.add_argument("provider")
        _ = endpoint_command.add_argument("endpoint")
    _ = run.add_argument(
        "--wait",
        type=positive,
        default=RUN_WAIT,
        metavar="SECONDS",
        help=f"deadline for the run, including the submit (default: {RUN_WAIT})",
    )
    _ = status.add_argument("--wait", type=positive, default=0, metavar="SECONDS")
    _ = run.add_argument(
        "--input", help="JSON file with body, queryParams or pathParams; - for stdin"
    )
    _ = run.add_argument(
        "--max-cost", type=budget, default="0", help="USD estimate ceiling (default: 0)"
    )
    _ = run.add_argument(
        "--idempotency-key",
        type=idempotency_key,
        help="reuse only to replay the same request (default: a new UUID)",
    )
    _ = run.add_argument("--tag")
    _ = status.add_argument("run_id", type=identifier)
    runs = commands.add_parser("runs", help="list workspace runs")
    _ = runs.add_argument("--limit", type=positive, default=5)
    _ = runs.add_argument("--cursor")
    _ = runs.add_argument("--tag")
    _ = commands.add_parser("whoami", help="show the credential's workspace")
    _ = commands.add_parser("balance", help="show the workspace balance")
    get = commands.add_parser("get", help="read a documented Monid API path as JSON")
    _ = get.add_argument("route", type=api_path)
    _ = get.add_argument(
        "--param", dest="params", type=query_parameter, action="append", default=[]
    )
    stop = commands.add_parser("stop", help="request cancellation of a run")
    _ = stop.add_argument("run_id", type=identifier)
    release = commands.add_parser(
        "release", help="request release of a workspace resource"
    )
    _ = release.add_argument("resource_id", type=identifier)
    args = Args()
    _ = parser.parse_args(namespace=args)
    return args


def parse_object(raw: str) -> JsonObject:
    """Decode an open JSON object with string keys."""
    value = cast("object", json.loads(raw, parse_constant=reject_non_json))
    if not isinstance(value, dict):
        raise TypeError("expected a JSON object")
    return cast("JsonObject", value)


def reject_non_json(token: str) -> None:
    """Reject non-JSON number literals accepted by the stdlib decoder."""
    raise ValueError(f"invalid JSON number: {token}")


def api_origin() -> str:
    """Use production or an explicitly selected loopback fixture."""
    origin = os.environ.get("MONID_BASE_URL", BASE_URL).rstrip("/")
    if origin == BASE_URL:
        return origin
    try:
        address = urlsplit(origin)
        port = address.port
    except ValueError as exc:
        raise UsageError("MONID_BASE_URL is not a valid origin") from exc
    if (
        address.scheme in ("http", "https")
        and address.hostname in ("127.0.0.1", "::1", "localhost")
        and port != 0
        and not any(
            (
                address.path,
                address.query,
                address.fragment,
            )
        )
        and address.username is None
        and address.password is None
    ):
        return origin
    raise UsageError("MONID_BASE_URL must be the Monid API origin or a loopback origin")


def request(
    client: httpx2.Client,
    route: str,
    *,
    content: str | None = None,
    key: str | None = None,
    timeout: float = REQUEST_TIMEOUT,
) -> Reply:
    """Send one request without automatic redirects or retries."""
    headers = {"Idempotency-Key": key} if key else None
    response = client.request(
        "GET" if content is None else "POST",
        route,
        content=content,
        headers=headers,
        timeout=timeout,
    )
    raw = response.text
    body: JsonObject
    try:
        body = parse_object(raw)
    except (TypeError, ValueError) as exc:
        if response.status_code != HTTPStatus.TOO_MANY_REQUESTS:
            raise ApiError(response.status_code) from exc
        raw = '{"errorCode":"RATE_LIMITED"}'
        body = {"errorCode": "RATE_LIMITED"}
    return Reply(response.status_code, raw, body, response.headers.get("Retry-After"))


def run_content(args: Args) -> str:
    """Build a composite run request and preserve exact input numbers."""
    target: JsonObject = {"provider": args.provider, "endpoint": args.endpoint}
    if args.tag is not None:
        target["tag"] = args.tag
    parts = [json.dumps(target)[:-1], f',"maxCost":{args.max_cost}']
    if args.input is not None:
        try:
            raw = (
                sys.stdin.read()
                if args.input == "-"
                else Path(args.input).read_text(encoding="utf-8")
            ).strip()
            data = parse_object(raw)
        except (OSError, TypeError, ValueError) as exc:
            raise UsageError(f"invalid input JSON file: {exc}") from exc
        if data.keys() - {"body", "queryParams", "pathParams"}:
            raise UsageError("input accepts only body, queryParams and pathParams")
        if any(not isinstance(section, dict) for section in data.values()):
            raise UsageError("body, queryParams and pathParams must be JSON objects")
        parts.extend((',"input":', raw))
    return "".join(parts) + "}"


def retry_after_seconds(value: str | None) -> float | None:
    """Decode Retry-After seconds or an HTTP date."""
    if value is None:
        return None
    try:
        if value.isascii() and value.isdecimal():
            seconds = float(value)
            return seconds if isfinite(seconds) else None
        date = parsedate_to_datetime(value)
        return max(
            0.0,
            (
                date.replace(tzinfo=date.tzinfo or UTC) - datetime.now(UTC)
            ).total_seconds(),
        )
    except ValueError, OverflowError:
        return None


def emit(
    exit_code: int,
    reply: Reply | None = None,
    *,
    error: Error | None = None,
    recovery: Recovery | None = None,
    data: JsonObject | None = None,
) -> int:
    """Emit one result while preserving provider JSON numbers exactly."""
    envelope: JsonObject = {
        "schema": SCHEMA,
        "ok": exit_code == 0,
        "exitCode": exit_code,
        "errorCode": error.code if error else None,
        "message": error.message if error else None,
        "httpStatus": error.http_status
        if error and error.http_status
        else (reply.status if reply else None),
        "retryAfterSeconds": retry_after_seconds(reply.retry_after) if reply else None,
        "recovery": recovery,
    }
    # Keep the validated upstream JSON verbatim so decimal values never round-trip
    # through Python's float encoder.
    payload = reply.raw if reply else json.dumps(data, ensure_ascii=True)
    print(f'{json.dumps(envelope)[:-1]},"data":{payload}}}')
    return exit_code


def result_code(reply: Reply) -> int:
    """Distinguish provider failure from a completed successful request."""
    if not reply.ok:
        return 1
    state = reply.body.get("status")
    if state in ACTIVE:
        return 0
    match reply.body.get("providerResponse"):
        case {"httpStatus": int(code)} if (
            state == "COMPLETED" and HTTPStatus.OK <= code < HTTPStatus.MULTIPLE_CHOICES
        ):
            return 0
        case _:
            return 1


def run_reply(reply: Reply, run_id: str | None, key: str | None = None) -> int:
    """Report a run response and the structured recovery action, if needed."""
    active = reply.body.get("status") in ACTIVE
    if reply.ok and active and run_id is None:
        return emit(
            1,
            reply,
            error=Error(
                code="invalid_response", message="active run lacks a valid run ID"
            ),
        )
    code = result_code(reply)
    recovery: Recovery | None = None
    if run_id is not None and (active or not reply.ok):
        recovery = {"action": "status", "runId": run_id}
    elif key is not None and (
        reply.status == HTTPStatus.TOO_MANY_REQUESTS
        or (
            reply.status == HTTPStatus.CONFLICT
            and reply.body.get("errorCode") == "IDEMPOTENCY_KEY_IN_USE"
        )
    ):
        recovery = {"action": "retry_same_key", "idempotencyKey": key}
    error = None
    if code:
        error = Error(code="http_error" if not reply.ok else "run_failed")
    return emit(code, reply, error=error, recovery=recovery)


def interrupted_reply(
    exc: Exception | KeyboardInterrupt,
    *,
    recovery: Recovery | None = None,
    last: Reply | None = None,
) -> int:
    """Report interruption or transport failure with a retry target."""
    if isinstance(exc, KeyboardInterrupt):
        return emit(130, last, error=Error(code="interrupted"), recovery=recovery)
    error = (
        Error(code="invalid_response", message=str(exc), http_status=exc.http_status)
        if isinstance(exc, ApiError)
        else Error(code="transport_error", message=str(exc))
    )
    return emit(1, last, error=error, recovery=recovery)


def poll(
    client: httpx2.Client,
    run_id: str,
    seconds: float,
    *,
    initial: Reply | None = None,
) -> int:
    """Read a run and retain its recovery target across wait failures."""
    deadline = monotonic() + seconds
    remaining: float = seconds
    last = initial
    recovery: StatusRecovery = {"action": "status", "runId": run_id}
    try:
        while True:
            remaining = deadline - monotonic()
            if seconds and remaining <= 0:
                break
            timeout = min(REQUEST_TIMEOUT, remaining) if seconds else REQUEST_TIMEOUT
            reply = request(client, f"/v1/runs/{run_id}", timeout=timeout)
            if not seconds or reply.status != HTTPStatus.TOO_MANY_REQUESTS:
                if (
                    not seconds
                    or not reply.ok
                    or reply.body.get("status") not in ACTIVE
                ):
                    return run_reply(reply, run_id)
                last = reply
            delay = retry_after_seconds(reply.retry_after)
            sleep(min(1 if delay is None else delay, max(0, deadline - monotonic())))
    except (httpx2.RequestError, ApiError, KeyboardInterrupt) as exc:
        if not (
            isinstance(exc, httpx2.TimeoutException)
            and seconds
            and remaining <= REQUEST_TIMEOUT
        ):
            return interrupted_reply(exc, recovery=recovery, last=last)
    return emit(124, last, error=Error(code="wait_expired"), recovery=recovery)


def submit(client: httpx2.Client, args: Args) -> int:
    """Submit once within the wait deadline and emit the accepted ID before polling."""
    content = run_content(args)
    key = args.idempotency_key or str(uuid4())
    retry: RetryRecovery = {"action": "retry_same_key", "idempotencyKey": key}
    deadline = monotonic() + args.wait
    try:
        reply = request(client, "/v1/run", content=content, key=key, timeout=args.wait)
    except httpx2.TimeoutException:
        # A synchronous run can still finish; repeating the key returns its result.
        return emit(124, error=Error(code="wait_expired"), recovery=retry)
    except (httpx2.RequestError, ApiError, KeyboardInterrupt) as exc:
        return interrupted_reply(exc, recovery=retry)
    run_id = reply.body.get("runId")
    if not isinstance(run_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", run_id):
        run_id = None
    if reply.ok and reply.body.get("status") in ACTIVE and run_id is not None:
        event = {"schema": SCHEMA, "event": "run_accepted", "runId": run_id}
        print(json.dumps(event), file=sys.stderr, flush=True)
        remaining = max(deadline - monotonic(), 0.001)
        return poll(client, run_id, remaining, initial=reply)
    return run_reply(reply, run_id, key)


def query_route(route: str, **values: str | None) -> str:
    """Encode supplied HTTP query parameters."""
    params = {key: value for key, value in values.items() if value is not None}
    return f"{route}?{urlencode(params)}"


def discover_content(args: Args) -> str:
    """Map discovery filters to the semantic search body."""
    data: JsonObject = {"q": args.query, "limit": args.limit}
    if args.category is not None:
        data["category"] = args.category
    if args.free:
        data["tags"] = ["free"]
    if not args.include_actions:
        data["readonly"] = True
    return json.dumps(data)


def dispatch(client: httpx2.Client, args: Args) -> int:
    """Map the public command to the documented API call."""
    match args.command:
        case "catalog":
            reply = request(
                client,
                query_route(
                    "/public/v1/endpoints",
                    q=args.query,
                    provider=args.provider,
                    category=args.category,
                    limit=str(args.limit),
                    cursor=args.cursor,
                    tags="free" if args.free else None,
                    readonly=None if args.include_actions else "true",
                ),
            )
        case "discover":
            reply = request(
                client, "/v1/discover/endpoints", content=discover_content(args)
            )
        case "inspect":
            reply = request(
                client,
                "/v1/inspect",
                content=json.dumps(
                    {"provider": args.provider, "endpoint": args.endpoint}
                ),
            )
        case "run":
            return submit(client, args)
        case "status":
            return poll(client, args.run_id, args.wait)
        case "runs":
            reply = request(
                client,
                query_route(
                    "/v1/runs",
                    limit=str(args.limit),
                    cursor=args.cursor,
                    tag=args.tag,
                ),
            )
        case "whoami" | "balance":
            paths = {"whoami": "/v1/auth/whoami", "balance": "/v1/wallet/balance"}
            reply = request(client, paths[args.command])
        case "get":
            route = f"{args.route}?{urlencode(args.params or [])}"
            reply = request(client, route)
        case "stop" | "release":
            paths = {
                "stop": f"/v1/runs/{args.run_id}/stop",
                "release": f"/v1/resources/{args.resource_id}/release",
            }
            reply = request(client, paths[args.command], content="")
        case _:
            raise UsageError(f"unknown command: {args.command}")
    return (
        emit(0, reply) if reply.ok else emit(1, reply, error=Error(code="http_error"))
    )


def main() -> int:
    """Read configuration and map process exit codes."""
    try:
        args = parse_args()
        origin = api_origin()
        headers = {"Accept": "application/json", "Content-Type": "application/json"}
        public = args.command == "catalog" or (
            args.command == "get" and args.route.startswith("/public/v1/")
        )
        if not public:
            key = os.environ.get("MONID_API_KEY", "").strip()
            if not key:
                raise MissingCredentialsError("set MONID_API_KEY in the environment")
            if not re.fullmatch(r"[!-~]+", key):
                raise UsageError("MONID_API_KEY must be a single printable token")
            headers["Authorization"] = f"Bearer {key}"
        with httpx2.Client(
            base_url=origin, headers=headers, follow_redirects=False
        ) as client:
            return dispatch(client, args)
    except MissingCredentialsError as exc:
        return emit(2, error=Error(code="missing_credentials", message=str(exc)))
    except UsageError as exc:
        return emit(2, error=Error(code="usage_error", message=str(exc)))
    except (httpx2.RequestError, ApiError, KeyboardInterrupt) as exc:
        return interrupted_reply(exc)


if __name__ == "__main__":
    raise SystemExit(main())
