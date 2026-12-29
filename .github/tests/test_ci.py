"""Exercise CI selection against real Git changes and deleted packages."""

import json
import os
import shlex
import subprocess
import sys
from itertools import takewhile
from pathlib import Path
from textwrap import dedent

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "ci.py"


def git(root: Path, *args: str) -> str:
    return subprocess.check_output(
        ["git", "-c", "user.name=CI Test", "-c", "user.email=ci@example.test", *args],
        cwd=root,
        text=True,
    ).strip()


def write(root: Path, path: str, text: str = "fixture") -> None:
    target = root / path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(text, encoding="utf-8")


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    git(tmp_path, "init", "-q")
    for skill in ("alpha", "beta", "prose"):
        write(tmp_path, f"skills/current/{skill}/SKILL.md")
    for skill in ("alpha", "beta"):
        write(tmp_path, f"skills/current/{skill}/scripts/cli.py")
    write(tmp_path, "harnesses/pi/agent/extensions/package.json", "{}")
    write(tmp_path, "harnesses/opencode/package.json", "{}")
    git(tmp_path, "add", ".")
    git(tmp_path, "commit", "-qm", "Initial fixtures")
    return tmp_path


def plan(root: Path, *args: str) -> dict[str, list[str]]:
    env = {key: value for key, value in os.environ.items() if key != "GITHUB_OUTPUT"}
    result = subprocess.run(
        [sys.executable, str(SCRIPT), "plan", *args],
        cwd=root,
        env=env,
        check=True,
        capture_output=True,
        text=True,
    )
    return json.loads(result.stdout)


def commit_change(root: Path) -> str:
    base = git(root, "rev-parse", "HEAD")
    git(root, "add", "-A")
    git(root, "commit", "-qm", "Change fixtures")
    return base


def test_changed_skill_runs_its_suite_only(repo: Path) -> None:
    write(repo, "skills/current/alpha/references/usage.md")
    base = commit_change(repo)
    assert plan(repo, "--base", base) == {"skills": ["alpha"], "harnesses": []}


def test_shared_ci_change_runs_every_owned_suite(repo: Path) -> None:
    write(repo, ".github/workflows/ci.yml")
    base = commit_change(repo)
    assert plan(repo, "--base", base) == {
        "skills": ["alpha", "beta"],
        "harnesses": ["opencode", "pi"],
    }


def test_gate_runner_change_rechecks_all_python_skills(repo: Path) -> None:
    write(repo, "skills/current/galeno/scripts/gates.py")
    base = commit_change(repo)
    assert plan(repo, "--base", base) == {
        "skills": ["alpha", "beta"],
        "harnesses": [],
    }


@pytest.mark.parametrize("path", ["HARNESS.md", "docs/skills.md"])
def test_shared_prose_does_not_run_skill_suites(repo: Path, path: str) -> None:
    write(repo, path, "changed")
    base = commit_change(repo)
    assert plan(repo, "--base", base) == {"skills": [], "harnesses": []}


def test_galeno_prose_runs_only_its_own_suite(repo: Path) -> None:
    write(repo, "skills/current/galeno/SKILL.md")
    write(repo, "skills/current/galeno/scripts/cli.py")
    commit_change(repo)
    write(repo, "skills/current/galeno/references/rules.md")
    base = commit_change(repo)
    assert plan(repo, "--base", base) == {"skills": ["galeno"], "harnesses": []}


def test_prose_and_archived_skills_do_not_create_code_jobs(repo: Path) -> None:
    write(repo, "skills/current/prose/SKILL.md", "changed")
    write(repo, "skills/legacy/old/scripts/cli.py")
    base = commit_change(repo)
    assert plan(repo, "--base", base) == {"skills": [], "harnesses": []}


def test_deleted_skill_is_not_scheduled(repo: Path) -> None:
    git(repo, "rm", "-r", "skills/current/alpha")
    base = commit_change(repo)
    assert plan(repo, "--base", base) == {"skills": [], "harnesses": []}


def test_rename_rechecks_both_existing_skill_owners(repo: Path) -> None:
    write(repo, "skills/current/alpha/shared.py", "unique fixture")
    commit_change(repo)
    git(repo, "mv", "skills/current/alpha/shared.py", "skills/current/beta/shared.py")
    base = commit_change(repo)
    assert plan(repo, "--base", base) == {
        "skills": ["alpha", "beta"],
        "harnesses": [],
    }


