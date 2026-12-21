"""Exercise landing through the public CLI and real Git repositories."""

import json
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import cast, final

import pytest

CLI = Path(__file__).resolve().parents[1] / "scripts" / "cli.py"
FAKE_GH = """#!{python}
import json, os, subprocess, sys
from pathlib import Path
SETTLE_POLLS = 3
UNREQUIRED = ["optional", "optional_failed", "run_gap", "late"]
root = Path(os.environ["FIXTURE"])
config = json.loads((root / "config.json").read_text())
statefile = root / "state.json"
state = (json.loads(statefile.read_text()) if statefile.exists()
         else {{"queued": False, "updated": False, "polls": 0}})
args = sys.argv[1:]
with (root / "commands.jsonl").open("a") as out:
    out.write(json.dumps(args) + "\\n")
def git(*args):
    return subprocess.check_output(
        ["git", "--git-dir", str(root / "origin.git"), *args], text=True).strip()
if args[:2] == ["repo", "view"]:
    print(json.dumps({{"nameWithOwner": "owner/repo"}}))
elif args[:2] == ["run", "list"]:
    state["runs"] = state.get("runs", 0) + 1
    status = "completed"
    if config["scenario"] in UNREQUIRED and state["runs"] <= SETTLE_POLLS:
        status = "in_progress"
    conclusion = "startup_failure" if config["scenario"] == "startup_failure" else ""
    known = config["scenario"] in [*UNREQUIRED, "startup_failure"]
    if config["scenario"] == "late" and state["runs"] == 1:
        known = False
    print(json.dumps([{{"status": status, "conclusion": conclusion,
        "url": "https://example.test/run/43"}}] if known else []))
elif args[:2] == ["pr", "checks"] and config["scenario"] == "checks_denied":
    sys.exit("gh: Resource not accessible (HTTP 403)")
elif (args[:2] == ["pr", "checks"] and "--required" in args
        and config["scenario"] in [*UNREQUIRED, "no_ci", "startup_failure"]):
    sys.exit("no required checks reported on the 'topic' branch")
elif args[:2] == ["pr", "checks"] and (
        config["scenario"] in ["no_ci", "startup_failure"]
        or (config["scenario"] == "late" and state["runs"] == 1)):
    sys.exit("no checks reported on the 'topic' branch")
elif args[:2] == ["pr", "checks"] and config["scenario"] in UNREQUIRED:
    settled = state.get("runs", 0) >= SETTLE_POLLS
    bucket = "pass" if settled or config["scenario"] == "run_gap" else "pending"
    if settled and config["scenario"] == "optional_failed":
        bucket = "fail"
    print(json.dumps([{{"name": "optional", "bucket": bucket,
        "link": "https://example.test/run/43"}}]))
elif args[:2] == ["pr", "checks"]:
    if config["scenario"] == "stack_during_checks":
        state["stacked"] = True
        statefile.write_text(json.dumps(state))
    failed = config["scenario"] == "failed"
    print(json.dumps([{{"name": "CI required",
        "bucket": "fail" if failed else "pass",
        "link": "https://example.test/run/42"}}]))
elif args[:2] == ["pr", "merge"]:
    state["queued"] = True
    if config["scenario"] == "uncertain":
        statefile.write_text(json.dumps(state))
        sys.exit(1)
elif args[:3] == ["api", "--method", "GET"]:
    if config["scenario"] == "stacks_unavailable":
        print(json.dumps({{"message": "Not Found", "status": "404"}}))
        sys.exit("gh: Not Found (HTTP 404)")
    if config["scenario"] == "stacks_forbidden":
        print(json.dumps({{"message": "Resource not accessible", "status": "403"}}))
        sys.exit("gh: Resource not accessible (HTTP 403)")
    print(json.dumps([{{"number": 9, "pull_requests": [{{"number": 5}},
        {{"number": 7}}]}}] if config["scenario"] == "native_stack"
        or state.get("stacked") else []))
elif args[:2] == ["api", "-X"]:
    state["updated"] = True
    state["queued"] = False
    tree = git("rev-parse", "main^{{tree}}")
    new = subprocess.check_output(["git", "--git-dir", str(root / "origin.git"),
        "commit-tree", tree, "-p", config["head"]],
        input="Rebased\\n", text=True).strip()
    git("update-ref", "refs/heads/topic", new)
    state["head"] = new
elif args[:2] == ["pr", "view"]:
    state["polls"] += int(state["queued"])
    scenario = config["scenario"]
    merged = (state["queued"] and state["polls"] >= 2
        and scenario not in ["failed", "timeout", "closed", "dirty"]
        and (scenario != "behind" or state["updated"]))
    head = state.get("head", config["head"])
    if merged:
        git("update-ref", "refs/heads/main", head)
    if merged and scenario == "remote_deleted":
        git("update-ref", "-d", "refs/heads/topic")
    print(json.dumps({{"number": 7, "title": "Scoped change",
        "headRefName": "topic",
        "headRefOid": "0" * 40 if scenario == "mismatch" else head,
        "baseRefName": config.get("base", "main"),
        "state": "MERGED" if merged else "CLOSED" if scenario == "closed" else "OPEN",
        "mergeStateStatus": "DIRTY" if scenario == "dirty"
            else "BEHIND" if scenario == "behind"
            and not state["updated"] else "CLEAN",
        "autoMergeRequest": {{"mergeMethod": "MERGE"}} if state["queued"] else None,
        "statusCheckRollup": [], "isCrossRepository": False}}))
else:
    sys.exit("unexpected gh command: " + repr(args))
statefile.write_text(json.dumps(state))
"""


