"""Detect upstream drift for ported skills from pinned tree hashes."""

import json
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import cast

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import upstream  # noqa: E402

COMMIT = "a" * 40
RELEASE_PIN = {
    "repo": "owner/repo",
    "release": "v1.0.0",
    "commit": COMMIT,
    "trees": {"skills/x": "1" * 40, "skills/y": "2" * 40},
}
BRANCH_PIN = {
    "repo": "owner/repo",
    "branch": "main",
    "commit": COMMIT,
    "trees": {"pack/skills/x": "1" * 40},
    "watch": {"pack/skills": ["x", "skipped"]},
}


def write_pin(root: Path, name: str, pin: object) -> None:
    path = root / "skills/current" / name / "UPSTREAM.json"
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps(pin), encoding="utf-8")


def test_pins_reads_only_skills_with_upstream_files(tmp_path: Path) -> None:
    write_pin(tmp_path, "ported", RELEASE_PIN)
    (tmp_path / "skills/current/native").mkdir(parents=True)
    pins = upstream.pins(tmp_path)
    assert [pin.skill for pin in pins] == ["ported"]
    assert pins[0].repo == "owner/repo"
    assert pins[0].trees == RELEASE_PIN["trees"]


@pytest.mark.parametrize(
    "raw",
    [
        {"repo": "owner/repo", "commit": COMMIT, "trees": {}},
        {"repo": "owner/repo", "trees": {"a": "1"}, "release": "v1"},
        {"repo": "owner/repo", "commit": COMMIT, "trees": {"a": "1"}},
        {
            "repo": "owner/repo",
            "commit": COMMIT,
            "release": "v1",
            "branch": "main",
            "trees": {"a": "1"},
        },
        {**BRANCH_PIN, "watch": {"pack/skills": "x"}},
    ],
)
def test_pins_rejects_malformed_files(tmp_path: Path, raw: object) -> None:
    write_pin(tmp_path, "broken", raw)
    with pytest.raises(ValueError, match="broken"):
        _ = upstream.pins(tmp_path)


def test_baseline_is_the_release_or_the_commit() -> None:
    assert upstream.Pin.parse("x", RELEASE_PIN).baseline == "v1.0.0"
    assert upstream.Pin.parse("x", BRANCH_PIN).baseline == COMMIT


def test_drift_lists_modified_removed_and_new_paths() -> None:
    pin = upstream.Pin.parse("x", BRANCH_PIN)
    same = {"pack/skills/x": "1" * 40, "pack/skills/skipped": "3" * 40}
    assert upstream.drift(pin, same) == upstream.Drift([], [])
    edited = {**same, "pack/skills/x": "9" * 40}
    assert upstream.drift(pin, edited).changed == ["pack/skills/x"]
    assert upstream.drift(pin, {}).changed == ["pack/skills/x"]
    added = {**same, "pack/skills/new": "4" * 40}
    assert upstream.drift(pin, added) == upstream.Drift([], ["pack/skills/new"])


def test_drift_ignores_unwatched_new_paths() -> None:
    pin = upstream.Pin.parse("x", RELEASE_PIN)
    current = {"skills/x": "1" * 40, "skills/y": "2" * 40, "skills/z": "3" * 40}
    assert not upstream.drift(pin, current)


def test_lookup_parents_cover_pinned_and_watched_directories() -> None:
    pin = upstream.Pin.parse("x", BRANCH_PIN)
    assert upstream.lookup_parents(pin) == ["pack/skills"]


def test_issue_title_names_the_skill_and_repository() -> None:
    pin = upstream.Pin.parse("paseo", RELEASE_PIN)
    assert upstream.issue_title(pin) == (
        "skills(paseo): upstream owner/repo changed ported sources"
    )


