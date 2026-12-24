# pyright: reportUninitializedInstanceVariable=false
"""End-to-end tests for the autommit orchestrator, inventory, and fallback rungs."""

import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import TypeIs, override
from unittest import mock

SKILL_ROOT = Path(__file__).resolve().parents[1]
_ = sys.path.insert(0, str(SKILL_ROOT / "lib"))
from autommit import client
from autommit.client import HttpResponse
from autommit.errors import CancelledError
from autommit.fallback import CommitWork, _rung_plumbing
from autommit.inventory import (
    MAX_DIFF_LINE_CHARS,
    PLAN_SYSTEM,
    CriticEvidence,
    PlannerEvidence,
    build_inventory,
    planner_diff,
    render_critic_prompt,
    render_planner_prompt,
)
from autommit.orchestrate import RunOptions, run_orchestrated
from autommit.proposal import (
    AllSelector,
    CommitChange,
    CommitGroup,
    normalize_proposal,
    parse_file_diffs,
    validate_proposal_coverage,
)
from autommit.transaction import read_recovery_point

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

BROAD_PLAN = {
    "commits": [
        {
            "summary": "Update tracked value broadly",
            "details": ["one", "two"],
            "dependencies": [],
            "changes": [{"path": "tracked.txt", "hunks": "all"}],
        }
    ]
}


def _model_reply(payload: object) -> HttpResponse:
    return HttpResponse(
        200, {"choices": [{"message": {"content": json.dumps(payload)}}]}
    )


_json_loads: Callable[..., object] = json.loads


def _is_dict(val: object) -> TypeIs[dict[str, object]]:
    return isinstance(val, dict)


def _is_list(val: object) -> TypeIs[list[object]]:
    return isinstance(val, list)


def _as_dict(val: object) -> dict[str, object]:
    assert _is_dict(val)
    return val


def _str_tuple(val: object) -> tuple[str, ...]:
    assert _is_list(val)
    return tuple(item for item in val if isinstance(item, str))


def _system_of(request: dict[str, object]) -> str:
    messages = request.get("messages")
    assert _is_list(messages)
    first = messages[0]
    assert _is_dict(first)
    return str(first["content"])


class _Sandbox(unittest.TestCase):
    """Shared disposable repository fixture."""

    temporary_directory: tempfile.TemporaryDirectory[str]
    repo: Path

    @override
    def setUp(self) -> None:
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.repo = Path(self.temporary_directory.name) / "repo"
        self.repo.mkdir()
        _ = self.git("init", "-b", "main")
        _ = self.git("config", "user.email", "autommit@example.test")
        _ = self.git("config", "user.name", "Autommit Test")
        _ = (self.repo / "tracked.txt").write_text("base\n", encoding="utf-8")
        _ = self.git("add", "tracked.txt")
        _ = self.git("commit", "-m", "initial")

    @override
    def tearDown(self) -> None:
        self.temporary_directory.cleanup()

    def git(self, *args: str, cwd: Path | None = None) -> str:
        completed = subprocess.run(
            ["git", *args],
            cwd=cwd or self.repo,
            check=True,
            capture_output=True,
            text=True,
            env={
                **os.environ,
                "GIT_CONFIG_GLOBAL": os.devnull,
                "GIT_CONFIG_NOSYSTEM": "1",
            },
        )
        return completed.stdout

    def stage(self, content: str = "changed\n") -> None:
        _ = (self.repo / "tracked.txt").write_text(content, encoding="utf-8")
        _ = self.git("add", "tracked.txt")

    def prepare(self) -> dict[str, object]:
        """Run the public prepare command so the environment pins apply."""
        completed = subprocess.run(
            [
                "uv",
                "run",
                "--quiet",
                "--script",
                str(SKILL_ROOT / "scripts" / "cli.py"),
                "prepare",
                "--scope",
                "staged",
            ],
            cwd=self.repo,
            check=True,
            capture_output=True,
            text=True,
            env={**os.environ, "GIT_CONFIG_NOSYSTEM": "1", "LC_ALL": "C"},
        )
        payload = _as_dict(_json_loads(completed.stdout))
        return _as_dict(payload["result"])

    def options(
        self,
        *,
        api_key: str | None = "test-key",
        dry_run: bool = False,
        json_output: bool = False,
        post: Callable[[dict[str, object]], HttpResponse] | None = None,
    ) -> RunOptions:
        return RunOptions(
            repo=self.repo,
            scope="auto",
            model="test-model",
            base_url="https://model.test/v1",
            api_key=api_key,
            dry_run=dry_run,
            json_output=json_output,
            post=post,
        )