def test_harness_change_selects_only_its_owner(repo: Path) -> None:
    write(repo, "harnesses/pi/agent/extensions/find/index.ts")
    base = commit_change(repo)
    assert plan(repo, "--base", base) == {"skills": [], "harnesses": ["pi"]}


def test_no_base_runs_every_owned_suite(repo: Path) -> None:
    assert plan(repo) == {
        "skills": ["alpha", "beta"],
        "harnesses": ["opencode", "pi"],
    }


def test_bun_skill_is_planned_by_its_root_package(repo: Path) -> None:
    write(repo, "skills/current/gamma/SKILL.md")
    write(repo, "skills/current/gamma/package.json", "{}")
    commit_change(repo)
    assert plan(repo)["skills"] == ["alpha", "beta", "gamma"]


def workflow_run(step: str, filename: str = "ci.yml") -> str:
    """Execute the workflow's shell, rather than duplicate its baseline logic."""
    workflow = SCRIPT.parents[1] / "workflows" / filename
    lines = iter(workflow.read_text(encoding="utf-8").splitlines(keepends=True))
    next(line for line in lines if line.strip() == f"- {step}")
    next(line for line in lines if line.strip() == "run: |")
    return dedent(
        "".join(
            takewhile(
                lambda line: line.startswith("          ") or not line.strip(), lines
            )
        )
    )


