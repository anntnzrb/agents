"""OpenAI-compatible model client with an explicit transport ladder."""

import json
import ssl
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Generator
from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass
from typing import Final, TypeIs

from autommit.errors import AutommitError
from autommit.proposal import (
    MAX_CONCERN_LENGTH,
    MAX_DETAIL_LENGTH,
    MAX_PATH_LENGTH,
    MAX_RATIONALE_LENGTH,
    MAX_SUBJECT_LENGTH,
    normalize_atomicity_decision,
    normalize_proposal,
)

_json_loads: Callable[..., object] = json.loads
_urlopen: Callable[..., AbstractContextManager[object]] = urllib.request.urlopen


def _is_dict(val: object) -> TypeIs[dict[str, object]]:
    return isinstance(val, dict)


def _is_list(val: object) -> TypeIs[list[object]]:
    return isinstance(val, list)


USER_AGENT: Final[str] = "autommit/1.0"
MAX_ATTEMPTS: Final[int] = 3
BACKOFF_SECONDS: Final[float] = 1.5
HEARTBEAT_SECONDS: Final[float] = 30.0
RETRYABLE_STATUSES: Final[frozenset[int]] = frozenset({429, 500, 502, 503, 504})
UNSUPPORTED_RUNG_STATUSES: Final[frozenset[int]] = frozenset({400, 422})
# out of quota or credits on this model; another model may still answer
QUOTA_STATUSES: Final[frozenset[int]] = frozenset({402, 429, 503})
QUOTA_ERROR_CODES: Final[frozenset[str]] = frozenset(
    {
        "insufficient_quota",
        "insufficient_credits",
        "model_cooldown",
        "usage_limit_reached",
    }
)
OK_STATUS: Final[int] = 200

PLAN_TOOL_NAME: Final[str] = "submit_plan"
CRITIC_TOOL_NAME: Final[str] = "submit_atomicity_decision"

KNOWN_CA_LOCATIONS: Final[tuple[str, ...]] = (
    "/etc/ssl/certs/ca-certificates.crt",
    "/etc/pki/tls/certs/ca-bundle.crt",
    "/etc/ssl/ca-bundle.pem",
    "/etc/ssl/cert.pem",
)

_SELECTOR_SCHEMA: Final[dict[str, object]] = {
    "anyOf": [
        {"type": "string", "enum": ["all"]},
        {"type": "array", "minItems": 1, "items": {"type": "integer", "minimum": 1}},
        {
            "type": "object",
            "additionalProperties": False,
            "required": ["type", "indices"],
            "properties": {
                "type": {"type": "string", "enum": ["indices"]},
                "indices": {
                    "type": "array",
                    "minItems": 1,
                    "items": {"type": "integer", "minimum": 1},
                },
            },
        },
        {
            "type": "object",
            "additionalProperties": False,
            "required": ["type", "start", "end"],
            "properties": {
                "type": {"type": "string", "enum": ["lines"]},
                "start": {"type": "integer", "minimum": 1},
                "end": {"type": "integer", "minimum": 1},
            },
        },
    ]
}

_CHANGE_SCHEMA: Final[dict[str, object]] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["path", "hunks"],
    "properties": {
        "path": {"type": "string", "maxLength": MAX_PATH_LENGTH},
        "hunks": _SELECTOR_SCHEMA,
    },
}

PLAN_JSON_SCHEMA: Final[dict[str, object]] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["commits"],
    "properties": {
        "commits": {
            "type": "array",
            "minItems": 1,
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["summary", "details", "dependencies", "changes"],
                "properties": {
                    "summary": {"type": "string", "maxLength": MAX_SUBJECT_LENGTH},
                    "details": {
                        "type": "array",
                        "items": {
                            "type": "string",
                            "maxLength": MAX_DETAIL_LENGTH,
                        },
                    },
                    "dependencies": {
                        "type": "array",
                        "items": {"type": "integer", "minimum": 0},
                    },
                    "changes": {
                        "type": "array",
                        "minItems": 1,
                        "items": _CHANGE_SCHEMA,
                    },
                },
            },
        }
    },
}