class OrchestratorTests(_Sandbox):
    """Cover the loop, retries, cancellation, and output modes."""

    def test_dry_run_needs_no_key_and_calls_nothing(self) -> None:
        self.stage()

        def post(payload: dict[str, object]) -> HttpResponse:
            del payload
            raise AssertionError("dry run must not call the model")

        code = run_orchestrated(self.options(dry_run=True, api_key=None, post=post))
        self.assertEqual(code, 0)
        self.assertEqual(self.git("log", "-1", "--format=%s").strip(), "initial")
        self.assertEqual(
            self.git("diff", "--cached", "--name-only").strip(), "tracked.txt"
        )

    def test_full_run_publishes_a_plan_from_the_model(self) -> None:
        self.stage()

        def post(payload: dict[str, object]) -> HttpResponse:
            del payload
            return _model_reply(PLAN)

        code = run_orchestrated(self.options(json_output=True, post=post))
        self.assertEqual(code, 0)
        self.assertEqual(
            self.git("log", "-1", "--format=%s").strip(), "Update tracked value"
        )
        self.assertEqual(self.git("diff", "--cached", "--name-only"), "")
        self.assertEqual(
            (self.repo / "tracked.txt").read_text(encoding="utf-8"), "changed\n"
        )

    def test_orchestrated_commit_applies_full_content_for_truncated_line(
        self,
    ) -> None:
        full_content = "bundle=" + "x" * 50_000 + "\n"
        _ = (self.repo / "bundle.js").write_text(full_content, encoding="utf-8")
        _ = self.git("add", "bundle.js")

        seen_prompts: list[str] = []

        def post(payload: dict[str, object]) -> HttpResponse:
            if "Independent atomicity critic" in _system_of(payload):
                return _model_reply(
                    {
                        "decision": "accept",
                        "concerns": [],
                        "rationale": "Single bundle.",
                    }
                )
            seen_prompts.append(json.dumps(payload))
            plan = {
                "commits": [
                    {
                        "summary": "Add minified bundle",
                        "details": [],
                        "dependencies": [],
                        "changes": [
                            {
                                "path": "bundle.js",
                                "hunks": {"type": "indices", "indices": [1]},
                            }
                        ],
                    }
                ]
            }
            return _model_reply(plan)

        code = run_orchestrated(self.options(json_output=True, post=post))
        self.assertEqual(code, 0)
        self.assertEqual(
            self.git("log", "-1", "--format=%s").strip(), "Add minified bundle"
        )
        self.assertEqual(len(seen_prompts), 1)
        self.assertIn("chars elided]", seen_prompts[0])
        self.assertEqual(
            (self.repo / "bundle.js").read_text(encoding="utf-8"), full_content
        )
        committed = self.git("show", "HEAD:bundle.js")
        self.assertEqual(committed, full_content)

    def test_planner_correction_feeds_the_validation_error(self) -> None:
        self.stage()
        wrong = {
            "commits": [
                {
                    "summary": "Wrong path",
                    "details": [],
                    "dependencies": [],
                    "changes": [{"path": "other.txt", "hunks": "all"}],
                }
            ]
        }
        seen: list[str] = []

        def post(payload: dict[str, object]) -> HttpResponse:
            seen.append(json.dumps(payload))
            return _model_reply(wrong if len(seen) == 1 else PLAN)

        code = run_orchestrated(self.options(json_output=True, post=post))
        self.assertEqual(code, 0)
        self.assertEqual(len(seen), 2)
        self.assertIn("not staged", seen[1])
        self.assertEqual(
            self.git("log", "-1", "--format=%s").strip(), "Update tracked value"
        )

    def test_provider_error_maps_to_exit_one(self) -> None:
        self.stage()
        calls: list[int] = []

        def post(payload: dict[str, object]) -> HttpResponse:
            del payload
            calls.append(1)
            return HttpResponse(403, {"error": {"message": "denied"}})

        code = run_orchestrated(self.options(post=post))
        self.assertEqual(code, 1)
        self.assertEqual(len(calls), 1)
        self.assertEqual(self.git("log", "-1", "--format=%s").strip(), "initial")

    def test_cancellation_exits_130_and_releases_the_lock(self) -> None:
        self.stage()

        def post(payload: dict[str, object]) -> HttpResponse:
            del payload
            raise CancelledError

        code = run_orchestrated(self.options(post=post))
        self.assertEqual(code, 130)
        lock = self.repo / ".git" / "autommit" / "operation.lock"
        self.assertFalse(lock.exists())
        self.assertEqual(self.git("log", "-1", "--format=%s").strip(), "initial")

    def test_critic_accept_publishes_a_broad_single_commit(self) -> None:
        self.stage()

        def post(payload: dict[str, object]) -> HttpResponse:
            if "Independent atomicity critic" in _system_of(payload):
                return _model_reply(
                    {
                        "decision": "accept",
                        "concerns": [],
                        "rationale": "One cohesive behavior.",
                    }
                )
            return _model_reply(BROAD_PLAN)

        code = run_orchestrated(self.options(json_output=True, post=post))
        self.assertEqual(code, 0)
        self.assertEqual(
            self.git("log", "-1", "--format=%s").strip(),
            "Update tracked value broadly",
        )


