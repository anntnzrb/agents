"""Ask Groq's hosted Whisper for a second opinion."""

import json
import os
import time
import urllib.error
import urllib.request
import uuid
from http import HTTPStatus
from http.client import HTTPException
from typing import TYPE_CHECKING, cast

from . import web
from .draft import Line
from .errors import GroqUnavailableError, UsageError

if TYPE_CHECKING:
    from collections.abc import Mapping

API = "https://api.groq.com/openai/v1"
# Longer waits are the hourly or daily allowance. The backup model is faster.
_LONGEST_WAIT = 65.0
_ATTEMPTS = 4
# Groq accepts 224 tokens. Spanish text averages well over 3 characters each.
MAX_CONTEXT = 600


def key() -> str:
    """Return the API key from the environment."""
    value = os.environ.get("GROQ_API_KEY", "").strip()
    if not value:
        raise GroqUnavailableError("GROQ_API_KEY is not set")
    if not value.isascii() or not value.isprintable() or " " in value:
        raise UsageError("GROQ_API_KEY must be a single printable token")
    return value


def _form(fields: Mapping[str, str], audio: bytes) -> tuple[bytes, str]:
    boundary = uuid.uuid4().hex
    parts = [
        f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"'.encode()
        + f"\r\n\r\n{value}\r\n".encode()
        for name, value in fields.items()
    ]
    head = "\r\n".join(
        [
            f"--{boundary}",
            'Content-Disposition: form-data; name="file"; filename="audio.ogg"',
            "Content-Type: audio/ogg\r\n\r\n",
        ]
    )
    body = b"".join([*parts, head.encode(), audio, f"\r\n--{boundary}--\r\n".encode()])
    return body, f"multipart/form-data; boundary={boundary}"


def _delay(value: str | None) -> float:
    """Read Retry-After. A missing value or a date counts as a long wait."""
    try:
        return float(value or _LONGEST_WAIT)
    except ValueError:
        return _LONGEST_WAIT


def _send(path: str, body: bytes | None = None, kind: str = "") -> Mapping[str, object]:
    # Groq rejects urllib's default User-Agent.
    headers = {"Authorization": f"Bearer {key()}", "User-Agent": "transcribe/1.0"}
    if kind:
        headers["Content-Type"] = kind
    request = urllib.request.Request(API + path, data=body, headers=headers)
    for attempt in range(1, _ATTEMPTS + 1):
        try:
            with web.fetch_private(request, 300) as reply:
                data = cast("object", json.loads(reply.read()))
        except urllib.error.HTTPError as err:
            wait = _delay(err.headers.get("Retry-After"))
            err.close()
            if err.code != HTTPStatus.TOO_MANY_REQUESTS:
                raise GroqUnavailableError(f"Groq answered HTTP {err.code}") from err
            if wait >= _LONGEST_WAIT or attempt == _ATTEMPTS:
                raise GroqUnavailableError(
                    f"Groq's rate limit is reached; it asks to wait {wait:.0f} s"
                ) from err
            time.sleep(wait)
        except (OSError, HTTPException, ValueError) as err:
            raise GroqUnavailableError(f"Groq did not answer: {err}") from err
        else:
            if isinstance(data, dict):
                return cast("Mapping[str, object]", data)
            break
    raise GroqUnavailableError("Groq's answer has an unknown format")


def models() -> list[str]:
    """Return the IDs of the models that the key can use."""
    reply = _send("/models")
    try:
        return [item["id"] for item in cast("list[Mapping[str, str]]", reply["data"])]
    except (KeyError, TypeError) as err:
        raise GroqUnavailableError("Groq's answer has an unknown format") from err


def transcribe(
    audio: bytes, *, model: str, language: str | None, context: str
) -> list[Line]:
    """Upload one Ogg file and return its timed text."""
    fields = {"model": model, "temperature": "0", "response_format": "verbose_json"}
    if language:
        fields["language"] = language
    if context:
        fields["prompt"] = context
    body, kind = _form(fields, audio)
    reply = _send("/audio/transcriptions", body, kind)
    try:
        text = str(reply["text"])
        segments = cast("list[Mapping[str, str | float]]", reply.get("segments") or [])
        lines = [Line(float(item["start"]), str(item["text"])) for item in segments]
    except (KeyError, TypeError, ValueError) as err:
        raise GroqUnavailableError("Groq's answer has an unknown format") from err
    return lines or [Line(0, text)]