CRITIC_JSON_SCHEMA: Final[dict[str, object]] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["decision", "concerns", "rationale"],
    "properties": {
        "decision": {"type": "string", "enum": ["accept", "split"]},
        "concerns": {
            "type": "array",
            "items": {"type": "string", "maxLength": MAX_CONCERN_LENGTH},
        },
        "rationale": {"type": "string", "maxLength": MAX_RATIONALE_LENGTH},
    },
}


@dataclass(frozen=True, slots=True)
class ModelRequest:
    """One logical model call against an OpenAI-compatible endpoint."""

    model: str
    base_url: str
    api_key: str | None
    timeout: float
    system: str
    user: str
    reasoning_effort: str | None = None
    label: str = "Model call"
    notify: Callable[[str], None] | None = None
    fallback_models: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class HttpResponse:
    """Transport-level response used by the ladder."""

    status: int
    body: dict[str, object]


@dataclass(frozen=True, slots=True)
class _Rung:
    """One transport attempt shape for the same logical call."""

    name: str
    decorate: Callable[[dict[str, object]], dict[str, object]]
    extract: Callable[[dict[str, object]], str]


def _create_secure_ssl_context() -> ssl.SSLContext:
    """Create an SSL context with resilient CA bundle resolution."""
    context = ssl.create_default_context()
    for ca_path in KNOWN_CA_LOCATIONS:
        try:
            context.load_verify_locations(ca_path)
            break
        except OSError:
            continue
    return context


def _decode_body(raw: str) -> dict[str, object]:
    try:
        raw_val = _json_loads(raw)
    except json.JSONDecodeError:
        return {}
    if not _is_dict(raw_val):
        return {}
    return dict(raw_val)


def _error_detail(body: dict[str, object]) -> str:
    error = body.get("error")
    if isinstance(error, str) and error.strip():
        return error.strip()
    if _is_dict(error):
        msg_val = error.get("message")
        if isinstance(msg_val, str) and msg_val.strip():
            return msg_val.strip()
    return "no error detail"


def _relayed_error(response: HttpResponse) -> bool:
    """Gateways relay upstream rejections as HTTP 200 with an error and no choices."""
    return bool(response.body.get("error")) and not response.body.get("choices")


def _effective_status(response: HttpResponse) -> int:
    """Read the upstream status a gateway relayed inside a 200 error body."""
    error = response.body.get("error")
    if response.status != OK_STATUS or not _is_dict(error):
        return response.status
    code = error.get("code")
    if error.get("status") == "RESOURCE_EXHAUSTED":
        return 429
    return code if isinstance(code, int) and code in RETRYABLE_STATUSES else OK_STATUS


def _quota_exhausted(response: HttpResponse) -> bool:
    if _effective_status(response) in QUOTA_STATUSES:
        return True
    error = response.body.get("error")
    if not _is_dict(error):
        return False
    return any(error.get(key) in QUOTA_ERROR_CODES for key in ("code", "type"))


class _QuotaExhaustedError(AutommitError):
    """The model is out of quota; the caller may try the next model."""


def _extract_content(body: dict[str, object]) -> str:
    choices = body.get("choices")
    if not _is_list(choices) or not choices:
        raise AutommitError("invalid_response", "Model response contains no choices.")
    first = choices[0]
    if not _is_dict(first):
        raise AutommitError("invalid_response", "Model choice is not an object.")
    message = first.get("message")
    if not _is_dict(message):
        raise AutommitError("invalid_response", "Model response contains no message.")
    content = message.get("content")
    if not isinstance(content, str) or not content.strip():
        raise AutommitError("invalid_response", "Model response contains no content.")
    return content


def _extract_tool_arguments(body: dict[str, object]) -> str:
    choices = body.get("choices")
    if not _is_list(choices) or not choices:
        raise AutommitError("invalid_response", "Model response contains no choices.")
    first = choices[0]
    if not _is_dict(first):
        raise AutommitError("invalid_response", "Model choice is not an object.")
    message = first.get("message")
    if not _is_dict(message):
        raise AutommitError("invalid_response", "Model response contains no message.")
    tool_calls = message.get("tool_calls")
    if not _is_list(tool_calls) or not tool_calls:
        raise AutommitError("invalid_response", "Model response contains no tool call.")
    call = tool_calls[0]
    if not _is_dict(call):
        raise AutommitError("invalid_response", "Model tool call is not an object.")
    function = call.get("function")
    if not _is_dict(function):
        raise AutommitError("invalid_response", "Model tool call has no function.")
    arguments = function.get("arguments")
    if not isinstance(arguments, str) or not arguments.strip():
        raise AutommitError("invalid_response", "Model tool call has no arguments.")
    return arguments