class InventoryTests(_Sandbox):
    """Cover deterministic evidence rendering."""

    def test_planner_prompt_is_inventory_only(self) -> None:
        self.stage()
        prepared = self.prepare()
        staged = _str_tuple(prepared["staged_files"])
        inventory = build_inventory(self.repo, staged, str(prepared["diff"]))
        self.assertEqual(inventory[0].path, "tracked.txt")
        self.assertEqual(inventory[0].status, "M")
        self.assertEqual([hunk.id for hunk in inventory[0].hunks], [1])

        prompt = render_planner_prompt(
            PlannerEvidence(
                inventory=inventory,
                staged_files=staged,
                repository_context="# policy",
                user_context=("keep it small",),
                correction="previous rejection",
                diff="ZERO-DIFF-SENTINEL",
            )
        )
        self.assertLess(
            prompt.index("CORRECTION REQUIRED"), prompt.index("USER INSTRUCTIONS")
        )
        self.assertIn("ADVISORY POLICY FROM THE TARGET REPOSITORY", prompt)
        self.assertIn("hunk 1:", prompt)
        self.assertIn("ZERO-DIFF-SENTINEL", prompt)
        self.assertLess(
            prompt.index("----- BEGIN CACHED DIFF -----"),
            prompt.index("----- END CACHED DIFF -----"),
        )

    def test_critic_prompt_bounds_the_diff(self) -> None:
        prompt = render_critic_prompt(
            CriticEvidence(
                summary="One",
                details=("a",),
                staged_count=1,
                hunk_count=1,
                diff="x" * 300_000,
            )
        )
        self.assertIn("truncated for this review", prompt)
        self.assertLess(len(prompt), 300_000)


