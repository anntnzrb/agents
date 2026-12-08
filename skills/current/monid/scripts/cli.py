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
from pathlib import Path
from time import monotonic, sleep
from typing import cast
from urllib.parse import urlencode, urlsplit

import httpx2

BASE_URL = "https://api.monid.ai"
ACTIVE = ("READY", "RUNNING", "STOPPING")
REQUEST_TIMEOUT = 30
type JsonObject = dict[str, object]


class UsageError(ValueError):
    """Invalid arguments, credentials, or configuration."""


class ApiError(Exception):
    """Invalid or unavailable API response."""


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
    input: Path | None = None
    max_cost: str = "0"
    idempotency_key: str = ""
    tag: str | None = None
    run_id: str = ""
    wait: int = 0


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
    if (amount := int(value)) < 1:
        raise argparse.ArgumentTypeError("expected a positive integer")
    return amount


def budget(value: str) -> str:
    """Validate exact USD decimal syntax accepted by Monid."""
    if not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.[0-9]{1,6})?", value):
        raise argparse.ArgumentTypeError(
            "expected nonnegative USD with up to six decimals"
        )
    return value


def identifier(value: str) -> str:
    """Keep run IDs safe in HTTP path segments."""
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", value):
        raise argparse.ArgumentTypeError(
            "expected a run ID with 1 to 128 letters, digits, '-' or '_'"
        )
    return value


def idempotency_key(value: str) -> str:
    """Validate the printable ASCII idempotency-key header contract."""
    if not re.fullmatch(r"[\x20-\x7E]{1,255}", value):
        raise argparse.ArgumentTypeError("expected 1 to 255 printable ASCII characters")
    return value


def parse_args() -> Args:
    """Define the supported catalog and wallet operations."""
    parser = argparse.ArgumentParser(description=__doc__)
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
    for wait_command in (run, status):
        _ = wait_command.add_argument(
            "--wait", type=positive, default=0, metavar="SECONDS"
        )
    _ = run.add_argument(
        "--input", type=Path, help="JSON file with body, queryParams or pathParams"
    )
    _ = run.add_argument(
        "--max-cost", type=budget, default="0", help="USD estimate ceiling (default: 0)"
    )
    _ = run.add_argument("--idempotency-key", type=idempotency_key, required=True)
    _ = run.add_argument("--tag")
    _ = status.add_argument("run_id", type=identifier)
    runs = commands.add_parser("runs", help="list workspace runs")
    _ = runs.add_argument("--limit", type=positive, default=5)
    _ = runs.add_argument("--cursor")
    _ = runs.add_argument("--tag")
    _ = commands.add_parser("whoami", help="show the credential's workspace")
    _ = commands.add_parser("balance", help="show the workspace balance")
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
            raise ApiError(
                f"HTTP {response.status_code}: expected a JSON object"
            ) from exc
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
            raw = args.input.read_text(encoding="utf-8").strip()
            data = parse_object(raw)
        except (OSError, TypeError, ValueError) as exc:
            raise UsageError(f"invalid input JSON file: {exc}") from exc
        if data.keys() - {"body", "queryParams", "pathParams"}:
            raise UsageError("input accepts only body, queryParams and pathParams")
        if any(not isinstance(section, dict) for section in data.values()):
            raise UsageError("body, queryParams and pathParams must be JSON objects")
        parts.extend((',"input":', raw))
    return "".join(parts) + "}"


def retry_delay(value: str | None) -> float:
    """Read Retry-After seconds or an HTTP date."""
    if value is None:
        return 1
    try:
        if value.isascii() and value.isdecimal():
            return float(value)
        date = parsedate_to_datetime(value)
        return max(
            0,
            (
                date.replace(tzinfo=date.tzinfo or UTC) - datetime.now(UTC)
            ).total_seconds(),
        )
    except ValueError, OverflowError:
        return 1


def emit(reply: Reply) -> None:
    """Write the response independently of the HTTP or provider outcome."""
    print(reply.raw)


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


