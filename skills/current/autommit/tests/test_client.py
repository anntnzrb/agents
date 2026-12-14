"""Unit tests for the autommit config resolver and model client ladder."""

import json
import sys
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from typing import TypeIs
from unittest.mock import patch

SKILL_ROOT = Path(__file__).resolve().parents[1]
_ = sys.path.insert(0, str(SKILL_ROOT / "lib"))
from autommit.client import (
    CRITIC_JSON_SCHEMA,
    PLAN_JSON_SCHEMA,
    HttpResponse,
    ModelRequest,
    call_critic,
    call_planner,
    list_models,
)
from autommit.config import (
    DEFAULT_API_KEY,
    DEFAULT_FALLBACK_MODELS,
    DEFAULT_MODEL,
    DEFAULT_REASONING_EFFORT,
    DEFAULT_TIMEOUT,
    ConfigOverrides,
    load_config,
)
from autommit.errors import AutommitError
from autommit.proposal import MAX_SUBJECT_LENGTH, normalize_proposal

PLAN = {
    "commits": [
        {
            "summary": "Update tracked value",
            "details": [],
            "dependencies": [],
            "changes": [{"path": "tracked.txt", "hunks": "all"}],
        }
    ]
}

VERDICT: dict[str, object] = {
    "decision": "accept",
    "concerns": [],
    "rationale": "One behavior.",
}


def _is_dict(val: object) -> TypeIs[dict[str, object]]:
    return isinstance(val, dict)


def _as_dict(val: object) -> dict[str, object]:
    assert _is_dict(val)
    return val


def _request(api_key: str | None = "test-key") -> ModelRequest:
    return ModelRequest(
        model="test-model",
        base_url="https://example.test/v1",
        api_key=api_key,
        timeout=5.0,
        system="system",
        user="user",
    )


def _content(payload: object) -> HttpResponse:
    return HttpResponse(
        200, {"choices": [{"message": {"content": json.dumps(payload)}}]}
    )


def _unsupported() -> HttpResponse:
    return HttpResponse(400, {"error": {"message": "unsupported"}})