class LargeRefactorTests(_Sandbox):
    """Cover move-only commits, rename rendering, and surfaced plan errors."""

    def commit_file(self, name: str, content: str) -> None:
        path = self.repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        _ = path.write_text(content, encoding="utf-8")
        _ = self.git("add", name)
        _ = self.git("commit", "-m", f"add {name}")

    def move(self, source: str, target: str) -> None:
        (self.repo / target).parent.mkdir(parents=True, exist_ok=True)
        _ = self.git("mv", source, target)

    def test_pure_renames_skip_the_model_and_commit_as_one_move(self) -> None:
        self.commit_file("old/moved.txt", "same\n")
        self.move("old/moved.txt", "new/moved.txt")
        self.stage()
        prompts: list[str] = []

        def post(payload: dict[str, object]) -> HttpResponse:
            prompts.append(json.dumps(payload))
            return _model_reply(PLAN)

        code = run_orchestrated(self.options(json_output=True, post=post))
        self.assertEqual(code, 0)
        self.assertEqual(len(prompts), 1)
        self.assertNotIn("new/moved.txt", prompts[0])
        subjects = self.git("log", "-2", "--format=%s").splitlines()
        self.assertEqual(
            subjects, ["Update tracked value", "Move files without content changes"]
        )
        self.assertEqual(self.git("diff", "--cached", "--name-only"), "")

    def test_move_commit_reuses_the_prefix_of_the_moved_files_history(self) -> None:
        _ = (self.repo / "old").mkdir()
        for subject, content in (
            ("pi: add moved file", "1\n"),
            ("pi: tune moved file", "2\n"),
        ):
            _ = (self.repo / "old/moved.txt").write_text(content, encoding="utf-8")
            _ = self.git("add", "old/moved.txt")
            _ = self.git("commit", "-m", subject)
        for subject in ("docs: other", "ci: other", "docs: more"):
            _ = self.git("commit", "--allow-empty", "-m", subject)
        self.move("old/moved.txt", "new/moved.txt")

        def post(payload: dict[str, object]) -> HttpResponse:
            del payload
            raise AssertionError("a moves-only snapshot must not call the model")

        code = run_orchestrated(self.options(json_output=True, post=post))
        self.assertEqual(code, 0)
        self.assertEqual(
            self.git("log", "-1", "--format=%s").strip(),
            "pi: move files without content changes",
        )

    def test_moves_only_snapshot_needs_no_model(self) -> None:
        self.commit_file("old/moved.txt", "same\n")
        self.move("old/moved.txt", "new/moved.txt")

        def post(payload: dict[str, object]) -> HttpResponse:
            del payload
            raise AssertionError("a moves-only snapshot must not call the model")

        code = run_orchestrated(self.options(json_output=True, post=post))
        self.assertEqual(code, 0)
        self.assertEqual(
            self.git("log", "-1", "--format=%s").strip(),
            "Move files without content changes",
        )

    def test_moving_several_files_needs_no_model_or_critic(self) -> None:
        names = ("a", "b", "c")
        for name in names:
            self.commit_file(
                f"old/{name}.txt", "".join(f"{name} line {i}\n" for i in range(20))
            )
        for name in names:
            self.move(f"old/{name}.txt", f"new/{name}.txt")

        def post(payload: dict[str, object]) -> HttpResponse:
            del payload
            raise AssertionError("a moves-only snapshot must not call a model")

        code = run_orchestrated(self.options(json_output=True, post=post))
        self.assertEqual(code, 0)
        self.assertEqual(
            self.git("log", "-1", "--format=%s").strip(),
            "Move files without content changes",
        )
        moved = self.git("show", "--name-status", "-M", "--format=", "HEAD").split()
        self.assertEqual(moved.count("R100"), 3)
        self.assertEqual(self.git("diff", "--cached", "--name-only"), "")

    def test_several_moves_beside_a_narrow_change_skip_the_critic(self) -> None:
        names = ("a", "b")
        for name in names:
            self.commit_file(
                f"old/{name}.txt", "".join(f"{name} line {i}\n" for i in range(20))
            )
        for name in names:
            self.move(f"old/{name}.txt", f"new/{name}.txt")
        self.stage()

        def post(payload: dict[str, object]) -> HttpResponse:
            if "Independent atomicity critic" in _system_of(payload):
                raise AssertionError("the move-only commit must not trigger the critic")
            return _model_reply(PLAN)

        code = run_orchestrated(self.options(json_output=True, post=post))
        self.assertEqual(code, 0)
        subjects = self.git("log", "-2", "--format=%s").splitlines()
        self.assertEqual(
            subjects, ["Update tracked value", "Move files without content changes"]
        )

    def test_critic_still_judges_the_model_commit_next_to_moves(self) -> None:
        self.commit_file("old/moved.txt", "same\n")
        self.move("old/moved.txt", "new/moved.txt")
        self.stage()
        critic_calls: list[int] = []

        def post(payload: dict[str, object]) -> HttpResponse:
            if "Independent atomicity critic" in _system_of(payload):
                critic_calls.append(1)
                return _model_reply(
                    {"decision": "accept", "concerns": [], "rationale": "One."}
                )
            return _model_reply(BROAD_PLAN)

        code = run_orchestrated(self.options(json_output=True, post=post))
        self.assertEqual(code, 0)
        self.assertEqual(len(critic_calls), 1)

    def test_partial_rename_renders_its_source(self) -> None:
        self.commit_file("original.txt", "".join(f"line {n}\n" for n in range(20)))
        _ = self.git("mv", "original.txt", "renamed.txt")
        path = self.repo / "renamed.txt"
        _ = path.write_text(
            path.read_text(encoding="utf-8").replace("line 3\n", "line three\n"),
            encoding="utf-8",
        )
        _ = self.git("add", "renamed.txt")
        prepared = self.prepare()
        staged = _str_tuple(prepared["staged_files"])
        inventory = build_inventory(self.repo, staged, str(prepared["diff"]))
        prompt = render_planner_prompt(
            PlannerEvidence(
                inventory=inventory,
                staged_files=staged,
                repository_context="",
                user_context=(),
                correction=None,
                diff=str(prepared["diff"]),
            )
        )
        self.assertIn("- renamed.txt <- original.txt [R] (rename)", prompt)
        self.assertFalse(inventory[0].is_pure_rename)

    def test_hunkless_file_selector_is_coerced_to_all(self) -> None:
        _ = (self.repo / "marker").write_text("", encoding="utf-8")
        _ = self.git("add", "marker")
        partial = {
            "commits": [
                {
                    "summary": "Add marker",
                    "details": [],
                    "dependencies": [],
                    "changes": [
                        {"path": "marker", "hunks": {"type": "indices", "indices": [1]}}
                    ],
                }
            ]
        }

        def post(payload: dict[str, object]) -> HttpResponse:
            del payload
            return _model_reply(partial)

        code = run_orchestrated(self.options(json_output=True, post=post))
        self.assertEqual(code, 0)
        self.assertEqual(self.git("log", "-1", "--format=%s").strip(), "Add marker")

    def test_edited_rename_move_then_two_exact_line_commits(self) -> None:
        base = "".join(f"line {n}\n" for n in range(20))
        self.commit_file("original.txt", base)
        self.move("original.txt", "renamed.txt")
        first = base.replace("line 15\n", "FIFTEEN\n")
        final = first.replace("line 3\n", "THREE\n")
        _ = (self.repo / "renamed.txt").write_text(final, encoding="utf-8")
        _ = self.git("add", "renamed.txt")
        self.assertIn("R", self.git("diff", "--cached", "--name-status"))
        plan = {
            "commits": [
                {
                    "summary": "Edit later line",
                    "changes": [
                        {
                            "path": "renamed.txt",
                            "hunks": {"type": "lines", "start": 16, "end": 16},
                        }
                    ],
                },
                {
                    "summary": "Edit earlier line",
                    "changes": [
                        {
                            "path": "renamed.txt",
                            "hunks": {"type": "lines", "start": 4, "end": 4},
                        }
                    ],
                },
            ]
        }

        def post(payload: dict[str, object]) -> HttpResponse:
            del payload
            return _model_reply(plan)

        self.assertEqual(run_orchestrated(self.options(post=post)), 0)
        commits = self.git("log", "-3", "--reverse", "--format=%H").splitlines()
        for commit, image in zip(commits, (base, first, final), strict=True):
            self.assertEqual(self.git("show", f"{commit}:renamed.txt"), image)
            self.assertNotIn("original.txt", self.git("ls-tree", "--name-only", commit))

    def test_undetected_rename_delete_add_exact_commits(self) -> None:
        self.commit_file("original.txt", "old content\n")
        self.move("original.txt", "renamed.txt")
        _ = (self.repo / "renamed.txt").write_text(
            "unrelated replacement\n", encoding="utf-8"
        )
        _ = self.git("add", "--all")
        self.assertNotIn("R", self.git("diff", "--cached", "--name-status"))
        plan = {
            "commits": [
                {
                    "summary": "Delete old file",
                    "changes": [{"path": "original.txt", "hunks": "all"}],
                },
                {
                    "summary": "Add new file",
                    "changes": [{"path": "renamed.txt", "hunks": "all"}],
                },
            ]
        }

        def post(payload: dict[str, object]) -> HttpResponse:
            del payload
            return _model_reply(plan)

        self.assertEqual(run_orchestrated(self.options(post=post)), 0)
        self.assertNotIn("original.txt", self.git("ls-tree", "--name-only", "HEAD~1"))
        self.assertNotIn("renamed.txt", self.git("ls-tree", "--name-only", "HEAD~1"))
        self.assertEqual(
            self.git("show", "HEAD:renamed.txt"), "unrelated replacement\n"
        )
        self.assertNotIn("original.txt", self.git("ls-tree", "--name-only", "HEAD"))

    def test_partial_selection_of_an_edited_rename_is_valid(self) -> None:
        self.commit_file("original.txt", "".join(f"line {n}\n" for n in range(20)))
        self.move("original.txt", "renamed.txt")
        path = self.repo / "renamed.txt"
        _ = path.write_text(
            path.read_text(encoding="utf-8").replace("line 3\n", "line three\n"),
            encoding="utf-8",
        )
        _ = self.git("add", "renamed.txt")
        diff = self.git("diff", "--cached")
        proposal = normalize_proposal(
            {
                "commits": [
                    {
                        "summary": "Rename",
                        "details": [],
                        "dependencies": [],
                        "changes": [
                            {
                                "path": "renamed.txt",
                                "hunks": {"type": "indices", "indices": [1]},
                            }
                        ],
                    }
                ]
            }
        )
        errors = validate_proposal_coverage(
            proposal, ("renamed.txt",), parse_file_diffs(diff)
        )
        self.assertEqual(errors, ())

    def test_exhausted_attempts_surface_the_last_error(self) -> None:
        self.stage()
        wrong = {
            "commits": [
                {
                    "summary": "Wrong path",
                    "details": [],
                    "dependencies": [],
                    "changes": [{"path": "other.txt", "hunks": "all"}],
                }
            ]
        }

        def post(payload: dict[str, object]) -> HttpResponse:
            del payload
            return _model_reply(wrong)

        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = run_orchestrated(self.options(post=post))
        self.assertNotEqual(code, 0)
        self.assertIn("Last error: Invalid split plan", err.getvalue())
        self.assertIn("file is not staged: other.txt", err.getvalue())