@final
class Repository:
    """Temporary real repository with a scripted GitHub boundary."""

    def __init__(self, root: Path) -> None:
        """Create the repository, branch, worktree, and fake executable."""
        self.root = root
        self.repo = root / "repo"
        self.worktree = root / "task"
        self.env = os.environ | {
            "HOME": str(root),
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_AUTHOR_NAME": "Test",
            "GIT_AUTHOR_EMAIL": "test@example.test",
            "GIT_COMMITTER_NAME": "Test",
            "GIT_COMMITTER_EMAIL": "test@example.test",
            "FIXTURE": str(root),
            "PATH": str(root / "bin") + os.pathsep + os.environ["PATH"],
        }
        self.repo.mkdir()
        _ = self.git("init", "--bare", str(root / "origin.git"))
        _ = self.git("init", "-b", "main")
        _ = self.git("commit", "--allow-empty", "-m", "Base")
        _ = self.git("remote", "add", "origin", str(root / "origin.git"))
        _ = self.git("push", "origin", "main")
        _ = self.git("worktree", "add", "-b", "topic", str(self.worktree))
        _ = self.git("-C", str(self.worktree), "commit", "--allow-empty", "-m", "Task")
        self.head = self.git("rev-parse", "topic")
        _ = self.git("push", "origin", "topic")
        (root / "bin").mkdir()
        fake = root / "bin" / "gh"
        _ = fake.write_text(FAKE_GH.format(python=sys.executable), encoding="utf-8")
        fake.chmod(0o755)

    def git(self, *args: str) -> str:
        """Run real Git in the fixture."""
        return subprocess.check_output(
            ["git", *args],
            cwd=self.repo,
            env=self.env,
            text=True,
            stderr=subprocess.DEVNULL,
        ).strip()

    def land(self, scenario: str, *args: str) -> subprocess.CompletedProcess[str]:
        """Run the public entry point with a scripted remote state."""
        _ = (self.root / "config.json").write_text(
            json.dumps({"scenario": scenario, "head": self.head}), encoding="utf-8"
        )
        return subprocess.run(
            [
                sys.executable,
                str(CLI),
                "7",
                "--repo",
                "owner/repo",
                "--worktree",
                str(self.worktree),
                "--timeout",
                "30",
                "--interval",
                "0.01",
                *args,
            ],
            cwd=self.worktree,
            env=self.env,
            capture_output=True,
            text=True,
            check=False,
        )

    def commands(self) -> list[list[str]]:
        """Read the command evidence recorded at the remote boundary."""
        return [
            cast("list[str]", json.loads(line))
            for line in (self.root / "commands.jsonl")
            .read_text(encoding="utf-8")
            .splitlines()
        ]

    def assert_preserved(self) -> None:
        """Assert that failure retains both branches and the checkout."""
        assert self.worktree.is_dir()
        assert self.git("rev-parse", "topic") == self.head
        assert (
            self.git("ls-remote", "origin", "refs/heads/topic").split()[0] == self.head
        )