def poll_request(
    client: httpx2.Client,
    run_id: str,
    timeout: float,
    *,
    timeout_is_wait_deadline: bool,
    last: Reply | None,
) -> Reply | None:
    """Get one status response, converting a wait-limited timeout to expiry."""
    try:
        return request(client, f"/v1/runs/{run_id}", timeout=timeout)
    except httpx2.TimeoutException:
        if last is not None:
            emit(last)
        if timeout_is_wait_deadline:
            print(f"Wait expired. Resume with status {run_id}.", file=sys.stderr)
            return None
        print(f"Status unavailable. Resume with status {run_id}.", file=sys.stderr)
        raise
    except httpx2.RequestError, ApiError:
        if last is not None:
            emit(last)
        print(f"Status unavailable. Resume with status {run_id}.", file=sys.stderr)
        raise


def poll(
    client: httpx2.Client,
    run_id: str,
    seconds: int,
    *,
    initial: Reply | None = None,
) -> int:
    """Read a run, optionally waiting without submitting it again."""
    deadline = monotonic() + seconds
    last = initial
    while True:
        remaining = deadline - monotonic()
        if seconds and remaining <= 0:
            if last is not None:
                emit(last)
            print(f"Wait expired. Resume with status {run_id}.", file=sys.stderr)
            return 124
        timeout = min(REQUEST_TIMEOUT, remaining) if seconds else REQUEST_TIMEOUT
        timeout_is_wait_deadline = bool(seconds and remaining <= REQUEST_TIMEOUT)
        reply = poll_request(
            client,
            run_id,
            timeout,
            timeout_is_wait_deadline=timeout_is_wait_deadline,
            last=last,
        )
        if reply is None:
            return 124
        if reply.status != HTTPStatus.TOO_MANY_REQUESTS:
            last = reply
        if not seconds or (
            reply.status != HTTPStatus.TOO_MANY_REQUESTS
            and (not reply.ok or reply.body.get("status") not in ACTIVE)
        ):
            emit(reply)
            return result_code(reply)
        sleep(min(retry_delay(reply.retry_after), max(0, deadline - monotonic())))


def submit(client: httpx2.Client, args: Args) -> int:
    """Submit once. The caller owns the key across invocations."""
    content = run_content(args)
    try:
        reply = request(
            client,
            "/v1/run",
            content=content,
            key=args.idempotency_key,
        )
    except httpx2.RequestError, ApiError:
        print(
            "If submission is uncertain, resend the same request and key.",
            file=sys.stderr,
        )
        raise
    if reply.ok and reply.body.get("status") in ACTIVE:
        match reply.body.get("runId"):
            case str(run_id) if re.fullmatch(r"[A-Za-z0-9_-]{1,128}", run_id):
                if args.wait:
                    print(
                        f"Accepted run {run_id}. Resume with status {run_id}.",
                        file=sys.stderr,
                    )
                    return poll(client, run_id, args.wait, initial=reply)
            case _:
                emit(reply)
                raise ApiError("accepted run response lacks a valid run ID")
    emit(reply)
    if reply.status == HTTPStatus.TOO_MANY_REQUESTS and reply.retry_after is not None:
        retry_message = f"Rate limited. Retry-After: {reply.retry_after}."
        match reply.body.get("runId"):
            case str(run_id) if re.fullmatch(r"[A-Za-z0-9_-]{1,128}", run_id):
                retry_message += f" Resume with status {run_id}."
            case _:
                retry_message += (
                    " If retrying manually, reuse the same --idempotency-key."
                )
        print(retry_message, file=sys.stderr)
    return result_code(reply)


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
        case "whoami":
            reply = request(client, "/v1/auth/whoami")
        case "balance":
            reply = request(client, "/v1/wallet/balance")
        case _:
            raise UsageError(f"unknown command: {args.command}")
    emit(reply)
    return int(not reply.ok)


def main() -> int:
    """Read configuration and map process exit codes."""
    args = parse_args()
    try:
        origin = api_origin()
        headers = {"Accept": "application/json", "Content-Type": "application/json"}
        if args.command != "catalog":
            key = os.environ.get("MONID_API_KEY", "").strip()
            if not key:
                raise UsageError("set MONID_API_KEY in the environment")
            if not re.fullmatch(r"[!-~]+", key):
                raise UsageError("MONID_API_KEY must be a single printable token")
            headers["Authorization"] = f"Bearer {key}"
        with httpx2.Client(
            base_url=origin, headers=headers, follow_redirects=False
        ) as client:
            return dispatch(client, args)
    except UsageError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    except (httpx2.RequestError, ApiError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