def _loads(text: str) -> object:
    stripped = text.strip()
    if stripped.startswith("```"):
        stripped = stripped.removeprefix("```json").removeprefix("```")
        stripped = stripped.removesuffix("```").strip()
    return _json_loads(stripped)


def _schema_rung(name: str, schema: dict[str, object]) -> _Rung:
    def decorate(payload: dict[str, object]) -> dict[str, object]:
        return {
            **payload,
            "response_format": {
                "type": "json_schema",
                "json_schema": {"name": name, "strict": True, "schema": schema},
            },
        }

    return _Rung("json_schema", decorate, _extract_content)


def _tool_rung(name: str, schema: dict[str, object]) -> _Rung:
    def decorate(payload: dict[str, object]) -> dict[str, object]:
        return {
            **payload,
            "tools": [
                {
                    "type": "function",
                    "function": {
                        "name": name,
                        "description": f"Return the {name} object.",
                        "parameters": schema,
                    },
                }
            ],
            "tool_choice": {"type": "function", "function": {"name": name}},
        }

    return _Rung("tool", decorate, _extract_tool_arguments)


def _json_object_rung() -> _Rung:
    def decorate(payload: dict[str, object]) -> dict[str, object]:
        return {**payload, "response_format": {"type": "json_object"}}

    return _Rung("json_object", decorate, _extract_content)