class ProgressAndEfficiencyTests(_Sandbox):
    """Cover per-request progress, timeout fail-fast, and prompt trimming."""

    def test_heartbeat_reports_while_the_model_is_slow(self) -> None:
        self.stage()

        def post(payload: dict[str, object]) -> HttpResponse:
            del payload
            time.sleep(0.2)
            return _model_reply(PLAN)

        err = io.StringIO()
        with (
            mock.patch.object(client, "HEARTBEAT_SECONDS", 0.05),
            contextlib.redirect_stdout(io.StringIO()),
            contextlib.redirect_stderr(err),
        ):
            code = run_orchestrated(self.options(post=post))
        self.assertEqual(code, 0)
        self.assertIn("Planning (attempt 1/3): sending (json_schema)", err.getvalue())
        self.assertIn("Planning (attempt 1/3): waiting on model (", err.getvalue())

    def test_timeout_fails_fast_without_resending(self) -> None:
        self.stage()
        calls: list[int] = []

        def post(payload: dict[str, object]) -> HttpResponse:
            del payload
            calls.append(1)
            raise TimeoutError

        err = io.StringIO()
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(err):
            code = run_orchestrated(self.options(post=post))
        self.assertEqual(code, 1)
        self.assertEqual(len(calls), 1)
        self.assertIn("raise --timeout", err.getvalue())

    def test_invalid_plan_shape_goes_to_correction_not_other_formats(self) -> None:
        self.stage()
        long_subject = {
            "commits": [
                {
                    "summary": "x" * 80,
                    "details": [],
                    "dependencies": [],
                    "changes": [{"path": "tracked.txt", "hunks": "all"}],
                }
            ]
        }
        seen: list[str] = []

        def post(payload: dict[str, object]) -> HttpResponse:
            seen.append(json.dumps(payload))
            return _model_reply(long_subject if len(seen) == 1 else PLAN)

        code = run_orchestrated(self.options(json_output=True, post=post))
        self.assertEqual(code, 0)
        self.assertEqual(len(seen), 2)
        self.assertIn("json_schema", seen[1])
        self.assertIn("CORRECTION REQUIRED", seen[1])

    def test_split_retries_keep_the_critic_concerns(self) -> None:
        self.stage()
        replans: list[str] = []

        def post(payload: dict[str, object]) -> HttpResponse:
            if "Independent atomicity critic" in _system_of(payload):
                return _model_reply(
                    {
                        "decision": "split",
                        "concerns": ["UNIQUE-CONCERN-MARKER"],
                        "rationale": "Two behaviors.",
                    }
                )
            body = json.dumps(payload)
            if "CORRECTION REQUIRED" in body:
                replans.append(body)
            return _model_reply(BROAD_PLAN)

        code = run_orchestrated(self.options(json_output=True, post=post))
        self.assertNotEqual(code, 0)
        self.assertEqual(len(replans), 3)
        for body in replans:
            self.assertIn("UNIQUE-CONCERN-MARKER", body)
        self.assertIn("Your previous plan was rejected", replans[-1])

    def test_whole_file_selected_twice_is_kept_once(self) -> None:
        _ = (self.repo / "other.txt").write_text("other\n", encoding="utf-8")
        _ = self.git("add", "other.txt")
        self.stage()
        duplicated = {
            "commits": [
                {
                    "summary": "Update tracked value",
                    "details": [],
                    "dependencies": [],
                    "changes": [{"path": "tracked.txt", "hunks": "all"}],
                },
                {
                    "summary": "Add other file",
                    "details": [],
                    "dependencies": [0],
                    "changes": [
                        {"path": "other.txt", "hunks": "all"},
                        {"path": "tracked.txt", "hunks": [1]},
                    ],
                },
                {
                    "summary": "Only a duplicate",
                    "details": [],
                    "dependencies": [],
                    "changes": [{"path": "tracked.txt", "hunks": "all"}],
                },
            ]
        }

        def post(payload: dict[str, object]) -> HttpResponse:
            del payload
            return _model_reply(duplicated)

        code = run_orchestrated(self.options(json_output=True, post=post))
        self.assertEqual(code, 0)
        subjects = self.git("log", "-2", "--format=%s").splitlines()
        self.assertEqual(subjects, ["Add other file", "Update tracked value"])
        self.assertEqual(self.git("diff", "--cached", "--name-only"), "")

    def test_apply_count_reports_the_critic_replan(self) -> None:
        _ = (self.repo / "other.txt").write_text("other\n", encoding="utf-8")
        _ = self.git("add", "other.txt")
        self.stage()
        broad = {
            "commits": [
                {
                    "summary": "Change two things",
                    "details": ["one", "two"],
                    "dependencies": [],
                    "changes": [
                        {"path": "tracked.txt", "hunks": "all"},
                        {"path": "other.txt", "hunks": "all"},
                    ],
                }
            ]
        }
        split = {
            "commits": [
                {
                    "summary": "Update tracked value",
                    "details": [],
                    "dependencies": [],
                    "changes": [{"path": "tracked.txt", "hunks": "all"}],
                },
                {
                    "summary": "Add other file",
                    "details": [],
                    "dependencies": [],
                    "changes": [{"path": "other.txt", "hunks": "all"}],
                },
            ]
        }

        def post(payload: dict[str, object]) -> HttpResponse:
            if "Independent atomicity critic" in _system_of(payload):
                return _model_reply(
                    {"decision": "split", "concerns": ["a", "b"], "rationale": "Two."}
                )
            return _model_reply(
                split if "CORRECTION REQUIRED" in json.dumps(payload) else broad
            )

        err = io.StringIO()
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(err):
            code = run_orchestrated(self.options(post=post))
        self.assertEqual(code, 0)
        self.assertIn("Applying 2 commit(s)...", err.getvalue())

    def test_planner_diff_keeps_only_the_head_of_a_deleted_file(self) -> None:
        lines = "".join(f"line {n}\n" for n in range(200))
        _ = (self.repo / "gone.txt").write_text(lines, encoding="utf-8")
        _ = self.git("add", "gone.txt")
        _ = self.git("commit", "-m", "add gone")
        _ = self.git("rm", "-q", "gone.txt")
        diff = self.git("diff", "--cached")
        trimmed = planner_diff(diff, frozenset())
        self.assertIn("-line 39\n", trimmed)
        self.assertNotIn("-line 40\n", trimmed)
        self.assertIn("[160 more deleted line(s) omitted]", trimmed)

    def test_planner_diff_omits_binary_patch_payloads(self) -> None:
        payload = bytes(range(256)) * 40
        _ = (self.repo / "blob.bin").write_bytes(payload)
        _ = (self.repo / "gone.bin").write_bytes(b"\x00gone" * 2_000)
        _ = self.git("add", ".")
        _ = self.git("commit", "-m", "add blobs")
        (self.repo / "gone.bin").unlink()
        _ = (self.repo / "blob.bin").write_bytes(payload[::-1])
        _ = (self.repo / "new.bin").write_bytes(payload)
        _ = (self.repo / "tracked.txt").write_text("next\n", encoding="utf-8")
        _ = self.git("add", ".")
        diff = self.git("diff", "--cached", "--binary")
        self.assertIn("GIT binary patch\n", diff)

        trimmed = planner_diff(diff, frozenset())

        self.assertNotRegex(trimmed, r"(?m)^(literal|delta) \d+$")
        self.assertEqual(trimmed.count("[binary content omitted]"), 3)
        self.assertIn("diff --git a/blob.bin b/blob.bin\n", trimmed)
        self.assertIn("diff --git a/gone.bin b/gone.bin\n", trimmed)
        self.assertIn("diff --git a/new.bin b/new.bin\n", trimmed)
        self.assertIn("+next\n", trimmed)

    def test_planner_diff_truncates_long_diff_content_lines(self) -> None:
        initial = "initial " + "a" * 50_000 + "\n"
        _ = (self.repo / "minified.js").write_text(initial, encoding="utf-8")
        _ = self.git("add", "minified.js")
        _ = self.git("commit", "-m", "add minified")

        updated = "updated " + "b" * 50_000 + "\n"
        _ = (self.repo / "minified.js").write_text(updated, encoding="utf-8")
        _ = self.git("add", "minified.js")

        raw_diff = self.git("diff", "--cached")
        trimmed = planner_diff(raw_diff, frozenset())

        raw_lines = raw_diff.split("\n")
        trimmed_lines = trimmed.split("\n")
        self.assertEqual(len(trimmed_lines), len(raw_lines))

        self.assertIn("diff --git a/minified.js b/minified.js\n", trimmed)
        self.assertIn("--- a/minified.js\n", trimmed)
        self.assertIn("+++ b/minified.js\n", trimmed)
        self.assertIn("@@ -1 +1 @@\n", trimmed)

        long_lines = [
            line
            for line in trimmed_lines
            if line.startswith(("-", "+")) and not line.startswith(("---", "+++"))
        ]
        self.assertTrue(long_lines)
        for line in long_lines:
            self.assertIn("chars elided]", line)
            marker_start = line.index("… [")
            self.assertLessEqual(marker_start, MAX_DIFF_LINE_CHARS)
            elision_marker = line[marker_start:]
            self.assertLessEqual(len(line), MAX_DIFF_LINE_CHARS + len(elision_marker))


