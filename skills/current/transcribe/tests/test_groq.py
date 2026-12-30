"""Talk to a local stand-in for Groq."""

import pytest

from lib.transcribe import groq
from lib.transcribe.draft import Line
from lib.transcribe.errors import GroqUnavailableError, UsageError

from .helpers import serve

REPLY = {"text": "hola", "segments": [{"start": 1.5, "end": 2, "text": " hola"}]}


def ask(language: str | None = None, context: str = "") -> list[Line]:
    """Upload fixed bytes."""
    return groq.transcribe(
        b"OggS-audio", model="whisper", language=language, context=context
    )


def test_upload_carries_the_context(monkeypatch: pytest.MonkeyPatch) -> None:
    """The key travels in the header and the context in the prompt."""
    monkeypatch.setenv("GROQ_API_KEY", "secret")
    with serve((200, {}, REPLY)) as service:
        monkeypatch.setattr(groq, "API", service.url)
        assert ask("es", "Odoo, CDN, José") == [Line(1.5, " hola")]
    body = service.bodies[0]
    assert service.keys == ["Bearer secret"]
    assert b"secret" not in body
    assert b'name="prompt"\r\n\r\nOdoo, CDN, Jos\xc3\xa9\r\n' in body
    assert b'name="language"\r\n\r\nes\r\n' in body
    assert b"\r\n\r\nOggS-audio\r\n--" in body


def test_defaults_leave_out_language_and_prompt(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Without a language, Groq detects it."""
    monkeypatch.setenv("GROQ_API_KEY", "secret")
    with serve((200, {}, {"text": "hola"})) as service:
        monkeypatch.setattr(groq, "API", service.url)
        assert ask() == [Line(0, "hola")]
    assert b'name="language"' not in service.bodies[0]
    assert b'name="prompt"' not in service.bodies[0]


def test_a_short_limit_is_waited_out(monkeypatch: pytest.MonkeyPatch) -> None:
    """The limit per minute clears within seconds."""
    monkeypatch.setenv("GROQ_API_KEY", "secret")
    with serve((429, {"Retry-After": "0"}, {}), (200, {}, REPLY)) as service:
        monkeypatch.setattr(groq, "API", service.url)
        assert ask() == [Line(1.5, " hola")]
    assert len(service.bodies) == 2
    assert service.bodies[0] == service.bodies[1]


@pytest.mark.parametrize(
    "reply",
    [
        (429, {"Retry-After": "900"}, {}),
        (429, {"Retry-After": "Wed, 30 Dec 2026 12:00:00 GMT"}, {}),
        (401, {}, {}),
        (500, {}, {}),
        (200, {}, {"error": "busy"}),
        (200, {}, ["unexpected"]),
        (200, {}, {"text": "hola", "segments": [{"text": "no start"}]}),
    ],
)
def test_other_failures_hand_over_at_once(
    monkeypatch: pytest.MonkeyPatch, reply: tuple[int, dict[str, str], object]
) -> None:
    """The backup model is faster than waiting for the hourly allowance."""
    monkeypatch.setenv("GROQ_API_KEY", "secret")
    with serve(reply) as service:
        monkeypatch.setattr(groq, "API", service.url)
        with pytest.raises(GroqUnavailableError):
            _ = ask()
    assert len(service.bodies) == 1


def test_the_key_never_follows_a_redirect(monkeypatch: pytest.MonkeyPatch) -> None:
    """Another host must not receive the key or the audio."""
    monkeypatch.setenv("GROQ_API_KEY", "secret")
    with serve((200, {}, REPLY)) as other:
        with serve((302, {"Location": other.url}, {})) as service:
            monkeypatch.setattr(groq, "API", service.url)
            with pytest.raises(GroqUnavailableError):
                _ = ask()
        assert other.keys == []


def test_key_problems(monkeypatch: pytest.MonkeyPatch) -> None:
    """A missing key hands over, and a malformed one is a usage error."""
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    with pytest.raises(GroqUnavailableError):
        _ = ask()
    monkeypatch.setenv("GROQ_API_KEY", "two words")
    with pytest.raises(UsageError):
        _ = ask()