def _http_post(request: ModelRequest) -> Callable[[dict[str, object]], HttpResponse]:
    ssl_context = _create_secure_ssl_context()
    url = f"{request.base_url.rstrip('/')}/chat/completions"
    headers = {
        "Authorization": f"Bearer {request.api_key}",
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
    }

    def post(payload: dict[str, object]) -> HttpResponse:
        http_request = urllib.request.Request(  # noqa: S310
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            with _urlopen(
                http_request, timeout=request.timeout, context=ssl_context
            ) as resp:
                status_val: object = getattr(resp, "status", 200)
                status: int = status_val if isinstance(status_val, int) else 200
                read_fn: object = getattr(resp, "read", None)
                body_raw: object = read_fn() if callable(read_fn) else b""
                raw_text: str = (
                    body_raw.decode("utf-8")
                    if isinstance(body_raw, bytes | bytearray)
                    else ""
                )
                return HttpResponse(status, _decode_body(raw_text))
        except urllib.error.HTTPError as error:
            detail = error.read().decode("utf-8", "replace")
            return HttpResponse(error.code, _decode_body(detail))

    return post


@dataclass(frozen=True, slots=True)
class _CallOptions:
    """Ladder, retry, and validation settings for one logical call."""

    rungs: tuple[_Rung, ...]
    invalid_code: str
    post: Callable[[dict[str, object]], HttpResponse] | None
    attempts: int
    backoff: float


@contextmanager
def _heartbeat(
    notify: Callable[[str], None] | None, label: str, interval: float
) -> Generator[None]:
    """Report elapsed time while one request waits on the model."""
    if notify is None:
        yield
        return
    stop = threading.Event()
    started = time.monotonic()

    def beat() -> None:
        while not stop.wait(interval):
            notify(f"{label}: waiting on model ({time.monotonic() - started:.0f}s)")

    thread = threading.Thread(target=beat, daemon=True)
    thread.start()
    try:
        yield
    finally:
        stop.set()
        thread.join()


def _timed_out(error: OSError) -> bool:
    return isinstance(error, TimeoutError) or isinstance(
        getattr(error, "reason", None), TimeoutError
    )


def _call_model(request: ModelRequest, options: _CallOptions) -> dict[str, object]:
    if not request.api_key:
        raise AutommitError(
            "missing_api_key",
            "Set AUTOMMIT_API_KEY or OPENAI_API_KEY, or pass an API key argument.",
        )
    send = _http_post(request) if options.post is None else options.post
    models = (request.model, *request.fallback_models)
    for index, model in enumerate(models):
        try:
            return _call_one_model(request, model, send, options)
        except _QuotaExhaustedError as error:
            if index + 1 == len(models):
                raise AutommitError(
                    error.code, error.message, error.exit_code
                ) from error
            if request.notify is not None:
                request.notify(
                    f"{request.label}: {error.message} Now falling back to {models[index + 1]}"
                )
    raise AssertionError("the model chain always holds the primary model")


def _call_one_model(
    request: ModelRequest,
    model: str,
    send: Callable[[dict[str, object]], HttpResponse],
    options: _CallOptions,
) -> dict[str, object]:
    base_payload: dict[str, object] = {
        "model": model,
        "messages": [
            {"role": "system", "content": request.system},
            {"role": "user", "content": request.user},
        ],
    }
    if request.reasoning_effort:
        base_payload["reasoning_effort"] = request.reasoning_effort
    attempts = max(1, options.attempts)
    last_invalid: AutommitError | None = None
    last_unsupported: HttpResponse | None = None
    for rung in options.rungs:
        for attempt in range(attempts):
            if request.notify is not None:
                request.notify(f"{request.label}: sending ({rung.name})")
            try:
                with _heartbeat(request.notify, request.label, HEARTBEAT_SECONDS):
                    response = send(rung.decorate(dict(base_payload)))
            except OSError as error:
                if _timed_out(error):
                    # the same prompt would time out again; never resend it
                    raise AutommitError(
                        "provider_error",
                        f"{request.base_url} did not answer within {request.timeout:.0f}s; raise --timeout or lower --reasoning-effort.",
                        1,
                    ) from error
                if attempt + 1 < attempts:
                    time.sleep(options.backoff * (attempt + 1))
                    continue
                raise AutommitError(
                    "provider_error",
                    f"{request.base_url} is unreachable: {error}.",
                    1,
                ) from error
            status = _effective_status(response)
            if status in RETRYABLE_STATUSES and attempt + 1 < attempts:
                time.sleep(options.backoff * (attempt + 1))
                continue
            detail = f"{request.base_url} returned HTTP {status} for {model}: {_error_detail(response.body)}."
            if _quota_exhausted(response):
                raise _QuotaExhaustedError("provider_error", detail, 1)
            if status in RETRYABLE_STATUSES:
                raise AutommitError("provider_error", detail, 1)
            if response.status in UNSUPPORTED_RUNG_STATUSES:
                last_unsupported = response
                break
            if response.status != OK_STATUS:
                raise AutommitError(
                    "provider_error",
                    f"{request.base_url} returned HTTP {response.status}: {_error_detail(response.body)}.",
                    1,
                )
            # gateways relay upstream rejections (e.g. context overflow) as 200 + error
            if _relayed_error(response):
                raise AutommitError(
                    "provider_error",
                    f"{request.base_url} returned an error: {_error_detail(response.body)}.",
                    1,
                )
            try:
                payload = _loads(rung.extract(response.body))
            except (KeyError, IndexError, TypeError, ValueError) as error:
                last_invalid = AutommitError(
                    options.invalid_code, f"Unusable model response: {error}."
                )
                if request.notify is not None:
                    request.notify(
                        f"{request.label}: {rung.name} reply was not JSON; trying the next format"
                    )
                break
            # parseable but invalid: the caller corrects the model with this error
            return _validate(payload, options.invalid_code)
    if last_invalid is not None:
        raise last_invalid
    if last_unsupported is not None:
        # every rung was rejected: a request-level failure, not a plan to retry
        raise AutommitError(
            "provider_error",
            f"{request.base_url} returned HTTP {last_unsupported.status}: {_error_detail(last_unsupported.body)}.",
            1,
        )
    raise AutommitError(options.invalid_code, "Model returned no usable result.")


def _validate(payload: object, invalid_code: str) -> dict[str, object]:
    if not _is_dict(payload):
        raise AutommitError(invalid_code, "Model result must be a JSON object.")
    try:
        if invalid_code == "invalid_plan":
            _ = normalize_proposal(payload)
        else:
            _ = normalize_atomicity_decision(payload)
    except AutommitError as error:
        raise AutommitError(invalid_code, error.message) from error
    return payload


def _http_get(request: ModelRequest) -> Callable[[str], HttpResponse]:
    ssl_context = _create_secure_ssl_context()
    headers = {
        "Authorization": f"Bearer {request.api_key}",
        "Accept": "application/json",
        "User-Agent": USER_AGENT,
    }

    def fetch(url: str) -> HttpResponse:
        http_request = urllib.request.Request(url, headers=headers)  # noqa: S310
        try:
            with _urlopen(
                http_request, timeout=request.timeout, context=ssl_context
            ) as resp:
                status_val: object = getattr(resp, "status", 200)
                status: int = status_val if isinstance(status_val, int) else 200
                read_fn: object = getattr(resp, "read", None)
                body_raw: object = read_fn() if callable(read_fn) else b""
                raw_text: str = (
                    body_raw.decode("utf-8")
                    if isinstance(body_raw, bytes | bytearray)
                    else ""
                )
                return HttpResponse(status, _decode_body(raw_text))
        except urllib.error.HTTPError as error:
            detail = error.read().decode("utf-8", "replace")
            return HttpResponse(error.code, _decode_body(detail))

    return fetch


def list_models(
    request: ModelRequest,
    *,
    fetch: Callable[[str], HttpResponse] | None = None,
) -> tuple[str, ...]:
    """List the model ids an OpenAI-compatible endpoint exposes."""
    if not request.api_key:
        raise AutommitError(
            "missing_api_key",
            "Set AUTOMMIT_API_KEY or OPENAI_API_KEY, or pass an API key argument.",
        )
    url = f"{request.base_url.rstrip('/')}/models"
    sender = _http_get(request) if fetch is None else fetch
    try:
        response = sender(url)
    except OSError as error:
        raise AutommitError(
            "provider_error", f"{request.base_url} is unreachable: {error}.", 1
        ) from error
    if response.status != OK_STATUS:
        raise AutommitError(
            "provider_error",
            f"{url} returned HTTP {response.status}: {_error_detail(response.body)}.",
            1,
        )
    data = response.body.get("data")
    if not _is_list(data):
        raise AutommitError("invalid_response", f"{url} returned no model list.")
    ids: set[str] = set()
    for entry in data:
        if _is_dict(entry):
            entry_id = entry.get("id")
            if isinstance(entry_id, str):
                ids.add(entry_id)
    return tuple(sorted(ids))


def call_planner(
    request: ModelRequest,
    *,
    post: Callable[[dict[str, object]], HttpResponse] | None = None,
    attempts: int = MAX_ATTEMPTS,
    backoff: float = BACKOFF_SECONDS,
) -> dict[str, object]:
    """Ask the model for a plan, walking the transport ladder in order."""
    rungs = (
        _schema_rung(PLAN_TOOL_NAME, PLAN_JSON_SCHEMA),
        _tool_rung(PLAN_TOOL_NAME, PLAN_JSON_SCHEMA),
        _json_object_rung(),
    )
    return _call_model(
        request,
        _CallOptions(
            rungs=rungs,
            invalid_code="invalid_plan",
            post=post,
            attempts=attempts,
            backoff=backoff,
        ),
    )


def call_critic(
    request: ModelRequest,
    *,
    post: Callable[[dict[str, object]], HttpResponse] | None = None,
    attempts: int = MAX_ATTEMPTS,
    backoff: float = BACKOFF_SECONDS,
) -> dict[str, object]:
    """Ask the model for an atomicity verdict, walking the transport ladder."""
    rungs = (
        _schema_rung(CRITIC_TOOL_NAME, CRITIC_JSON_SCHEMA),
        _tool_rung(CRITIC_TOOL_NAME, CRITIC_JSON_SCHEMA),
        _json_object_rung(),
    )
    return _call_model(
        request,
        _CallOptions(
            rungs=rungs,
            invalid_code="invalid_atomicity_decision",
            post=post,
            attempts=attempts,
            backoff=backoff,
        ),
    )
