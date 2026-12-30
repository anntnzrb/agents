"""Compare the pinned engines with what their publishers offer today."""

import json
from http.client import HTTPException
from importlib.metadata import version
from typing import TYPE_CHECKING, cast

from . import groq, web
from .errors import TranscribeError

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping

    from .local import Config

type Fact = dict[str, str | bool]

_RUNTIME = "transcribe-cpp"


def _get(url: str) -> Mapping[str, object]:
    with web.fetch(url, 30) as reply:
        return cast("Mapping[str, object]", json.loads(reply.read()))


def _runtime() -> str:
    info = _get(f"https://pypi.org/pypi/{_RUNTIME}/json")["info"]
    return cast("Mapping[str, str]", info)["version"]


def _fact(name: str, pinned: str, read: Callable[[], str]) -> Fact:
    try:
        seen = read()
    except (
        TranscribeError,
        OSError,
        HTTPException,
        LookupError,
        TypeError,
        ValueError,
    ) as err:
        return {"fact": name, "pinned": pinned, "seen": f"error: {err}", "ok": False}
    return {"fact": name, "pinned": pinned, "seen": seen, "ok": seen == pinned}


def probe(config: Config) -> list[Fact]:
    """Return every pinned fact, its current value, and whether both match."""
    facts = [_fact(f"{_RUNTIME} release", version(_RUNTIME), _runtime)]
    for model in (config.main, config.backup):
        url = f"https://huggingface.co/api/models/{model.repo}"
        facts.append(
            _fact(
                f"{model.name} revision",
                model.revision,
                lambda url=url: str(_get(url)["sha"]),
            )
        )
    wanted = config.groq.model

    def hosted() -> str:
        found = groq.models()
        return wanted if wanted in found else f"not offered; found {sorted(found)}"

    facts.append(_fact("Groq model", wanted, hosted))
    return facts