class PlumbingRungTests(_Sandbox):
    """Cover the third fallback rung against a staged snapshot."""

    def test_plumbing_rung_reproduces_the_staged_snapshot(self) -> None:
        _ = (self.repo / "doomed.txt").write_text("doomed\n", encoding="utf-8")
        _ = self.git("add", "doomed.txt")
        _ = self.git("commit", "-m", "add doomed")
        (self.repo / "doomed.txt").unlink()
        _ = (self.repo / "added.txt").write_text("added\n", encoding="utf-8")
        self.stage("changed\n")
        _ = self.git("add", "--all")
        index_tree = self.git("write-tree").strip()
        worktree = Path(self.temporary_directory.name) / "wt"
        _ = self.git("worktree", "add", "--detach", str(worktree), "HEAD")
        work = CommitWork(
            repo=self.repo,
            worktree=worktree,
            patch_dir=Path(self.temporary_directory.name),
            index_tree=index_tree,
            ref="refs/heads/main",
            before=self.git("rev-parse", "HEAD").strip(),
            staged_diff=self.git("diff", "--cached"),
            zero_diff=self.git("diff", "--cached", "--unified=0"),
        )
        group = CommitGroup(
            summary="Plumbing",
            details=(),
            changes=(
                CommitChange("tracked.txt", AllSelector()),
                CommitChange("added.txt", AllSelector()),
                CommitChange("doomed.txt", AllSelector()),
            ),
            dependencies=(),
        )
        detail = _rung_plumbing(work, group)
        self.assertEqual(detail, "")
        staged = self.git("diff", "--cached", "--name-status", cwd=worktree).strip()
        self.assertEqual(staged, "A\tadded.txt\nD\tdoomed.txt\nM\ttracked.txt")
        self.assertEqual(
            (worktree / "tracked.txt").read_text(encoding="utf-8"), "changed\n"
        )
        self.assertEqual(
            (worktree / "added.txt").read_text(encoding="utf-8"), "added\n"
        )
        self.assertFalse((worktree / "doomed.txt").exists())
        self.assertIsNone(read_recovery_point(self.repo / ".git"))


