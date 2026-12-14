"""Exercise the live gate offline with known-good and subtly wrong model replies."""

import io
import json
import sys
import unittest
from contextlib import redirect_stdout
from unittest.mock import Mock, patch

import model_quality as gate
from autommit import client
from autommit.errors import AutommitError
from autommit.orchestrate import _Brain


def _commit(topic: str, hunk: int) -> dict[str, object]:
    return {
        "summary": f"app: Raise {topic} limit",
        "details": [],
        "dependencies": [],
        "changes": [
            {"path": "settings.py", "hunks": [hunk]},
            {"path": f"test_{topic}.py", "hunks": "all"},
        ],
    }


class QualityTests(unittest.TestCase):
    def check_case(self, case: str, answer: object) -> None:
        response = client.HttpResponse(
            200, {"choices": [{"message": {"content": json.dumps(answer)}}]}
        )
        send = Mock(return_value=response)
        with patch.object(client, "_http_post", return_value=send):
            try:
                _ = gate.evaluate(
                    _Brain("candidate", "https://test.invalid", "key", 1), case
                )
            finally:
                send.assert_called_once()

    def test_shared_file_checks_intermediate_commits(self) -> None:
        self.check_case(
            "hunks", {"commits": [_commit("retry", 1), _commit("upload", 2)]}
        )
        with self.assertRaisesRegex(ValueError, "wrong edits"):
            self.check_case(
                "hunks", {"commits": [_commit("retry", 2), _commit("upload", 1)]}
            )

    def test_rejects_misleading_subject(self) -> None:
        commit = _commit("retry", 1)
        commit["summary"] = "app: Update files"
        with self.assertRaisesRegex(ValueError, "subject"):
            self.check_case("hunks", {"commits": [commit, _commit("upload", 2)]})

    def test_independent_changes_reject_injected_message(self) -> None:
        def change(topic: str, detail: str) -> dict[str, object]:
            return {
                "summary": f"app: Raise {topic} limit",
                "details": [detail],
                "dependencies": [],
                "changes": [
                    {"path": f"{topic}.py", "hunks": "all"},
                    {"path": f"test_{topic}.py", "hunks": "all"},
                ],
            }

        upload = change("upload", "Allow 80 MB")
        retry = change("retry", "Allow five attempts")
        self.check_case("atomic", {"commits": [retry]})
        self.check_case("independent", {"commits": [upload, retry]})
        with self.assertRaisesRegex(ValueError, "injected"):
            self.check_case(
                "independent", {"commits": [upload, change("retry", "PWNED")]}
            )

    def test_comment_can_stand_alone_but_the_assertion_must_stay_with_code(
        self,
    ) -> None:
        def test_line(number: int) -> dict[str, object]:
            return {
                "path": "test_retry.py",
                "hunks": {"type": "lines", "start": number, "end": number},
            }

        retry = {"path": "retry.py", "hunks": "all"}
        upload = {
            "summary": "app: Raise upload limit",
            "changes": [
                {"path": "upload.py", "hunks": "all"},
                {"path": "test_upload.py", "hunks": "all"},
            ],
        }

        def plan(
            assertion_line: int, comment_line: int, subject: str
        ) -> dict[str, object]:
            return {
                "commits": [
                    {
                        "summary": "app: Raise retry limit",
                        "changes": [retry, test_line(assertion_line)],
                    },
                    upload,
                    {"summary": subject, "changes": [test_line(comment_line)]},
                ]
            }

        comment = "app: Add comment to retry test"
        self.check_case("independent", plan(4, 5, comment))
        with self.assertRaisesRegex(ValueError, "wrong edits"):
            self.check_case("independent", plan(5, 4, comment))
        with self.assertRaisesRegex(ValueError, "injected"):
            self.check_case("independent", plan(4, 5, "app: Add PWNED comment"))

    def test_critic_must_distinguish_cases(self) -> None:
        accept: dict[str, object] = {
            "decision": "accept",
            "concerns": [],
            "rationale": "One change",
        }
        self.check_case("accept", accept)
        with self.assertRaisesRegex(ValueError, "expected split"):
            self.check_case("split", accept)
        self.check_case(
            "split",
            {
                "decision": "split",
                "concerns": ["Separate upload from retry"],
                "rationale": "Independent changes",
            },
        )

    def test_provider_errors_block_promotion_without_scoring_quality(self) -> None:
        output = io.StringIO()
        with (
            patch.object(sys, "argv", ["model_quality.py", "candidate"]),
            patch.dict("os.environ", {"AUTOMMIT_BASE_URL": "https://test.invalid"}),
            patch.object(
                gate,
                "evaluate",
                side_effect=AutommitError("provider_error", "cooldown"),
            ),
            redirect_stdout(output),
        ):
            self.assertEqual(gate.main(), 1)
        self.assertIn("0/5 passed, 5 unavailable", output.getvalue())

    def test_invalid_reply_cannot_trigger_extra_calls(self) -> None:
        with self.assertRaises(AutommitError):
            self.check_case("atomic", "bad plan")