class TransportLadderTests(unittest.TestCase):
    """Cover ladder fallthrough, provider errors, and result validation."""

    def test_ladder_falls_through_unsupported_rungs(self) -> None:
        seen: list[str] = []

        def post(payload: dict[str, object]) -> HttpResponse:
            if "tools" in payload:
                seen.append("tool")
                return _unsupported()
            response_format = payload.get("response_format")
            kind = response_format.get("type") if _is_dict(response_format) else None
            if kind == "json_schema":
                seen.append("json_schema")
                return _unsupported()
            seen.append("json_object")
            return _content(PLAN)

        result = call_planner(_request(), post=post, attempts=1)
        self.assertEqual(seen, ["json_schema", "tool", "json_object"])
        self.assertEqual(
            normalize_proposal(result).commits[0].summary, "Update tracked value"
        )

    def test_payload_carries_no_reasoning_or_sampling_field_by_default(self) -> None:
        payloads: list[dict[str, object]] = []

        def post(payload: dict[str, object]) -> HttpResponse:
            payloads.append(payload)
            return _content(PLAN)

        _ = call_planner(_request(), post=post, attempts=1)

        self.assertEqual(len(payloads), 1)
        payload = payloads[0]
        self.assertEqual(payload["model"], _request().model)
        for absent in (
            "reasoning_effort",
            "reasoning",
            "thinking",
            "temperature",
            "top_p",
            "max_tokens",
            "max_completion_tokens",
            "stream",
            "seed",
        ):
            self.assertNotIn(absent, payload)

    def test_configured_reasoning_effort_reaches_every_rung_and_the_critic(
        self,
    ) -> None:
        escalated = replace(_request(), reasoning_effort="xhigh")
        planner_payloads: list[dict[str, object]] = []
        critic_payloads: list[dict[str, object]] = []

        def planner_post(payload: dict[str, object]) -> HttpResponse:
            planner_payloads.append(payload)
            if "tools" in payload:
                return _unsupported()
            response_format = payload.get("response_format")
            kind = response_format.get("type") if _is_dict(response_format) else None
            if kind == "json_schema":
                return _unsupported()
            return _content(PLAN)

        def critic_post(payload: dict[str, object]) -> HttpResponse:
            critic_payloads.append(payload)
            return _content({"decision": "accept", "concerns": [], "rationale": "one"})

        _ = call_planner(escalated, post=planner_post, attempts=1)
        _ = call_critic(escalated, post=critic_post, attempts=1)

        self.assertEqual(len(planner_payloads), 3)
        self.assertTrue(
            all(payload["reasoning_effort"] == "xhigh" for payload in planner_payloads)
        )
        self.assertEqual(critic_payloads[0]["reasoning_effort"], "xhigh")

    def test_tool_rung_arguments_are_accepted(self) -> None:
        def post(payload: dict[str, object]) -> HttpResponse:
            if "tools" in payload:
                return HttpResponse(
                    200,
                    {
                        "choices": [
                            {
                                "message": {
                                    "tool_calls": [
                                        {"function": {"arguments": json.dumps(PLAN)}}
                                    ]
                                }
                            }
                        ]
                    },
                )
            return _unsupported()

        result = call_planner(_request(), post=post, attempts=1)
        self.assertEqual(result["commits"], PLAN["commits"])

    def test_rate_limit_is_a_provider_error(self) -> None:
        def post(payload: dict[str, object]) -> HttpResponse:
            del payload
            return HttpResponse(429, {"error": {"message": "slow down"}})

        with self.assertRaises(AutommitError) as raised:
            _ = call_planner(_request(), post=post, attempts=1)
        self.assertEqual(raised.exception.code, "provider_error")
        self.assertEqual(raised.exception.exit_code, 1)

    def test_ok_response_carrying_error_object_and_no_choices_is_provider_error(
        self,
    ) -> None:
        calls: list[dict[str, object]] = []

        def post(payload: dict[str, object]) -> HttpResponse:
            calls.append(payload)
            return HttpResponse(
                200,
                {
                    "error": {
                        "code": 400,
                        "message": (
                            "The input token count exceeds the maximum number of tokens allowed 1048576."
                        ),
                        "status": "INVALID_ARGUMENT",
                    }
                },
            )

        with self.assertRaises(AutommitError) as raised:
            _ = call_planner(_request(), post=post, attempts=1)

        self.assertEqual(raised.exception.code, "provider_error")
        self.assertEqual(raised.exception.exit_code, 1)
        self.assertIn(
            "The input token count exceeds the maximum number of tokens allowed 1048576.",
            raised.exception.message,
        )
        self.assertEqual(len(calls), 1)

    def test_all_rungs_unsupported_raises_terminal_provider_error(self) -> None:
        calls: list[dict[str, object]] = []

        def post(payload: dict[str, object]) -> HttpResponse:
            calls.append(payload)
            return HttpResponse(
                400,
                {
                    "error": {
                        "message": (
                            "The input token count exceeds the maximum number of tokens allowed 1048576."
                        )
                    }
                },
            )

        with self.assertRaises(AutommitError) as raised:
            _ = call_planner(_request(), post=post)

        self.assertEqual(raised.exception.code, "provider_error")
        self.assertEqual(raised.exception.exit_code, 1)
        self.assertIn(
            "The input token count exceeds the maximum number of tokens allowed 1048576.",
            raised.exception.message,
        )
        self.assertEqual(len(calls), 3)

    def test_quota_exhaustion_falls_back_to_the_next_model(self) -> None:
        seen: list[object] = []

        def post(payload: dict[str, object]) -> HttpResponse:
            seen.append(payload["model"])
            if payload["model"] == "primary":
                return HttpResponse(429, {"error": {"message": "usage limit reached"}})
            if payload["model"] == "broke":
                return HttpResponse(402, {"error": {"message": "insufficient balance"}})
            return _content(PLAN)

        notes: list[str] = []
        request = replace(
            _request(),
            model="primary",
            fallback_models=("broke", "spare"),
            notify=notes.append,
        )
        result = call_planner(request, post=post, attempts=2, backoff=0)
        self.assertEqual(seen, ["primary", "primary", "broke", "spare"])
        self.assertEqual(result["commits"], PLAN["commits"])
        self.assertIn("HTTP 429 for primary: usage limit reached", " ".join(notes))
        self.assertTrue(any("falling back to spare" in note for note in notes))

    def test_forbidden_quota_falls_back_but_other_errors_do_not(self) -> None:
        seen: list[object] = []

        def post(payload: dict[str, object]) -> HttpResponse:
            seen.append(payload["model"])
            if payload["model"] == "primary":
                return HttpResponse(
                    403, {"error": {"message": "x", "code": "insufficient_quota"}}
                )
            return HttpResponse(401, {"error": {"message": "invalid api key"}})

        request = replace(_request(), model="primary", fallback_models=("spare",))
        with self.assertRaises(AutommitError) as raised:
            _ = call_critic(request, post=post, attempts=1)
        self.assertEqual(seen, ["primary", "spare"])
        self.assertIn("HTTP 401", raised.exception.message)

    def test_relayed_resource_exhausted_retries_then_falls_back(self) -> None:
        seen: list[object] = []

        def post(payload: dict[str, object]) -> HttpResponse:
            seen.append(payload["model"])
            if payload["model"] == "primary":
                return HttpResponse(
                    200,
                    {
                        "error": {
                            "code": 429,
                            "message": "Resource has been exhausted (e.g. check quota).",
                            "status": "RESOURCE_EXHAUSTED",
                        }
                    },
                )
            return _content(PLAN)

        request = replace(_request(), model="primary", fallback_models=("spare",))
        result = call_planner(request, post=post, attempts=2, backoff=0)
        self.assertEqual(seen, ["primary", "primary", "spare"])
        self.assertEqual(result["commits"], PLAN["commits"])

    def test_relayed_cooldown_moves_directly_to_the_next_model(self) -> None:
        seen: list[object] = []

        def post(payload: dict[str, object]) -> HttpResponse:
            seen.append(payload["model"])
            if payload["model"] == "primary":
                return HttpResponse(
                    200,
                    {"error": {"code": "model_cooldown", "message": "Cooling down"}},
                )
            return _content(PLAN)

        request = replace(_request(), model="primary", fallback_models=("spare",))
        result = call_planner(request, post=post, attempts=2, backoff=0)
        self.assertEqual(seen, ["primary", "spare"])
        self.assertEqual(result["commits"], PLAN["commits"])

    def test_exhausted_chain_reports_the_last_quota_error(self) -> None:
        def post(payload: dict[str, object]) -> HttpResponse:
            return HttpResponse(503, {"error": {"message": f"{payload['model']} out"}})

        notes: list[str] = []
        request = replace(
            _request(), model="primary", fallback_models=("spare",), notify=notes.append
        )
        with self.assertRaises(AutommitError) as raised:
            _ = call_planner(request, post=post, attempts=1)
        self.assertEqual(raised.exception.code, "provider_error")
        self.assertIn("spare out", raised.exception.message)
        self.assertIn("HTTP 503 for primary: primary out", " ".join(notes))
        self.assertNotIn("out of quota", " ".join(notes))

    def test_unusable_responses_become_invalid_plan(self) -> None:
        def post(payload: dict[str, object]) -> HttpResponse:
            del payload
            return _content("not json at all")

        with self.assertRaises(AutommitError) as raised:
            _ = call_planner(_request(), post=post, attempts=1)
        self.assertEqual(raised.exception.code, "invalid_plan")

    def test_missing_api_key_is_a_config_error(self) -> None:
        def post(payload: dict[str, object]) -> HttpResponse:
            del payload
            return _content(PLAN)

        with self.assertRaises(AutommitError) as raised:
            _ = call_planner(_request(api_key=None), post=post, attempts=1)
        self.assertEqual(raised.exception.code, "missing_api_key")
        self.assertEqual(raised.exception.exit_code, 2)

    def test_critic_accepts_a_strict_schema_response(self) -> None:
        def post(payload: dict[str, object]) -> HttpResponse:
            response_format = payload.get("response_format")
            if (
                _is_dict(response_format)
                and response_format.get("type") == "json_schema"
            ):
                return _content(VERDICT)
            return _unsupported()

        result = call_critic(_request(), post=post, attempts=1)
        self.assertEqual(result["decision"], "accept")

    def test_critic_invalid_json_uses_the_decision_code(self) -> None:
        def post(payload: dict[str, object]) -> HttpResponse:
            del payload
            return _content("nope")

        with self.assertRaises(AutommitError) as raised:
            _ = call_critic(_request(), post=post, attempts=1)
        self.assertEqual(raised.exception.code, "invalid_atomicity_decision")