class ProgressFeedbackTests(_Sandbox):
    """Cover the human progress lines and the local-commit summary wording."""

    def test_human_progress_goes_to_stderr_and_the_summary_says_created(self) -> None:
        self.stage()

        def post(payload: dict[str, object]) -> HttpResponse:
            del payload
            return _model_reply(PLAN)

        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = run_orchestrated(self.options(post=post))

        self.assertEqual(code, 0)
        self.assertIn("Planning...", err.getvalue())
        self.assertIn("Applying 1 commit(s)...", err.getvalue())
        self.assertIn("Created 1 commit(s) on", out.getvalue())
        self.assertNotIn("Published", out.getvalue() + err.getvalue())

    def test_json_mode_emits_one_line_and_no_progress(self) -> None:
        self.stage()

        def post(payload: dict[str, object]) -> HttpResponse:
            del payload
            return _model_reply(PLAN)

        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = run_orchestrated(self.options(json_output=True, post=post))

        self.assertEqual(code, 0)
        self.assertEqual(len(out.getvalue().splitlines()), 1)
        self.assertEqual(err.getvalue(), "")

    def test_dry_run_prints_no_progress(self) -> None:
        self.stage()

        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = run_orchestrated(self.options(dry_run=True))

        self.assertEqual(code, 0)
        self.assertEqual(err.getvalue(), "")