@pytest.mark.parametrize("baseline", ["before", "", "0" * 40, "unavailable"])
def test_workflow_plan_covers_whole_push_or_all_suites(
    repo: Path, baseline: str
) -> None:
    write(repo, "skills/current/alpha/references/usage.md")
    before = commit_change(repo)
    write(repo, "harnesses/pi/agent/extensions/find/index.ts")
    commit_change(repo)
    command = workflow_run("id: plan").replace(
        "uv run --script .github/scripts/ci.py",
        shlex.join([sys.executable, str(SCRIPT)]),
    )
    result = subprocess.run(
        ["bash", "-e", "-c", command],
        cwd=repo,
        env=os.environ | {"BASE": before if baseline == "before" else baseline},
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == (
        {"skills": ["alpha"], "harnesses": ["pi"]}
        if baseline == "before"
        else {"skills": ["alpha", "beta"], "harnesses": ["opencode", "pi"]}
    )


@pytest.mark.parametrize("baseline", ["before", "", "0" * 40, "unavailable"])
def test_workflow_whitespace_checks_earlier_push_commits(
    repo: Path, baseline: str
) -> None:
    write(repo, "skills/current/alpha/references/usage.md", "Trailing space \n")
    before = commit_change(repo)
    write(repo, "harnesses/pi/agent/extensions/find/index.ts")
    commit_change(repo)
    result = subprocess.run(
        ["bash", "-e", "-c", workflow_run("name: Check introduced whitespace")],
        cwd=repo,
        env=os.environ | {"BASE": before if baseline == "before" else baseline},
        capture_output=True,
        text=True,
    )
    assert result.returncode != 0
    assert "skills/current/alpha/references/usage.md" in result.stdout
    assert "trailing whitespace" in result.stdout


SWEEP_GH = """
import json, os, sys
args = sys.argv[1:]
with open(os.environ["CALLS"], "a") as log:
    log.write(json.dumps(args) + "\\n")
state = json.loads(os.environ["STATE"])
if args[:2] == ["pr", "list"]:
    print(json.dumps(state["prs"]))
elif args[0] == "api":
    sha = args[1].split("head_sha=")[1].split("&")[0]
    print(json.dumps({"workflow_runs": state["runs"].get(sha, [])}))
elif args[:2] == ["pr", "view"]:
    print(json.dumps({"comments": [{"body": body} for body in state["comments"]]}))
elif " ".join(args[:3]) in state["failing"]:
    sys.exit(1)
"""


def sweep(
    root: Path,
    prs: list[dict[str, object]],
    runs: dict[str, list[dict[str, object]]],
    *,
    comments: tuple[str, ...] = (),
    failing: tuple[str, ...] = (),
) -> list[list[str]]:
    """Run the workflow's sweep against a fake gh and return its writes."""
    write(root, "bin/gh", f"#!{sys.executable}\n{SWEEP_GH}")
    (root / "bin/gh").chmod(0o755)
    calls = root / "calls"
    state = {"prs": prs, "runs": runs, "comments": comments, "failing": failing}
    result = subprocess.run(
        [
            "bash",
            "-eo",
            "pipefail",
            "-c",
            workflow_run("name: Settle Dependabot PRs", "auto-merge.yml"),
        ],
        cwd=root,
        env=os.environ
        | {
            "PATH": f"{root / 'bin'}{os.pathsep}{os.environ['PATH']}",
            "GH_REPO": "owner/repo",
            "GITHUB_SERVER_URL": "https://github.test",
            "CALLS": str(calls),
            "STATE": json.dumps(state),
        },
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr
    made: list[list[str]] = [
        json.loads(line) for line in calls.read_text().splitlines()
    ]
    return [
        call for call in made if call[0] != "api" and call[1] not in {"list", "view"}
    ]


def bot_pr(number: int, **changes: object) -> dict[str, object]:
    author = {"login": "app/dependabot", "is_bot": True}
    pr = {"number": number, "author": author, "isDraft": False}
    return pr | {"headRefOid": f"sha{number}"} | changes


def ci_run(
    conclusion: str | None, *, attempt: int = 1, status: str = "completed"
) -> list[dict[str, object]]:
    return [
        {"id": 7, "run_attempt": attempt, "status": status, "conclusion": conclusion}
    ]


MAIN_CI = ["workflow", "run", "ci.yml", "--ref", "main"]


def merge_call(number: int) -> list[str]:
    head = f"sha{number}"
    return ["pr", "merge", str(number), "--merge", "--match-head-commit", head]


def test_sweep_merges_every_checked_head_then_runs_main_ci_once(tmp_path: Path) -> None:
    runs = {"sha1": ci_run("success"), "sha2": ci_run("success", attempt=2)}
    calls = sweep(tmp_path, [bot_pr(1), bot_pr(2)], runs)
    assert calls == [merge_call(1), merge_call(2), MAIN_CI]


def test_sweep_continues_after_a_lost_merge_race(tmp_path: Path) -> None:
    runs = {"sha1": ci_run("success"), "sha2": ci_run("success")}
    calls = sweep(tmp_path, [bot_pr(1), bot_pr(2)], runs, failing=("pr merge 1",))
    assert calls == [merge_call(1), merge_call(2), MAIN_CI]


@pytest.mark.parametrize(
    ("pr", "runs"),
    [
        (bot_pr(1, author={"login": "human", "is_bot": False}), ci_run("success")),
        (
            bot_pr(1, author={"login": "app/dependabot", "is_bot": False}),
            ci_run("success"),
        ),
        (bot_pr(1, isDraft=True), ci_run("success")),
        (bot_pr(1), ci_run(None, status="in_progress")),
        (bot_pr(1), []),
    ],
)
def test_sweep_leaves_other_and_unfinished_prs_alone(
    tmp_path: Path, pr: dict[str, object], runs: list[dict[str, object]]
) -> None:
    assert sweep(tmp_path, [pr], {"sha1": runs}) == []


def test_sweep_does_nothing_without_open_prs(tmp_path: Path) -> None:
    assert sweep(tmp_path, [], {}) == []


@pytest.mark.parametrize("conclusion", ["failure", "cancelled", "timed_out"])
def test_sweep_retries_a_first_failure_once(tmp_path: Path, conclusion: str) -> None:
    calls = sweep(tmp_path, [bot_pr(1)], {"sha1": ci_run(conclusion)})
    assert calls == [["run", "rerun", "7", "--failed"]]


def test_sweep_reports_a_repeated_failure_once_per_head(tmp_path: Path) -> None:
    runs = {"sha1": ci_run("failure", attempt=2)}
    [call] = sweep(tmp_path, [bot_pr(1)], runs)
    assert call[:4] == ["pr", "comment", "1", "--body"]
    assert "https://github.test/owner/repo/actions/runs/7" in call[4]
    (tmp_path / "calls").unlink()
    assert sweep(tmp_path, [bot_pr(1)], runs, comments=(call[4],)) == []


def test_sweep_reports_a_failure_that_cannot_be_retried(tmp_path: Path) -> None:
    runs = {"sha1": ci_run("failure")}
    calls = sweep(tmp_path, [bot_pr(1)], runs, failing=("run rerun 7",))
    assert [call[:3] for call in calls] == [
        ["run", "rerun", "7"],
        ["pr", "comment", "1"],
    ]


def workflow_plan_outputs(repo: Path, *args: str) -> dict[str, str]:
    output = repo / "outputs"
    subprocess.run(
        [sys.executable, str(SCRIPT), "plan", *args],
        cwd=repo,
        env=os.environ | {"GITHUB_OUTPUT": str(output)},
        check=True,
        capture_output=True,
        text=True,
    )
    return dict(line.split("=", 1) for line in output.read_text().splitlines())


@pytest.mark.parametrize(
    ("count", "groups"),
    [
        (0, []),
        (1, [["alpha"]]),
        (4, [["alpha"], ["beta"], ["delta"], ["epsilon"]]),
        (7, [["alpha", "eta"], ["beta", "gamma"], ["delta", "zeta"], ["epsilon"]]),
    ],
)
def test_plan_emits_balanced_nonempty_shards(
    repo: Path, count: int, groups: list[list[str]]
) -> None:
    git(repo, "rm", "-r", "skills/current")
    names = ["alpha", "beta", "delta", "epsilon", "eta", "gamma", "zeta"][:count]
    for name in reversed(names):
        write(repo, f"skills/current/{name}/SKILL.md")
        write(repo, f"skills/current/{name}/scripts/cli.py")
    (repo / "skills/current").mkdir(parents=True, exist_ok=True)
    outputs = workflow_plan_outputs(repo)
    expected = [
        {
            "id": index,
            "skills": group,
            "cache-inputs": "\n".join(
                [
                    path
                    for name in group
                    for path in (
                        f"skills/current/{name}/scripts/cli.py",
                        f"skills/current/{name}/pyproject.toml",
                    )
                ]
                + ["skills/current/galeno/scripts/*.py"]
            ),
        }
        for index, group in enumerate(groups)
    ]
    assert json.loads(outputs["skill-shards"]) == expected
    assert json.loads(outputs["skills"]) == names


def test_plan_starts_slow_suites_on_separate_shards(repo: Path) -> None:
    for name in ("clankctl", "rust", "echo", "fox", "zulu"):
        write(repo, f"skills/current/{name}/SKILL.md")
        write(repo, f"skills/current/{name}/scripts/cli.py")
    outputs = workflow_plan_outputs(repo)
    groups = [shard["skills"] for shard in json.loads(outputs["skill-shards"])]
    assert {"clankctl", "rust"} <= {group[0] for group in groups}
    assert sorted(name for group in groups for name in group) == json.loads(
        outputs["skills"]
    )


@pytest.mark.parametrize("fail", [False, True])
def test_skill_shard_runs_each_owner_and_stops_on_failure(
    repo: Path, fail: bool
) -> None:
    binary = repo / "bin/uv"
    write(
        repo,
        "bin/uv",
        f"#!{sys.executable}\n"
        "import json, os, sys\n"
        "with open(os.environ['CALLS'], 'a') as log:\n"
        "    log.write(json.dumps(sys.argv[1:]) + '\\n')\n"
        "sys.exit(1 if os.environ['FAIL'] == '1' "
        "and sys.argv[-2].endswith('/beta') else 0)\n",
    )
    binary.chmod(0o755)
    calls = repo / "calls.jsonl"
    result = subprocess.run(
        [sys.executable, str(SCRIPT), "skills"],
        cwd=repo,
        env=os.environ
        | {
            "PATH": f"{binary.parent}{os.pathsep}{os.environ['PATH']}",
            "SKILLS": json.dumps(["alpha", "beta", "gamma"]),
            "CALLS": str(calls),
            "FAIL": str(int(fail)),
        },
        capture_output=True,
        text=True,
    )
    assert result.returncode == int(fail)
    expected = ["alpha", "beta"] if fail else ["alpha", "beta", "gamma"]
    assert [json.loads(line) for line in calls.read_text().splitlines()] == [
        [
            "run",
            "--script",
            "skills/current/galeno/scripts/cli.py",
            "gates",
            f"skills/current/{name}",
            "--tests",
        ]
        for name in expected
    ]


@pytest.mark.parametrize("local", [False, True])
@pytest.mark.parametrize("fail", [False, True])
def test_parallel_skill_shard_overlaps_owners_and_propagates_failure(
    repo: Path, fail: bool, local: bool
) -> None:
    args = ["skills", "--parallel"]
    if local:
        write(repo, "skills/current/galeno/scripts/gates.py")
        args = ["local", "--base", commit_change(repo)]
    binary = repo / "bin/uv"
    write(
        repo,
        "bin/uv",
        f"#!{sys.executable}\n"
        "import os, sys, time\n"
        "from pathlib import Path\n"
        "if 'gates' not in sys.argv: sys.exit(0)\n"
        "owner = Path(sys.argv[-2]).name\n"
        "peer = 'beta' if owner == 'alpha' else 'alpha'\n"
        "Path(owner).touch()\n"
        "deadline = time.monotonic() + 5\n"
        "while not Path(peer).exists() and time.monotonic() < deadline:\n"
        "    time.sleep(0.01)\n"
        "if not Path(peer).exists():\n"
        "    sys.exit(2)\n"
        "sys.exit(1 if os.environ['FAIL'] == '1' and owner == 'beta' else 0)\n",
    )
    binary.chmod(0o755)
    result = subprocess.run(
        [sys.executable, str(SCRIPT), *args],
        cwd=repo,
        env=os.environ
        | {
            "PATH": f"{binary.parent}{os.pathsep}{os.environ['PATH']}",
            "SKILLS": json.dumps(["alpha", "beta"]),
            "FAIL": str(int(fail)),
        },
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert result.returncode == int(fail), result.stderr
    assert "alpha:" in result.stdout
    if fail:
        assert "skills/current/beta" in result.stderr
        assert "non-zero exit status 1" in result.stderr
    else:
        assert "beta:" in result.stdout


def test_missing_base_fails_instead_of_silently_skipping(repo: Path) -> None:
    result = subprocess.run(
        [sys.executable, str(SCRIPT), "plan", "--base", "missing-ref"],
        cwd=repo,
        capture_output=True,
        text=True,
    )
    assert result.returncode != 0
    assert "missing-ref" in result.stderr


@pytest.mark.parametrize(
    ("path", "selected"),
    [
        ("sync/src/main.ts", "true"),
        (".github/workflows/ci.yml", "true"),
        ("skills/current/alpha/SKILL.md", "false"),
        ("harnesses/pi/agent/extensions/find/index.ts", "false"),
        ("docs/sync/development.md", "false"),
    ],
)
def test_sync_gates_run_only_for_sync_or_ci_changes(
    repo: Path, path: str, selected: str
) -> None:
    write(repo, path, "changed")
    base = commit_change(repo)
    assert workflow_plan_outputs(repo, "--base", base)["sync"] == selected


def test_sync_gates_run_without_a_baseline(repo: Path) -> None:
    assert workflow_plan_outputs(repo)["sync"] == "true"


@pytest.mark.parametrize(
    ("path", "selected"),
    [
        (".github/scripts/ci.py", "true"),
        ("skills/current/galeno/scripts/gates.py", "true"),
        ("skills/current/galeno/SKILL.md", "false"),
        ("skills/current/alpha/scripts/cli.py", "false"),
        ("sync/src/main.ts", "false"),
    ],
)
def test_macos_repository_checks_run_only_when_their_code_changes(
    repo: Path, path: str, selected: str
) -> None:
    write(repo, path, "changed")
    base = commit_change(repo)
    outputs = workflow_plan_outputs(repo, "--base", base)
    assert outputs["repository-macos"] == selected


def test_macos_repository_checks_run_without_a_baseline(repo: Path) -> None:
    assert workflow_plan_outputs(repo)["repository-macos"] == "true"


@pytest.mark.parametrize(
    ("result", "macos", "accepted"),
    [
        ("success", "true", True),
        ("skipped", "false", True),
        ("skipped", "true", False),
        ("failure", "true", False),
    ],
)
def test_required_accepts_skipped_macos_checks_only_when_unselected(
    repo: Path, result: str, macos: str, accepted: bool
) -> None:
    success = {"result": "success"}
    outputs = {"repository-macos": macos}
    completed = run_required(
        repo,
        {
            "plan": success | {"outputs": outputs},
            "repository-checks": success,
            "repository-checks-macos": {"result": result},
            "sync-checks": success,
            "skills": success,
            "harnesses": success,
        },
    )
    assert (completed.returncode == 0) is accepted, completed.stderr


def required(
    root: Path,
    *,
    skill_result: str,
    selected: list[str],
    sync_result: str = "success",
    sync: str = "true",
) -> subprocess.CompletedProcess[str]:
    jobs = {
        "plan": {
            "result": "success",
            "outputs": {
                "skills": json.dumps(selected),
                "harnesses": "[]",
                "sync": sync,
            },
        },
        "repository-checks": {"result": "success"},
        "repository-checks-macos": {"result": "success"},
        "sync-checks": {"result": sync_result},
        "skills": {"result": skill_result},
        "harnesses": {"result": "skipped"},
    }
    return run_required(root, jobs)


def run_required(root: Path, jobs: object) -> subprocess.CompletedProcess[str]:
    command = workflow_run("name: Require every selected check to succeed")
    return subprocess.run(
        ["bash", "-e", "-c", command],
        cwd=root,
        env=os.environ | {"CI_NEEDS": json.dumps(jobs)},
        capture_output=True,
        text=True,
    )


@pytest.mark.parametrize("plan_result", ["failure", "cancelled", "skipped"])
def test_required_rejects_an_unsuccessful_plan(repo: Path, plan_result: str) -> None:
    outputs = {"skills": "[]", "harnesses": "[]", "sync": "false"}
    skipped = {"result": "skipped"}
    completed = run_required(
        repo,
        {
            "plan": {"result": plan_result, "outputs": outputs},
            "repository-checks": {"result": "success"},
            "sync-checks": skipped,
            "skills": skipped,
            "harnesses": skipped,
        },
    )
    assert completed.returncode == 1
    assert "plan did not succeed" in completed.stderr


@pytest.mark.parametrize("jobs", [{}, {"plan": {"result": "success"}}, []])
def test_required_rejects_missing_results(repo: Path, jobs: object) -> None:
    assert run_required(repo, jobs).returncode != 0


def test_required_never_accepts_skipped_repository_checks(repo: Path) -> None:
    success = {"result": "success"}
    completed = run_required(
        repo,
        {
            "plan": success | {"outputs": {"skills": "[]", "harnesses": "[]"}},
            "repository-checks": {"result": "skipped"},
            "repository-checks-macos": success,
            "sync-checks": success,
            "skills": success,
            "harnesses": success,
        },
    )
    assert completed.returncode == 1
    assert "repository-checks" in completed.stderr


def test_required_accepts_success_and_intentionally_empty_matrix(repo: Path) -> None:
    assert required(repo, skill_result="success", selected=["alpha"]).returncode == 0
    assert required(repo, skill_result="skipped", selected=[]).returncode == 0


@pytest.mark.parametrize("result", ["failure", "cancelled", "skipped"])
def test_required_rejects_failed_cancelled_and_unexpectedly_skipped_checks(
    repo: Path, result: str
) -> None:
    completed = required(repo, skill_result=result, selected=["alpha"])
    assert completed.returncode == 1
    assert "skills" in completed.stderr


@pytest.mark.parametrize(
    ("result", "sync", "accepted"),
    [
        ("skipped", "false", True),
        ("skipped", "true", False),
        ("failure", "false", False),
        ("cancelled", "true", False),
    ],
)
def test_required_accepts_skipped_sync_only_when_unselected(
    repo: Path, result: str, sync: str, accepted: bool
) -> None:
    completed = required(
        repo, skill_result="skipped", selected=[], sync_result=result, sync=sync
    )
    assert (completed.returncode == 0) is accepted, completed.stderr


def metadata_checker(root: Path) -> None:
    """Install the real skill validators and a valid galeno fixture."""
    scripts = root / "skills/current/galeno/scripts"
    scripts.mkdir(parents=True)
    original = SCRIPT.parents[2] / "skills/current/galeno/scripts"
    for script in original.glob("*.py"):
        script.copy(scripts / script.name)
    write(
        root,
        "skills/current/galeno/SKILL.md",
        "---\nname: galeno\n"
        'description: "Use when validating skills."\n'
        "license: AGPL-3.0-or-later\n---\n",
    )


def metadata(root: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(SCRIPT), "metadata"],
        cwd=root,
        capture_output=True,
        text=True,
    )


def test_metadata_rejects_a_skill_directory_without_its_entrypoint(
    tmp_path: Path,
) -> None:
    metadata_checker(tmp_path)
    write(tmp_path, "skills/current/broken/scripts/cli.py")
    result = metadata(tmp_path)
    assert result.returncode == 1
    assert "SKILL.md not found" in result.stdout


def test_metadata_runs_the_skill_lint_over_every_current_skill(
    tmp_path: Path,
) -> None:
    metadata_checker(tmp_path)
    write(
        tmp_path,
        "skills/current/prose/SKILL.md",
        "---\nname: prose\n"
        'description: "Use when testing lint."\n'
        "license: AGPL-3.0-or-later\n---\nTrailing \n",
    )
    result = metadata(tmp_path)
    assert result.returncode == 1
    assert "skills/current/prose/SKILL.md:6: trailing whitespace" in result.stdout


def test_metadata_honors_gitignore_for_repository_prose(tmp_path: Path) -> None:
    metadata_checker(tmp_path)
    git(tmp_path, "init", "-q")
    write(tmp_path, ".gitignore", ".firecrawl/\n")
    write(tmp_path, ".firecrawl/cache.md", "Ignored — cache.\n")
    write(tmp_path, "docs/page.md", "Visible — prose.\n")
    result = metadata(tmp_path)
    assert result.returncode == 1
    assert "docs/page.md:1: U+2014 em dash" in result.stdout
    assert ".firecrawl/cache.md" not in result.stdout


def test_metadata_rejects_dashes_in_repository_prose(tmp_path: Path) -> None:
    metadata_checker(tmp_path)
    write(tmp_path, "docs/page.md", "Ranges like 1\N{EN DASH}2 are prose.\n")
    write(tmp_path, "harnesses/x/legacy/old.md", "Archived \N{EM DASH} ignored.\n")
    write(
        tmp_path,
        "harnesses/x/node_modules/dep/README.md",
        "Vendor \N{EM DASH} ignored.\n",
    )
    result = metadata(tmp_path)
    assert result.returncode == 1
    assert "docs/page.md:1: U+2013 en dash" in result.stdout
    assert "legacy" not in result.stdout
    assert "node_modules" not in result.stdout


def architecture(root: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(SCRIPT), "sync-architecture"],
        cwd=root,
        capture_output=True,
        text=True,
    )


def test_sync_architecture_allows_host_apis_in_platform_layer(tmp_path: Path) -> None:
    write(
        tmp_path,
        "sync/src/platform/Host.ts",
        'const env = process.env\nimport "node:fs"\n',
    )
    write(tmp_path, "sync/src/domain/value.ts", "export const value = 1\n")
    result = architecture(tmp_path)
    assert result.returncode == 0, result.stderr


def test_metadata_enforces_sync_architecture(tmp_path: Path) -> None:
    metadata_checker(tmp_path)
    write(tmp_path, "sync/src/domain/Invalid.ts", "const home = process.env.HOME\n")
    result = metadata(tmp_path)
    assert result.returncode == 1
    assert "sync/src/domain/Invalid.ts:1: direct host API" in result.stdout


@pytest.mark.parametrize(
    "source",
    [
        'import "node:fs"',
        "const value = Bun.file(path)",
        "const value = process.env.HOME",
    ],
)
def test_sync_architecture_rejects_direct_host_io_outside_platform(
    tmp_path: Path, source: str
) -> None:
    write(tmp_path, "sync/src/services/Invalid.ts", source + "\n")
    result = architecture(tmp_path)
    assert result.returncode == 1
    assert "sync/src/services/Invalid.ts:1" in result.stdout


@pytest.mark.parametrize("mode", ["local", "push", "sync-failure", "metadata-failure"])
def test_local_requires_checks_before_running_planned_owners(
    repo: Path, mode: str
) -> None:
    (repo / "sync").mkdir()
    calls = repo / "calls.jsonl"
    bin_dir = repo / "bin"
    for tool in ("uv", "bun"):
        write(
            bin_dir,
            tool,
            f"#!{sys.executable}\n"
            "import json, os, sys\n"
            "with open(os.environ['CALLS'], 'a') as log:\n"
            f"    log.write(json.dumps(['{tool}', *sys.argv[1:]]) + '\\n')\n"
            "mode = os.environ['MODE']\n"
            "if sys.argv[1:] == ['run', 'gates'] and mode == 'sync-failure':\n"
            "    sys.exit(1)\n"
            "if 'lint' in sys.argv and mode == 'metadata-failure': sys.exit(1)\n",
        )
        (bin_dir / tool).chmod(0o755)
    write(repo, "skills/current/alpha/scripts/cli.py", "changed")
    write(repo, "harnesses/opencode/index.ts", "changed")
    write(repo, "sync/src/main.ts", "changed")
    base = commit_change(repo)
    args = ["local", "--base", base]
    if mode != "local":
        args.append("--sync")
    result = subprocess.run(
        [sys.executable, str(SCRIPT), *args],
        cwd=repo,
        env=os.environ
        | {
            "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
            "CALLS": str(calls),
            "MODE": mode,
        },
        capture_output=True,
        text=True,
    )
    failed = mode.endswith("-failure")
    assert result.returncode == int(failed), result.stderr
    commands = [json.loads(line) for line in calls.read_text().splitlines()]
    if mode != "local":
        commands.remove(["bun", "run", "gates"])
    if failed:
        assert not any("--tests" in c or c[0] == "bun" for c in commands)
        return
    assert [c[5:] for c in commands if "quick-validate" in c] == [
        ["skills/current/alpha", "skills/current/beta", "skills/current/prose"]
    ]
    gates = [c[5] for c in commands if c[:2] == ["uv", "run"] and "gates" in c]
    assert gates == ["skills/current/alpha"]
    assert [c[1] for c in commands if c[0] == "bun"] == ["install", "test"]
    assert any("lint" in c for c in commands)
    assert next(i for i, c in enumerate(commands) if "lint" in c) < next(
        i for i, c in enumerate(commands) if "gates" in c
    )


def test_local_sync_skips_gates_when_sync_is_unchanged(repo: Path) -> None:
    calls = repo / "calls.jsonl"
    bin_dir = repo / "bin"
    for tool in ("uv", "bun"):
        write(
            bin_dir,
            tool,
            f"#!{sys.executable}\n"
            "import json, os, sys\n"
            "with open(os.environ['CALLS'], 'a') as log:\n"
            f"    log.write(json.dumps(['{tool}', *sys.argv[1:]]) + '\\n')\n",
        )
        (bin_dir / tool).chmod(0o755)
    write(repo, "skills/current/alpha/scripts/cli.py", "changed")
    base = commit_change(repo)
    result = subprocess.run(
        [sys.executable, str(SCRIPT), "local", "--base", base, "--sync"],
        cwd=repo,
        env=os.environ
        | {"PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}", "CALLS": str(calls)},
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr
    commands = [json.loads(line) for line in calls.read_text().splitlines()]
    assert ["bun", "run", "gates"] not in commands
    assert any("gates" in c and "skills/current/alpha" in c for c in commands)


def test_metadata_rejects_a_missing_upstream_consumer(tmp_path: Path) -> None:
    metadata_checker(tmp_path)
    write(
        tmp_path,
        "skills/current/ported/SKILL.md",
        "---\nname: ported\n"
        'description: "Use when testing upstream pins."\n'
        "license: AGPL-3.0-or-later\n---\n",
    )
    write(tmp_path, "skills/current/ported/NOTICE.md", "# NOTICE\n")
    write(
        tmp_path,
        "skills/current/ported/UPSTREAM.json",
        '{"repo":"owner/repo","release":"v1.2.3","commit":"'
        + "a" * 40
        + '","trees":{"src":"'
        + "b" * 40
        + '"},"consumers":["tools/missing.jsonc"]}\n',
    )
    result = metadata(tmp_path)
    assert result.returncode == 1
    assert "tools/missing.jsonc: declared upstream consumer is missing" in result.stdout