def _agents_settings(root: Path, base_url: str) -> Path:
    settings = root / "agents.toml"
    _ = settings.write_text(f'[gateway]\nbase_url = "{base_url}"\n', encoding="utf-8")
    return settings


class ConfigResolutionTests(unittest.TestCase):
    """Cover flag and environment resolution for the required settings."""

    def test_precedence_flags_beat_environment(self) -> None:
        environ = {
            "AUTOMMIT_MODEL": "from-env",
            "AUTOMMIT_BASE_URL": "https://env.test/v1",
            "AUTOMMIT_API_KEY": "env-key",
            "AUTOMMIT_TIMEOUT": "42",
        }
        config = load_config(environ=environ)
        self.assertEqual(config.model, "from-env")
        self.assertEqual(config.base_url, "https://env.test/v1")
        self.assertEqual(config.api_key, "env-key")
        self.assertEqual(config.timeout, 42.0)

        overridden = load_config(
            overrides=ConfigOverrides(
                model="from-flag",
                base_url="https://flag.test/v1/",
                api_key="flag-key",
                timeout=9.5,
                reasoning_effort="xhigh",
            ),
            environ=environ,
        )
        self.assertEqual(overridden.model, "from-flag")
        self.assertEqual(overridden.base_url, "https://flag.test/v1")
        self.assertEqual(overridden.api_key, "flag-key")
        self.assertEqual(overridden.timeout, 9.5)
        self.assertEqual(overridden.reasoning_effort, "xhigh")

    def test_no_config_file_layer_exists(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            config_home = root / "xdg"
            (config_home / "autommit").mkdir(parents=True)
            _ = (config_home / "autommit" / "config.json").write_text(
                json.dumps({"model": "user-model", "base_url": "https://user.test/v1"}),
                encoding="utf-8",
            )
            _ = (root / ".autommit.json").write_text(
                json.dumps({"model": "repo-model"}), encoding="utf-8"
            )

            config = load_config(
                environ={"XDG_CONFIG_HOME": str(config_home), "HOME": str(root)},
                settings=_agents_settings(root, "https://gateway.test/v1"),
            )
            self.assertEqual(config.model, DEFAULT_MODEL)

    def test_unset_settings_fall_back_to_the_owner_defaults(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            settings = _agents_settings(Path(temp_dir), "https://gateway.test/v1/")
            config = load_config(environ={}, settings=settings)
        self.assertEqual(config.model, DEFAULT_MODEL)
        self.assertEqual(config.fallback_models, DEFAULT_FALLBACK_MODELS)
        self.assertNotIn(DEFAULT_MODEL, DEFAULT_FALLBACK_MODELS)
        self.assertEqual(config.base_url, "https://gateway.test/v1")
        self.assertEqual(config.api_key, DEFAULT_API_KEY)
        self.assertEqual(config.reasoning_effort, DEFAULT_REASONING_EFFORT)
        self.assertEqual(config.timeout, DEFAULT_TIMEOUT)

        chosen = load_config(
            overrides=ConfigOverrides(
                model="chosen-model",
                base_url="https://flag.test/v1/",
                api_key="flag-key",
            ),
            environ={},
            settings=Path("/nonexistent/agents.toml"),
        )
        self.assertEqual(chosen.model, "chosen-model")
        self.assertEqual(chosen.base_url, "https://flag.test/v1")
        self.assertEqual(chosen.api_key, "flag-key")

    def test_missing_gateway_without_base_url_is_a_config_error(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            broken = root / "agents.toml"
            _ = broken.write_text("[gateway]\n", encoding="utf-8")
            for settings in (root / "missing.toml", broken):
                with self.assertRaises(AutommitError) as raised:
                    _ = load_config(environ={}, settings=settings)
                self.assertEqual(raised.exception.code, "invalid_config")

    def test_fallback_models_come_from_the_environment_without_the_primary(
        self,
    ) -> None:
        base = ConfigOverrides(model="spare", base_url="https://e.test/v1")
        config = load_config(
            overrides=base, environ={"AUTOMMIT_FALLBACK_MODELS": " a, spare ,,b "}
        )
        self.assertEqual(config.fallback_models, ("a", "b"))
        disabled = load_config(overrides=base, environ={"AUTOMMIT_FALLBACK_MODELS": ""})
        self.assertEqual(disabled.fallback_models, ())
        with patch("autommit.config.DEFAULT_FALLBACK_MODELS", ("spare", "backup")):
            chosen = load_config(overrides=base, environ={})
        self.assertEqual(chosen.fallback_models, ("backup",))

    def test_default_does_not_switch_models_on_provider_failure(self) -> None:
        config = load_config(
            overrides=ConfigOverrides(base_url="https://e.test/v1"), environ={}
        )
        self.assertEqual(config.fallback_models, ())

    def test_openai_environment_aliases_are_honored(self) -> None:
        config = load_config(
            overrides=ConfigOverrides(model="alias-model"),
            environ={
                "OPENAI_API_KEY": "openai-key",
                "OPENAI_BASE_URL": "https://openai.test/v1",
            },
        )
        self.assertEqual(config.api_key, "openai-key")
        self.assertEqual(config.base_url, "https://openai.test/v1")

    def test_reasoning_effort_precedence(self) -> None:
        base = ConfigOverrides(model="m", base_url="https://e.test/v1")

        self.assertEqual(
            load_config(overrides=base, environ={}).reasoning_effort,
            DEFAULT_REASONING_EFFORT,
        )
        self.assertEqual(
            load_config(
                overrides=base, environ={"AUTOMMIT_REASONING_EFFORT": "low"}
            ).reasoning_effort,
            "low",
        )
        self.assertEqual(
            load_config(
                overrides=ConfigOverrides(
                    model="m", base_url="https://e.test/v1", reasoning_effort="xhigh"
                ),
                environ={"AUTOMMIT_REASONING_EFFORT": "high"},
            ).reasoning_effort,
            "xhigh",
        )

    def test_plan_schema_publishes_no_count_ceilings(self) -> None:
        plan_properties = _as_dict(PLAN_JSON_SCHEMA["properties"])
        commits = _as_dict(plan_properties["commits"])
        commit_items = _as_dict(commits["items"])
        commit_properties = _as_dict(commit_items["properties"])
        summary = _as_dict(commit_properties["summary"])
        self.assertEqual(summary["maxLength"], MAX_SUBJECT_LENGTH)
        self.assertEqual(MAX_SUBJECT_LENGTH, 72)
        self.assertNotIn("maxItems", commits)
        for name in ("details", "dependencies", "changes"):
            self.assertNotIn("maxItems", _as_dict(commit_properties[name]))
        critic_properties = _as_dict(CRITIC_JSON_SCHEMA["properties"])
        critic_concerns = _as_dict(critic_properties["concerns"])
        self.assertNotIn("maxItems", critic_concerns)


class ModelListingTests(unittest.TestCase):
    """Cover endpoint model discovery."""

    def test_list_models_sorts_and_reports_ids(self) -> None:
        def fetch(url: str) -> HttpResponse:
            self.assertTrue(url.endswith("/v1/models"))
            return HttpResponse(
                200, {"data": [{"id": "z-model"}, {"id": "a-model"}, {"nope": 1}]}
            )

        self.assertEqual(list_models(_request(), fetch=fetch), ("a-model", "z-model"))

    def test_list_models_reports_an_unreachable_endpoint(self) -> None:
        def fetch(url: str) -> HttpResponse:
            del url
            raise OSError("nodename nor servname provided")

        with self.assertRaises(AutommitError) as raised:
            _ = list_models(_request(), fetch=fetch)
        self.assertEqual(raised.exception.code, "provider_error")
        self.assertEqual(raised.exception.exit_code, 1)

    def test_list_models_requires_a_key(self) -> None:
        def fetch(url: str) -> HttpResponse:
            del url
            return HttpResponse(200, {})

        with self.assertRaises(AutommitError) as raised:
            _ = list_models(_request(api_key=None), fetch=fetch)
        self.assertEqual(raised.exception.code, "missing_api_key")

    def test_list_models_reports_provider_errors(self) -> None:
        def fetch(url: str) -> HttpResponse:
            del url
            return HttpResponse(500, {"error": {"message": "boom"}})

        with self.assertRaises(AutommitError) as raised:
            _ = list_models(_request(), fetch=fetch)
        self.assertEqual(raised.exception.code, "provider_error")


if __name__ == "__main__":
    _ = unittest.main()