@pytest.fixture
def repository(tmp_path: Path) -> Repository:
    """Provide an isolated real Git repository."""
    return Repository(tmp_path)


def test_failed_check_preserves_branch_and_worktree(repository: Repository) -> None:
    """Regression: failed CI must never fall through into cleanup."""
    result = repository.land("failed")
    assert result.returncode == 1
    repository.assert_preserved()
    assert "CI required" in result.stderr
    assert "https://example.test/run/42" in result.stderr


def test_merge_conflicts_stop_without_cleanup(repository: Repository) -> None:
    """Conflicting PRs fail promptly instead of polling until the deadline."""
    timeout = 5
    started = time.monotonic()
    result = repository.land("dirty", "--timeout", str(timeout))
    elapsed = time.monotonic() - started
    assert result.returncode == 1
    assert "merge conflicts" in result.stderr.lower()
    repository.assert_preserved()
    assert elapsed < timeout


@pytest.mark.parametrize("scenario", ["native_stack", "stack_during_checks"])
def test_native_stack_does_not_merge_or_clean_up(
    repository: Repository, scenario: str
) -> None:
    """An isolated-PR landing must never merge layers of a native stack."""
    result = repository.land(scenario)
    assert result.returncode == 1
    assert "native stack" in result.stderr
    repository.assert_preserved()
    assert not any(
        c[:2] == ["pr", "merge"] or c[:2] == ["api", "-X"]
        for c in repository.commands()
    )


def test_stack_capability_is_optional(repository: Repository) -> None:
    """An unavailable stacks API does not prevent ordinary PR delivery."""
    result = repository.land("stacks_unavailable")
    assert result.returncode == 0, result.stderr
    assert not repository.worktree.exists()
    assert repository.git("branch", "--list", "topic") == ""
    assert not any(c[0] in {"extension", "stack"} for c in repository.commands())


def test_unknown_stack_membership_preserves_state(repository: Repository) -> None:
    """An access failure is not evidence that the target has no stack."""
    result = repository.land("stacks_forbidden")
    assert result.returncode == 1
    assert "Resource not accessible" in result.stderr
    repository.assert_preserved()
    assert not any(c[:2] == ["pr", "merge"] for c in repository.commands())


@pytest.mark.parametrize("scenario", ["closed", "mismatch", "timeout"])
def test_stops_without_cleanup(repository: Repository, scenario: str) -> None:
    """Terminal errors and a bounded wait retain all task state."""
    result = repository.land(
        scenario, "--timeout", "0.5" if scenario == "timeout" else "2"
    )
    assert result.returncode == 1
    repository.assert_preserved()
    assert {"closed": "CLOSED", "mismatch": "Head mismatch", "timeout": "timed out"}[
        scenario
    ] in result.stderr
    if scenario == "mismatch":
        assert not any(c[:2] == ["pr", "merge"] for c in repository.commands())


@pytest.mark.parametrize(
    "scenario",
    ["clean", "behind", "uncertain", "remote_deleted", "optional", "no_ci"],
)
def test_merge_then_cleanup(repository: Repository, scenario: str) -> None:
    """Only merged PRs remove the worktree and both branch refs."""
    result = repository.land(scenario)
    assert result.returncode == 0, result.stderr
    assert not repository.worktree.exists()
    assert repository.git("branch", "--list", "topic") == ""
    assert repository.git("ls-remote", "origin", "refs/heads/topic") == ""
    assert repository.git("rev-parse", "main") == repository.git(
        "rev-parse", "origin/main"
    )
    commands = repository.commands()
    merges = [c for c in commands if c[:2] == ["pr", "merge"]]
    assert "--match-head-commit" in merges[0]
    assert repository.head in merges[0]
    updates = [c for c in commands if c[:2] == ["api", "-X"]]
    if scenario == "behind":
        assert len(updates) == 1
        assert "update_method=rebase" in updates[0]
        assert f"expected_head_sha={repository.head}" in updates[0]
        assert len(merges) == 2  # noqa: PLR2004 - Two heads need two queue requests.
    else:
        assert updates == []
        assert len(merges) == 1