def _no_model(payload: dict[str, object]) -> HttpResponse:
    del payload
    raise AssertionError("a refused pre-commit gate must not call the model")


def _plan_reply(payload: dict[str, object]) -> HttpResponse:
    del payload
    return _model_reply(PLAN)


class PreCommitGateTests(_Sandbox):
    """Run the repository pre-commit gate on the staged state before planning."""

    def hook(self, body: str, *, directory: Path | None = None) -> Path:
        hooks = directory or self.repo / ".git" / "hooks"
        hooks.mkdir(parents=True, exist_ok=True)
        path = hooks / "pre-commit"
        _ = path.write_text(f"#!/bin/sh\n{body}\n", encoding="utf-8")
        path.chmod(0o755)
        return path

    def run_gate(
        self, *, dry_run: bool = False, no_verify: bool = False
    ) -> tuple[int, str]:
        options = replace(
            self.options(
                dry_run=dry_run,
                json_output=True,
                post=_plan_reply if no_verify else _no_model,
            ),
            no_verify=no_verify,
        )
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = run_orchestrated(options)
        return code, out.getvalue() + err.getvalue()

    def assert_refused(self, code: int, output: str, evidence: str) -> None:
        self.assertEqual(code, 4, output)
        error = _as_dict(_as_dict(_json_loads(output))["error"])
        self.assertEqual(error["code"], "hook_failed")
        self.assertIn(evidence, str(error["message"]))
        self.assertEqual(self.git("log", "--format=%s").strip(), "initial")
        self.assertEqual(
            self.git("diff", "--cached", "--name-only").strip(), "tracked.txt"
        )

    def test_staged_trailing_whitespace_refuses_without_commits(self) -> None:
        self.stage("changed \n")
        code, output = self.run_gate()
        self.assert_refused(code, output, "trailing whitespace")

    def test_dry_run_runs_the_gate_too(self) -> None:
        self.stage("changed \n")
        code, output = self.run_gate(dry_run=True)
        self.assert_refused(code, output, "trailing whitespace")

    def test_failing_pre_commit_hook_refuses_with_its_output(self) -> None:
        _ = self.hook("echo 'blocked by repository policy' >&2\nexit 1")
        self.stage()
        code, output = self.run_gate()
        self.assert_refused(code, output, "blocked by repository policy")

    def test_hook_under_core_hooks_path_is_honored(self) -> None:
        _ = self.hook(
            "echo 'custom hooks path' >&2\nexit 1", directory=self.repo / ".hooks"
        )
        _ = self.git("config", "core.hooksPath", ".hooks")
        self.stage()
        code, output = self.run_gate()
        self.assert_refused(code, output, "custom hooks path")

    def test_passing_hook_runs_once_in_the_repository_root(self) -> None:
        marker = Path(self.temporary_directory.name) / "hook-runs.txt"
        _ = self.hook(f'pwd >> "{marker}"')
        self.stage()

        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = run_orchestrated(self.options(json_output=True, post=_plan_reply))

        self.assertEqual(code, 0, out.getvalue())
        self.assertEqual(
            self.git("log", "-1", "--format=%s").strip(), "Update tracked value"
        )
        runs = marker.read_text(encoding="utf-8").splitlines()
        # once on the real staged state; temporary-worktree commits stay hook-free
        self.assertEqual([Path(run).resolve() for run in runs], [self.repo.resolve()])

    def test_non_executable_hook_is_ignored(self) -> None:
        self.hook("exit 1").chmod(0o644)
        self.stage()
        code, output = self.run_gate(no_verify=False, dry_run=True)
        self.assertEqual(code, 0, output)

    def test_no_verify_skips_the_gate(self) -> None:
        _ = self.hook("exit 1")
        self.stage("changed \n")
        code, output = self.run_gate(no_verify=True)
        self.assertEqual(code, 0, output)
        self.assertEqual(
            self.git("log", "-1", "--format=%s").strip(), "Update tracked value"
        )


class ModelContractTests(unittest.TestCase):
    """Keep the runtime prompts and their documented mirror in step."""

    def test_planner_contract_keeps_policy_subjects_and_opinionated_limits(
        self,
    ) -> None:
        self.assertIn("matching the target repository's policy", PLAN_SYSTEM)
        self.assertIn("subject prefixes, scopes, and language", PLAN_SYSTEM)
        self.assertIn("NEVER more than 72", PLAN_SYSTEM)
        self.assertIn("the count is never limited", PLAN_SYSTEM)
        self.assertIn("RFC 2119", PLAN_SYSTEM)

    def test_documented_planner_mirror_carries_the_same_rules(self) -> None:
        mirror = (SKILL_ROOT / "references" / "prompts.md").read_text(encoding="utf-8")

        self.assertIn("matching the target repository's policy", mirror)
        self.assertIn("subject prefixes, scopes, and language", mirror)
        self.assertIn("NEVER more than 72", mirror)
        self.assertIn("the count is never limited", mirror)


if __name__ == "__main__":
    _ = unittest.main()