def test_issue_body_diffs_upstream_against_itself() -> None:
    pin = upstream.Pin.parse("pstack", BRANCH_PIN)
    found = upstream.Drift(["pack/skills/x"], ["pack/skills/new"])
    body = upstream.issue_body(pin, "b" * 40, found)
    assert f"https://github.com/owner/repo/compare/{COMMIT}...{'b' * 40}" in body
    assert "`pack/skills/x`" in body
    assert "`pack/skills/new`" in body
    assert f"git diff {COMMIT} {'b' * 40} -- pack/skills/x" in body
    assert "skills/current/pstack/UPSTREAM.json" in body
    assert "docs/skills.md" in body
    assert "trigger" in body


def test_issue_body_escapes_release_refs_in_the_compare_url() -> None:
    pin = upstream.Pin.parse("ported", {**RELEASE_PIN, "release": "cli/v1.0.0"})
    body = upstream.issue_body(pin, "cli/v1.2.4", upstream.Drift(["skills/x"], []))
    assert "compare/cli%2Fv1.0.0...cli%2Fv1.2.4" in body


CUTOFF = datetime(2026, 10, 1, tzinfo=UTC)


def release(tag: str, published: str, **flags: bool) -> dict[str, object]:
    return {"tag_name": tag, "published_at": published, **flags}


def test_settled_release_skips_releases_newer_than_the_cutoff() -> None:
    releases = [
        release("v1.2.0", "2026-10-10T00:00:00Z"),
        release("v1.1.0", "2026-09-20T00:00:00Z"),
        release("v1.0.0", "2026-09-01T00:00:00Z"),
    ]
    assert upstream.settled_release(releases, "v1.0.0", CUTOFF) == "v1.1.0"


def test_settled_release_ignores_drafts_and_prereleases() -> None:
    releases = [
        release("v1.2.0-rc1", "2026-09-25T00:00:00Z", prerelease=True),
        release("v1.1.0", "2026-09-20T00:00:00Z", draft=True),
        release("v1.0.0", "2026-09-01T00:00:00Z"),
    ]
    assert upstream.settled_release(releases, "v0.9.0", CUTOFF) == "v1.0.0"


def test_settled_release_is_none_when_the_pin_is_settled_or_newer() -> None:
    releases = [
        release("v1.2.0", "2026-10-10T00:00:00Z"),
        release("v1.1.0", "2026-09-20T00:00:00Z"),
    ]
    assert upstream.settled_release(releases, "v1.1.0", CUTOFF) is None
    assert upstream.settled_release(releases, "v1.2.0", CUTOFF) is None


@pytest.mark.parametrize(
    ("status", "expected"),
    [("behind", "b" * 40), ("identical", None), ("ahead", None), ("diverged", None)],
)
def test_target_ref_reports_only_settled_heads_that_contain_the_pin(
    monkeypatch: pytest.MonkeyPatch, status: str, expected: str | None
) -> None:
    def gh(*args: str) -> str:
        return "b" * 40 if "commits" in args[1] else status

    monkeypatch.setattr(upstream, "gh", gh)
    pin = upstream.Pin.parse("x", BRANCH_PIN)
    assert upstream.target_ref(pin, CUTOFF) == expected


def test_pin_accepts_auto_bump_and_consumers() -> None:
    raw = {
        **RELEASE_PIN,
        "bump": "auto",
        "consumers": ["tools/example.jsonc", "skills/current/example/SKILL.md"],
    }
    pin = upstream.Pin.parse("x", raw)
    assert pin.bump == "auto"
    assert pin.consumers == ("tools/example.jsonc", "skills/current/example/SKILL.md")


@pytest.mark.parametrize(
    "raw",
    [
        {**RELEASE_PIN, "bump": "yes"},
        {**BRANCH_PIN, "bump": "auto"},
        {**RELEASE_PIN, "consumers": "tools/example.jsonc"},
        {**RELEASE_PIN, "consumers": ["../outside"]},
        {**RELEASE_PIN, "consumers": ["/absolute"]},
        {**BRANCH_PIN, "consumers": ["tools/example.jsonc"]},
    ],
)
def test_pin_rejects_invalid_bump_and_consumers(raw: object) -> None:
    with pytest.raises(ValueError, match="x"):
        upstream.Pin.parse("x", raw)