@pytest.mark.parametrize("scenario", ["optional", "run_gap", "late"])
def test_unrequired_checks_settle_before_merge(
    repository: Repository, scenario: str
) -> None:
    """Without a required-check rule, auto-merge would land the PR at once."""
    result = repository.land(scenario)
    assert result.returncode == 0, result.stderr
    commands = [c[:2] for c in repository.commands()]
    before_merge = commands[: commands.index(["pr", "merge"])]
    settle_polls = 3
    assert before_merge.count(["run", "list"]) > settle_polls


@pytest.mark.parametrize(
    ("scenario", "message"),
    [
        ("optional_failed", "https://example.test/run/43"),
        ("startup_failure", "https://example.test/run/43"),
        ("checks_denied", "Resource not accessible"),
    ],
)
def test_unproven_checks_never_merge(
    repository: Repository, scenario: str, message: str
) -> None:
    """Failed or unreadable checks stop before the merge request."""
    result = repository.land(scenario)
    assert result.returncode == 1
    assert message in result.stderr
    repository.assert_preserved()
    assert not any(c[:2] == ["pr", "merge"] for c in repository.commands())


def test_json_result(repository: Repository) -> None:
    """JSON mode emits one result, not progress mixed with JSON."""
    result = repository.land("clean", "--json")
    assert result.returncode == 0, result.stderr
    payload = cast("dict[str, object]", json.loads(result.stdout))
    assert payload["state"] == "MERGED"
    assert isinstance(payload["steps"], list)
    assert "Deleted local branch topic" in payload["steps"]


def test_base_assertion_does_not_retarget(repository: Repository) -> None:
    """A base assertion mismatch stops before queuing."""
    result = repository.land("clean", "--base", "parent")
    assert result.returncode == 1
    assert "PR targets main" in result.stderr
    repository.assert_preserved()
    assert not any(c[:2] == ["pr", "merge"] for c in repository.commands())


def test_dirty_worktree_is_not_removed(repository: Repository) -> None:
    """Merged cleanup refuses a checkout with unrelated files."""
    dirty = repository.worktree / "unfinished.txt"
    _ = dirty.write_text("Keep this work", encoding="utf-8")
    result = repository.land("clean")
    assert result.returncode == 1
    assert dirty.read_text(encoding="utf-8") == "Keep this work"
    repository.assert_preserved()


def test_repeat_merged_cleanup(repository: Repository) -> None:
    """A second invocation reconciles missing branches and worktrees."""
    first = repository.land("clean")
    assert first.returncode == 0, first.stderr
    second = subprocess.run(
        [
            sys.executable,
            str(CLI),
            "7",
            "--repo",
            "owner/repo",
            "--worktree",
            str(repository.worktree),
            "--json",
        ],
        cwd=repository.repo,
        env=repository.env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert second.returncode == 0, second.stderr
    payload = cast("dict[str, object]", json.loads(second.stdout))
    assert payload["state"] == "MERGED"
    assert "Local branch already absent: topic" in cast("list[str]", payload["steps"])


def test_current_branch_and_default_repo(repository: Repository) -> None:
    """Omitting the target resolves the current branch and gh repository."""
    _ = (repository.root / "config.json").write_text(
        json.dumps({"scenario": "clean", "head": repository.head}), encoding="utf-8"
    )
    result = subprocess.run(
        [sys.executable, str(CLI), "--worktree", str(repository.worktree)],
        cwd=repository.worktree,
        env=repository.env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert "PR #7 is MERGED" in result.stdout
    assert not repository.worktree.exists()


def test_no_worktree_option_retains_checkout(repository: Repository) -> None:
    """Optional removal leaves the task directory but deletes merged refs."""
    _ = (repository.root / "config.json").write_text(
        json.dumps({"scenario": "clean", "head": repository.head}), encoding="utf-8"
    )
    result = subprocess.run(
        [sys.executable, str(CLI), "7", "--repo", "owner/repo"],
        cwd=repository.worktree,
        env=repository.env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert repository.worktree.is_dir()
    assert repository.git("branch", "--list", "topic") == ""
    assert repository.git("ls-remote", "origin", "refs/heads/topic") == ""


def test_usage_error(repository: Repository) -> None:
    """Invalid limits stop before any remote access."""
    result = repository.land("clean", "--timeout", "0")
    assert result.returncode == 2  # noqa: PLR2004 - Public usage exit code.
    repository.assert_preserved()
    assert "positive seconds" in result.stderr