def test_version_string_removes_exactly_one_leading_v() -> None:
    assert upstream.version_string("v4.3.1") == "4.3.1"
    assert upstream.version_string("vv4.3.1") == "v4.3.1"
    assert upstream.version_string("catalog-v0.0.5") == "catalog-v0.0.5"


def test_release_commit_escapes_a_release_ref_in_the_api_path(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    endpoints: list[str] = []

    def gh(*args: str) -> str:
        endpoints.append(args[1])
        return COMMIT

    monkeypatch.setattr(upstream, "gh", gh)
    assert upstream.release_commit("owner/repo", "cli/v1.2.4") == COMMIT
    assert endpoints == ["repos/owner/repo/commits/cli%2Fv1.2.4"]


def test_tree_hashes_escapes_the_ref_without_escaping_parent_slashes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    endpoints: list[str] = []

    def gh(*args: str) -> str:
        endpoints.append(args[1])
        return "[]"

    monkeypatch.setattr(upstream, "gh", gh)
    assert (
        upstream.tree_hashes("owner/repo", "release/v1", ["dir with space/sub"]) == {}
    )
    assert endpoints == [
        "repos/owner/repo/contents/dir%20with%20space/sub?ref=release%2Fv1"
    ]


def write_file(root: Path, relative: str, text: str) -> None:
    path = root / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def write_consistency_fixture(root: Path, consumers: list[str]) -> None:
    write_pin(
        root,
        "ported",
        {
            **RELEASE_PIN,
            "release": "v1.2.3",
            "consumers": consumers,
        },
    )
    write_file(root, "skills/current/ported/SKILL.md", "# Ported\n")


def test_consistency_accepts_declared_consumers_with_the_version(
    tmp_path: Path,
) -> None:
    write_consistency_fixture(
        tmp_path, ["tools/example.jsonc", "skills/current/ported/NOTICE.md"]
    )
    write_file(tmp_path, "tools/example.jsonc", '"package@1.2.3"\n')
    write_file(tmp_path, "skills/current/ported/NOTICE.md", "release v1.2.3\n")
    assert upstream.consistency_findings(tmp_path) == []


def test_consistency_rejects_missing_consumer_and_consumer_without_version(
    tmp_path: Path,
) -> None:
    write_consistency_fixture(tmp_path, ["tools/missing.jsonc", "tools/stale.jsonc"])
    write_file(tmp_path, "tools/stale.jsonc", '"package@1.2.2"\n')
    findings = upstream.consistency_findings(tmp_path)
    assert any("tools/missing.jsonc" in finding for finding in findings)
    assert any("tools/stale.jsonc" in finding for finding in findings)


def test_consistency_rejects_undeclared_version_inside_the_skill(
    tmp_path: Path,
) -> None:
    write_consistency_fixture(tmp_path, [])
    write_file(tmp_path, "skills/current/ported/reference.md", "version 1.2.3\n")
    findings = upstream.consistency_findings(tmp_path)
    assert len(findings) == 1
    assert "skills/current/ported/reference.md" in findings[0]
    assert "not declared" in findings[0]


def tree_entry(
    path: str, sha: str, kind: str = "blob", mode: str = "100644"
) -> dict[str, str]:
    return {"path": path, "mode": mode, "type": kind, "sha": sha}


def fake_git_objects(
    monkeypatch: pytest.MonkeyPatch,
    trees: dict[str, list[dict[str, str]]],
    blobs: dict[str, bytes],
    *,
    truncated: bool = False,
) -> None:
    def gh(*args: str) -> str:
        url = args[1]
        for sha, entries in trees.items():
            if f"/git/trees/{sha}" in url:
                return json.dumps({"truncated": truncated, "tree": entries})
        for sha, content in blobs.items():
            if f"/git/blobs/{sha}" in url:
                import base64

                return json.dumps(
                    {
                        "encoding": "base64",
                        "content": base64.b64encode(content).decode("ascii"),
                    }
                )
        raise AssertionError(f"unexpected gh call: {args}")

    monkeypatch.setattr(upstream, "gh", gh)


def version_only_trees() -> tuple[dict[str, list[dict[str, str]]], dict[str, bytes]]:
    trees = {
        "oldtree": [
            tree_entry("package.json", "oldpackage"),
            tree_entry("docs", "olddir", kind="tree", mode="040000"),
            tree_entry("docs/version.md", "olddoc"),
        ],
        "newtree": [
            tree_entry("package.json", "newpackage"),
            tree_entry("docs", "newdir", kind="tree", mode="040000"),
            tree_entry("docs/version.md", "newdoc"),
        ],
    }
    blobs = {
        "oldpackage": b'{"version":"1.2.3"}\n',
        "newpackage": b'{"version":"1.2.4"}\n',
        "olddoc": b"release 1.2.3\n",
        "newdoc": b"release 1.2.4\n",
    }
    return trees, blobs


def test_mechanical_tree_change_accepts_version_only_byte_changes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    trees, blobs = version_only_trees()
    fake_git_objects(monkeypatch, trees, blobs)
    assert upstream.mechanical_tree_change(
        "owner/repo", "oldtree", "newtree", "1.2.3", "1.2.4"
    )


def test_mechanical_tree_change_rejects_added_files(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    trees, blobs = version_only_trees()
    trees["newtree"].append(tree_entry("added.txt", "added"))
    fake_git_objects(monkeypatch, trees, blobs)
    assert not upstream.mechanical_tree_change(
        "owner/repo", "oldtree", "newtree", "1.2.3", "1.2.4"
    )


def test_mechanical_tree_change_rejects_unrelated_edits(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    trees, blobs = version_only_trees()
    blobs["newdoc"] = b"release 1.2.4 with new guidance\n"
    fake_git_objects(monkeypatch, trees, blobs)
    assert not upstream.mechanical_tree_change(
        "owner/repo", "oldtree", "newtree", "1.2.3", "1.2.4"
    )


def test_mechanical_tree_change_rejects_mode_changes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    trees, blobs = version_only_trees()
    trees["newtree"][0]["mode"] = "100755"
    fake_git_objects(monkeypatch, trees, blobs)
    assert not upstream.mechanical_tree_change(
        "owner/repo", "oldtree", "newtree", "1.2.3", "1.2.4"
    )


def test_mechanical_tree_change_rejects_truncated_tree_listings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    trees, blobs = version_only_trees()
    fake_git_objects(monkeypatch, trees, blobs, truncated=True)
    assert not upstream.mechanical_tree_change(
        "owner/repo", "oldtree", "newtree", "1.2.3", "1.2.4"
    )


def test_auto_bump_is_mechanical_without_comparing_file_bytes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pin = upstream.Pin.parse("x", {**RELEASE_PIN, "bump": "auto"})

    def fail_compare(*args: str) -> bool:
        raise AssertionError("auto bump compared file bytes")

    monkeypatch.setattr(upstream, "mechanical_tree_change", fail_compare)
    found = upstream.Drift(["skills/x"], [])
    current = {"skills/x": "newtree", "skills/y": "2" * 40}
    assert upstream.is_mechanical(pin, current, found, "v1.2.4")


def test_watch_additions_and_branch_pins_are_never_mechanical() -> None:
    release_pin = upstream.Pin.parse("x", {**RELEASE_PIN, "bump": "auto"})
    current = {"skills/x": "newtree", "skills/y": "2" * 40}
    assert not upstream.is_mechanical(
        release_pin, current, upstream.Drift(["skills/x"], ["skills/new"]), "v1.2.4"
    )
    branch_pin = upstream.Pin.parse("x", BRANCH_PIN)
    assert not upstream.is_mechanical(
        branch_pin,
        {"pack/skills/x": "newtree"},
        upstream.Drift(["pack/skills/x"], []),
        "b" * 40,
    )


def test_apply_bump_rewrites_the_pin_and_every_consumer(tmp_path: Path) -> None:
    raw = {
        **RELEASE_PIN,
        "release": "v1.2.3",
        "commit": "oldcommit",
        "consumers": [
            "tools/example.jsonc",
            "skills/current/ported/NOTICE.md",
        ],
    }
    write_pin(tmp_path, "ported", raw)
    write_file(tmp_path, "tools/example.jsonc", '"package@1.2.3"\n')
    write_file(
        tmp_path,
        "skills/current/ported/NOTICE.md",
        "https://example.test/tree/v1.2.3\n",
    )
    pin = upstream.Pin.parse("ported", raw)
    current = {"skills/x": "newx", "skills/y": "newy"}
    changed = upstream.apply_bump(tmp_path, pin, "v1.2.4", "newcommit", current)
    rewritten = json.loads(
        (tmp_path / "skills/current/ported/UPSTREAM.json").read_text(encoding="utf-8")
    )
    assert rewritten["release"] == "v1.2.4"
    assert rewritten["commit"] == "newcommit"
    assert rewritten["trees"] == {"skills/x": "newx", "skills/y": "newy"}
    assert (tmp_path / "tools/example.jsonc").read_text(encoding="utf-8") == (
        '"package@1.2.4"\n'
    )
    assert "tree/v1.2.4" in (tmp_path / "skills/current/ported/NOTICE.md").read_text(
        encoding="utf-8"
    )
    assert changed == [
        "skills/current/ported/UPSTREAM.json",
        "tools/example.jsonc",
        "skills/current/ported/NOTICE.md",
    ]


def test_commit_and_push_uses_the_actions_bot_and_closes_the_drift_issue(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls: list[tuple[str, ...]] = []

    def git(_root: Path, *args: str) -> None:
        calls.append(args)

    monkeypatch.setattr(upstream, "git", git)
    monkeypatch.setenv("GH_TOKEN", "test-token")
    pin = upstream.Pin.parse("ported", RELEASE_PIN)
    upstream.commit_and_push(
        tmp_path,
        pin,
        "v1.2.4",
        ["skills/current/ported/UPSTREAM.json", "tools/example.jsonc"],
        "42",
    )
    assert calls[0] == (
        "add",
        "--",
        "skills/current/ported/UPSTREAM.json",
        "tools/example.jsonc",
    )
    commit = calls[1]
    assert "user.name=github-actions[bot]" in commit
    assert "user.email=41898282+github-actions[bot]@users.noreply.github.com" in commit
    assert "skills(ported): bump upstream to v1.2.4" in commit
    assert "Closes #42" in commit
    assert calls[2] == (
        "-c",
        "credential.helper=",
        "-c",
        "credential.helper=!f() { echo username=x-access-token; "
        'echo password="$GH_TOKEN"; }; f',
        "push",
        "origin",
        "HEAD:main",
    )
    assert "test-token" not in " ".join(calls[2])


def test_issue_body_includes_gate_failure_output() -> None:
    pin = upstream.Pin.parse("ported", RELEASE_PIN)
    body = upstream.issue_body(
        pin,
        "v1.2.4",
        upstream.Drift(["skills/x"], []),
        failure="gate exploded",
    )
    assert "mechanical bump failed its checks" in body
    assert "gate exploded" in body


def test_repository_upstream_consumers_are_consistent() -> None:
    root = Path(__file__).resolve().parents[2]
    assert upstream.consistency_findings(root) == []


def make_bump_fixture(root: Path) -> upstream.Pin:
    raw = {
        **RELEASE_PIN,
        "release": "v1.2.3",
        "commit": "oldcommit",
        "consumers": ["tools/example.jsonc"],
    }
    write_pin(root, "ported", raw)
    write_file(root, "tools/example.jsonc", '"package@1.2.3"\n')
    return upstream.Pin.parse("ported", raw)


def test_attempt_bump_restores_files_and_reports_gate_failure(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    pin = make_bump_fixture(tmp_path)
    pin_path = tmp_path / "skills/current/ported/UPSTREAM.json"
    consumer_path = tmp_path / "tools/example.jsonc"
    original_pin = pin_path.read_bytes()
    original_consumer = consumer_path.read_bytes()
    reports: list[tuple[str, str, str]] = []

    def new_commit(_repo: str, _target: str) -> str:
        return "newcommit"

    def failed_checks(
        _root: Path, _skill: str, _version: str | None
    ) -> tuple[bool, str]:
        return False, "gate output"

    def scanned_trees(_repo: str, _ref: str, _parents: list[str]) -> dict[str, str]:
        return {"skills/x": "newx", "skills/y": "newy"}

    monkeypatch.setattr(upstream, "release_commit", new_commit)
    monkeypatch.setattr(upstream, "tree_hashes", scanned_trees)
    monkeypatch.setattr(upstream, "run_checks", failed_checks)

    def report(repo: str, title: str, body: str) -> None:
        reports.append((repo, title, body))

    def forbid_commit(*args: object) -> None:
        raise AssertionError("failed gates were committed")

    monkeypatch.setattr(upstream, "report", report)
    monkeypatch.setattr(upstream, "commit_and_push", forbid_commit)
    found = upstream.Drift(["skills/x"], [])
    current = {"skills/x": "newx", "skills/y": "newy"}
    assert not upstream.attempt_bump(
        tmp_path, pin, "v1.2.4", found, current, "owner/issues"
    )
    assert pin_path.read_bytes() == original_pin
    assert consumer_path.read_bytes() == original_consumer
    assert len(reports) == 1
    assert reports[0][0] == "owner/issues"
    assert "gate output" in reports[0][2]


def test_attempt_bump_commits_after_checks_and_uses_the_open_issue(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    pin = make_bump_fixture(tmp_path)
    commits: list[tuple[object, ...]] = []

    def new_commit(_repo: str, _target: str) -> str:
        return "newcommit"

    def passing_checks(
        _root: Path, _skill: str, _version: str | None
    ) -> tuple[bool, str]:
        return True, "ok"

    def open_issue(_repo: str, _title: str) -> str:
        return "42"

    def scanned_trees(_repo: str, _ref: str, _parents: list[str]) -> dict[str, str]:
        return {"skills/x": "newx", "skills/y": "newy"}

    monkeypatch.setattr(upstream, "release_commit", new_commit)
    monkeypatch.setattr(upstream, "tree_hashes", scanned_trees)
    monkeypatch.setattr(upstream, "run_checks", passing_checks)
    monkeypatch.setattr(upstream, "issue_number", open_issue)

    def commit_and_push(*args: object) -> None:
        commits.append(args)

    monkeypatch.setattr(upstream, "commit_and_push", commit_and_push)
    found = upstream.Drift(["skills/x"], [])
    current = {"skills/x": "newx", "skills/y": "newy"}
    assert upstream.attempt_bump(
        tmp_path, pin, "v1.2.4", found, current, "owner/issues"
    )
    assert len(commits) == 1
    assert commits[0][2] == "v1.2.4"
    assert commits[0][3] == [
        "skills/current/ported/UPSTREAM.json",
        "tools/example.jsonc",
    ]
    assert commits[0][4] == "42"
    assert "v1.2.4" in (tmp_path / "skills/current/ported/UPSTREAM.json").read_text(
        encoding="utf-8"
    )


def test_apply_bump_rejects_a_stale_consumer_before_rewriting_the_pin(
    tmp_path: Path,
) -> None:
    pin = make_bump_fixture(tmp_path)
    consumer = tmp_path / "tools/example.jsonc"
    consumer.write_text('"package@1.2.2"\n', encoding="utf-8")
    pin_path = tmp_path / "skills/current/ported/UPSTREAM.json"
    original_pin = pin_path.read_bytes()
    with pytest.raises(ValueError, match="lacks version 1.2.3"):
        upstream.apply_bump(
            tmp_path,
            pin,
            "v1.2.4",
            "newcommit",
            {"skills/x": "newx", "skills/y": "newy"},
        )
    assert pin_path.read_bytes() == original_pin


def test_attempt_bump_rejects_a_release_that_moved_during_the_scan(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    pin = make_bump_fixture(tmp_path)
    pin_path = tmp_path / "skills/current/ported/UPSTREAM.json"
    original_pin = pin_path.read_bytes()
    current = {"skills/x": "newx", "skills/y": "newy"}

    def new_commit(_repo: str, _target: str) -> str:
        return "newcommit"

    def moved_trees(_repo: str, _ref: str, _parents: list[str]) -> dict[str, str]:
        return {"skills/x": "other", "skills/y": "newy"}

    def forbid_checks(
        _root: Path, _skill: str, _version: str | None
    ) -> tuple[bool, str]:
        raise AssertionError("a moved release reached the gates")

    monkeypatch.setattr(upstream, "release_commit", new_commit)
    monkeypatch.setattr(upstream, "tree_hashes", moved_trees)
    monkeypatch.setattr(upstream, "run_checks", forbid_checks)
    with pytest.raises(ValueError, match="moved while it was being checked"):
        upstream.attempt_bump(
            tmp_path,
            pin,
            "v1.2.4",
            upstream.Drift(["skills/x"], []),
            current,
            "owner/issues",
        )
    assert pin_path.read_bytes() == original_pin


def test_run_checks_uses_expected_commands_without_the_github_token(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    commands: list[list[str]] = []
    environments: list[dict[str, str]] = []

    def fake_run(
        command: list[str], **kwargs: object
    ) -> subprocess.CompletedProcess[str]:
        commands.append(command)
        env = kwargs.get("env")
        assert isinstance(env, dict)
        environments.append(cast(dict[str, str], env))
        return subprocess.CompletedProcess(command, 0, "", "")

    monkeypatch.setattr(subprocess, "run", fake_run)
    monkeypatch.setenv("GH_TOKEN", "test-token")
    monkeypatch.setenv("GITHUB_TOKEN", "test-token")
    passed, output = upstream.run_checks(tmp_path, "ported")
    assert passed
    assert commands == [
        [
            "uv",
            "run",
            "--script",
            ".github/scripts/upstream.py",
            "--check-consistency",
        ],
        [
            "uv",
            "run",
            "--script",
            "skills/current/skill-creator/scripts/cli.py",
            "gates",
            "skills/current/ported",
            "--tests",
        ],
    ]
    assert all(
        "GH_TOKEN" not in env and "GITHUB_TOKEN" not in env for env in environments
    )
    assert "$ uv run --script .github/scripts/upstream.py --check-consistency" in output


@pytest.mark.parametrize(
    ("code", "printed", "passes"),
    [(0, "tool 1.2.4", True), (0, "tool 1.2.3", False), (1, "404 for 1.2.4", False)],
    ids=["published", "wrong-version", "unpublished"],
)
def test_run_checks_starts_the_bumped_package(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    code: int,
    printed: str,
    passes: bool,
) -> None:
    smoke = ["uv", "run", "--script", "skills/current/ported/scripts/cli.py"]

    def fake_run(
        command: list[str], **_kwargs: object
    ) -> subprocess.CompletedProcess[str]:
        if command == [*smoke, "--version"]:
            return subprocess.CompletedProcess(command, code, printed, "")
        return subprocess.CompletedProcess(command, 0, "", "")

    monkeypatch.setattr(subprocess, "run", fake_run)
    passed, output = upstream.run_checks(tmp_path, "ported", "1.2.4")
    assert passed is passes
    assert printed in output


def wire_main_scan(
    monkeypatch: pytest.MonkeyPatch, pin: upstream.Pin, current: dict[str, str]
) -> None:
    def scan_pins(_root: Path) -> list[upstream.Pin]:
        return [pin]

    def scan_target(_pin: upstream.Pin, _cutoff: datetime) -> str:
        return "v1.2.4"

    def scan_trees(_repo: str, _ref: str, _parents: list[str]) -> dict[str, str]:
        return current

    monkeypatch.setattr(upstream, "pins", scan_pins)
    monkeypatch.setattr(upstream, "target_ref", scan_target)
    monkeypatch.setattr(upstream, "tree_hashes", scan_trees)


def test_main_applies_mechanical_bumps_in_issue_mode(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pin = upstream.Pin.parse("ported", {**RELEASE_PIN, "bump": "auto"})
    current = {"skills/x": "newx", "skills/y": "2" * 40}
    wire_main_scan(monkeypatch, pin, current)
    attempts: list[tuple[object, ...]] = []

    def attempt(*args: object) -> bool:
        attempts.append(args)
        return True

    def forbid_report(*_args: object) -> None:
        raise AssertionError("a mechanical bump was reported for review")

    def dispatch(*args: str) -> str:
        assert args == ("workflow", "run", "ci.yml", "--ref", "main")
        return "dispatched"

    monkeypatch.setattr(upstream, "attempt_bump", attempt)
    monkeypatch.setattr(upstream, "report", forbid_report)
    monkeypatch.setattr(upstream, "gh", dispatch)
    monkeypatch.setattr(sys, "argv", ["upstream.py", "--issues-repo", "owner/issues"])
    assert upstream.main() == 0
    assert len(attempts) == 1
    assert attempts[0][1] == pin
    assert attempts[0][2] == "v1.2.4"
    assert attempts[0][-1] == "owner/issues"


def test_main_reports_nonmechanical_drift_in_issue_mode(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pin = upstream.Pin.parse("ported", RELEASE_PIN)
    current = {"skills/x": "newx", "skills/y": "2" * 40}
    wire_main_scan(monkeypatch, pin, current)
    reports: list[tuple[str, str, str]] = []

    def not_mechanical(
        _pin: upstream.Pin,
        _current: dict[str, str],
        _found: upstream.Drift,
        _target: str,
    ) -> bool:
        return False

    def forbid_attempt(*_args: object) -> bool:
        raise AssertionError("non-mechanical drift was pushed")

    def report(repo: str, title: str, body: str) -> None:
        reports.append((repo, title, body))

    monkeypatch.setattr(upstream, "is_mechanical", not_mechanical)
    monkeypatch.setattr(upstream, "attempt_bump", forbid_attempt)
    monkeypatch.setattr(upstream, "report", report)
    monkeypatch.setattr(sys, "argv", ["upstream.py", "--issues-repo", "owner/issues"])
    assert upstream.main() == 0
    assert len(reports) == 1
    assert reports[0][0] == "owner/issues"


def test_main_without_issues_repo_never_writes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pin = upstream.Pin.parse("ported", {**RELEASE_PIN, "bump": "auto"})
    current = {"skills/x": "newx", "skills/y": "2" * 40}
    wire_main_scan(monkeypatch, pin, current)

    def forbid_write(*_args: object) -> None:
        raise AssertionError("a read-only probe wrote")

    monkeypatch.setattr(upstream, "attempt_bump", forbid_write)
    monkeypatch.setattr(upstream, "report", forbid_write)
    monkeypatch.setattr(sys, "argv", ["upstream.py"])
    assert upstream.main() == 1
