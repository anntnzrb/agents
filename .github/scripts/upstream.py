# /// script
# requires-python = ">=3.14"
# dependencies = []
# ///
"""Report or mechanically resolve upstream drift for pinned skill ports.

Each `skills/current/<skill>/UPSTREAM.json` records the upstream repository,
the commit the port was last synchronized with, and the Git tree hash of every
upstream directory the port derives from. A pin either follows the latest
release (`release`) or the head of a branch (`branch`). An optional `watch`
lists every entry of an upstream directory known at the pin, so new upstream
directories are reported too. Release pins may mark tree drift as mechanically
resolvable with `"bump": "auto"` and may list repo-relative `consumers` whose
embedded version string is rewritten with the pin.

The script compares the pin with the newest upstream target that is at least
`COOLDOWN` old, through `gh`, so fast-moving upstreams settle before a port.
With `--issues-repo`, mechanical release bumps are gated, committed, and pushed
one skill at a time, while drift that needs a human keeps one open issue.
"""

import argparse
import base64
import json
import os
import subprocess
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path, PurePosixPath
from typing import TypeIs
from urllib.parse import quote

COOLDOWN = timedelta(days=14)
FAILURE_OUTPUT_LIMIT = 6000
BOT_NAME = "github-actions[bot]"
BOT_EMAIL = "41898282+github-actions[bot]@users.noreply.github.com"
GIT_CREDENTIAL_HELPER = (
    '!f() { echo username=x-access-token; echo password="$GH_TOKEN"; }; f'
)

type TreeEntry = tuple[str, str, str]


def is_record(value: object) -> TypeIs[dict[str, object]]:
    return isinstance(value, dict)


def is_list(value: object) -> TypeIs[list[object]]:
    return isinstance(value, list)


def _strings(skill: str, field: str, value: object) -> dict[str, str]:
    if not is_record(value) or not value:
        raise ValueError(f"{skill}: {field} must be a non-empty object")
    parsed: dict[str, str] = {}
    for key, item in value.items():
        if not isinstance(item, str):
            raise ValueError(f"{skill}: {field}[{key}] must be a string")
        parsed[key] = item
    return parsed


def _watch(skill: str, value: object) -> dict[str, frozenset[str]]:
    if value is None:
        return {}
    if not is_record(value):
        raise ValueError(f"{skill}: watch must map directories to name lists")
    parsed: dict[str, frozenset[str]] = {}
    for parent, names in value.items():
        if not is_list(names) or not all(isinstance(n, str) for n in names):
            raise ValueError(f"{skill}: watch[{parent}] must be a list of names")
        parsed[parent] = frozenset(str(n) for n in names)
    return parsed


def _consumers(skill: str, value: object) -> tuple[str, ...]:
    if value is None:
        return ()
    if not is_list(value):
        raise ValueError(f"{skill}: consumers must be a list of repo-relative paths")
    consumers: list[str] = []
    for item in value:
        if not isinstance(item, str) or not item:
            raise ValueError(f"{skill}: consumers entries must be non-empty strings")
        path = PurePosixPath(item)
        if (
            path.is_absolute()
            or ".." in path.parts
            or item.endswith("/")
            or "\\" in item
            or "\0" in item
        ):
            raise ValueError(f"{skill}: consumer is not a repo-relative file: {item}")
        consumers.append(item)
    if len(set(consumers)) != len(consumers):
        raise ValueError(f"{skill}: consumers must not repeat paths")
    return tuple(consumers)


def version_string(release: str) -> str:
    """Return the embedded package version: one leading lowercase v removed."""
    return release.removeprefix("v")


@dataclass(frozen=True)
class Pin:
    skill: str
    repo: str
    commit: str
    release: str | None
    branch: str | None
    trees: dict[str, str]
    watch: dict[str, frozenset[str]]
    bump: str | None
    consumers: tuple[str, ...]

    @classmethod
    def parse(cls, skill: str, raw: object) -> Pin:
        if not is_record(raw):
            raise ValueError(f"{skill}: UPSTREAM.json must be an object")
        repo, commit = raw.get("repo"), raw.get("commit")
        release, branch = raw.get("release"), raw.get("branch")
        if not isinstance(repo, str) or not isinstance(commit, str):
            raise ValueError(f"{skill}: repo and commit must be strings")
        if (release is None) == (branch is None):
            raise ValueError(f"{skill}: set exactly one of release or branch")
        if not isinstance(release or branch, str):
            raise ValueError(f"{skill}: release or branch must be a string")
        bump = raw.get("bump")
        if bump is not None and bump != "auto":
            raise ValueError(f'{skill}: bump must be "auto" when set')
        if bump is not None and release is None:
            raise ValueError(f"{skill}: bump auto is only valid with release")
        consumers = _consumers(skill, raw.get("consumers"))
        if consumers and release is None:
            raise ValueError(f"{skill}: consumers are only valid with release")
        if isinstance(release, str) and not version_string(release):
            raise ValueError(f"{skill}: release must contain a version after one v")
        return cls(
            skill,
            repo,
            commit,
            release if isinstance(release, str) else None,
            branch if isinstance(branch, str) else None,
            _strings(skill, "trees", raw.get("trees")),
            _watch(skill, raw.get("watch")),
            bump if isinstance(bump, str) else None,
            consumers,
        )

    @property
    def baseline(self) -> str:
        """The upstream ref the port matches: its release tag or pinned commit."""
        return self.release or self.commit


@dataclass(frozen=True)
class Drift:
    changed: list[str]
    added: list[str]

    def __bool__(self) -> bool:
        return bool(self.changed or self.added)


def pins(root: Path) -> list[Pin]:
    found: list[Pin] = []
    for path in sorted((root / "skills/current").glob("*/UPSTREAM.json")):
        skill = path.parent.name
        found.append(Pin.parse(skill, json.loads(path.read_text(encoding="utf-8"))))
    return found


def lookup_parents(pin: Pin) -> list[str]:
    parents = {str(Path(path).parent) for path in pin.trees} | set(pin.watch)
    return sorted(parents)


def drift(pin: Pin, current: dict[str, str]) -> Drift:
    """Pinned paths that changed or vanished, and unknown watched entries."""
    changed = [path for path, tree in pin.trees.items() if current.get(path) != tree]
    added = sorted(
        path
        for path in current
        if (parent := str(Path(path).parent)) in pin.watch
        and Path(path).name not in pin.watch[parent]
    )
    return Drift(changed, added)


def issue_title(pin: Pin) -> str:
    return f"skills({pin.skill}): upstream {pin.repo} changed ported sources"


def issue_body(
    pin: Pin, target: str, found: Drift, *, failure: str | None = None
) -> str:
    baseline_encoded = quote(pin.baseline, safe="")
    target_encoded = quote(target, safe="")
    sections = [
        f"Upstream `{pin.repo}` moved from `{pin.baseline}` to `{target}`.",
        f"Compare: https://github.com/{pin.repo}/compare/{baseline_encoded}...{target_encoded}",
    ]
    if found.changed:
        listed = "\n".join(f"- `{path}`" for path in found.changed)
        paths = " ".join(found.changed)
        sections.append(
            f"Changed or removed pinned directories:\n\n{listed}\n\n"
            "Upstream-only diff, unaffected by local adaptations:\n\n"
            f"```sh\ngit diff {pin.baseline} {target} -- {paths}\n```"
        )
    if found.added:
        listed = "\n".join(f"- `{path}`" for path in found.added)
        sections.append(f"New upstream directories not yet reviewed:\n\n{listed}")
    sections.append(
        f"Port the relevant upstream changes into `skills/current/{pin.skill}/`, "
        "keeping local adaptations. Apply the skill gate in `docs/skills.md` "
        "to the ported text, including its final authoring review. Never copy an "
        "upstream `description`: it is the skill's trigger, so keep the local one "
        "or rewrite it under the metadata budget and compare a request that should "
        "load the skill with a near-miss that should not. Then update "
        f"`skills/current/{pin.skill}/UPSTREAM.json`: the commit, the release "
        "for release pins, every tree hash, and each reviewed new directory in "
        "`watch`, ported or not. This issue is updated while the pin stays behind."
    )
    if failure is not None:
        trimmed = failure[-FAILURE_OUTPUT_LIMIT:]
        sections.append(
            "The mechanical bump failed its checks, so no bump was pushed. "
            f"Failure output:\n\n````text\n{trimmed}\n````"
        )
    return "\n\n".join(sections)


def gh(*args: str) -> str:
    return subprocess.run(
        ["gh", *args], capture_output=True, text=True, check=True, timeout=120
    ).stdout.strip()


def git(root: Path, *args: str) -> None:
    subprocess.run(["git", *args], cwd=root, check=True, timeout=120)


def _fallback_skill_files(skill_dir: Path) -> list[Path]:
    skipped = {"__pycache__", "node_modules"}
    return sorted(
        path
        for path in skill_dir.rglob("*")
        if path.is_file()
        and not any(
            part.startswith(".") or part in skipped
            for part in path.relative_to(skill_dir).parts
        )
    )


def _skill_files(root: Path, skill_dir: Path) -> list[Path]:
    """List tracked and unignored skill files, with a non-Git fallback."""
    relative = skill_dir.relative_to(root).as_posix()
    try:
        listed = subprocess.run(
            [
                "git",
                "ls-files",
                "-z",
                "--cached",
                "--others",
                "--exclude-standard",
                "--",
                relative,
            ],
            cwd=root,
            capture_output=True,
            check=False,
            timeout=30,
        )
    except OSError:
        return _fallback_skill_files(skill_dir)
    if listed.returncode != 0:
        return _fallback_skill_files(skill_dir)
    return sorted(
        root / name
        for name in listed.stdout.decode("utf-8", "surrogateescape").split("\0")
        if name and (root / name).is_file()
    )


def consistency_findings(root: Path) -> list[str]:
    """Find broken declared consumers and undeclared in-skill version copies."""
    root = root.resolve()
    findings: list[str] = []
    for pin in pins(root):
        if pin.release is None:
            continue
        version = version_string(pin.release)
        encoded = version.encode("utf-8")
        declared = set(pin.consumers)
        for consumer in pin.consumers:
            path = root / consumer
            if not path.is_file():
                findings.append(f"{consumer}: declared upstream consumer is missing")
            elif encoded not in path.read_bytes():
                findings.append(
                    f"{consumer}: declared upstream consumer lacks version {version}"
                )
        skill_dir = root / "skills/current" / pin.skill
        pin_file = (skill_dir / "UPSTREAM.json").resolve()
        for path in _skill_files(root, skill_dir):
            if path.resolve() == pin_file:
                continue
            relative = path.relative_to(root).as_posix()
            if relative in declared or encoded not in path.read_bytes():
                continue
            findings.append(
                f"{relative}: contains upstream version {version} but is not "
                f"declared in skills/current/{pin.skill}/UPSTREAM.json consumers"
            )
    return findings


def tree_entries(repo: str, tree: str) -> dict[str, TreeEntry] | None:
    """Read a recursive Git tree; None means it cannot prove a mechanical diff."""
    raw: object = json.loads(gh("api", f"repos/{repo}/git/trees/{tree}?recursive=1"))
    if not is_record(raw) or raw.get("truncated") is not False:
        return None
    entries = raw.get("tree")
    if not is_list(entries):
        return None
    parsed: dict[str, TreeEntry] = {}
    for entry in entries:
        if not is_record(entry):
            return None
        path, mode, kind, sha = (
            entry.get("path"),
            entry.get("mode"),
            entry.get("type"),
            entry.get("sha"),
        )
        if not all(isinstance(value, str) for value in (path, mode, kind, sha)):
            return None
        parsed[str(path)] = (str(mode), str(kind), str(sha))
    return parsed


def blob_bytes(repo: str, sha: str) -> bytes | None:
    raw: object = json.loads(gh("api", f"repos/{repo}/git/blobs/{sha}"))
    if not is_record(raw) or raw.get("encoding") != "base64":
        return None
    content = raw.get("content")
    if not isinstance(content, str):
        return None
    try:
        return base64.b64decode(content)
    except ValueError:
        return None


def mechanical_tree_change(
    repo: str,
    old_tree: str,
    new_tree: str,
    old_version: str,
    new_version: str,
) -> bool:
    """Whether two trees differ only by the release version in blob bytes."""
    old_entries = tree_entries(repo, old_tree)
    new_entries = tree_entries(repo, new_tree)
    if old_entries is None or new_entries is None:
        return False
    old_shape = {path: (mode, kind) for path, (mode, kind, _sha) in old_entries.items()}
    new_shape = {path: (mode, kind) for path, (mode, kind, _sha) in new_entries.items()}
    if old_shape != new_shape:
        return False
    old_encoded = old_version.encode("utf-8")
    new_encoded = new_version.encode("utf-8")
    for path, (_mode, kind, old_sha) in old_entries.items():
        _new_mode, _kind, new_sha = new_entries[path]
        if kind == "tree" or old_sha == new_sha:
            continue
        if kind != "blob":
            return False
        old_blob = blob_bytes(repo, old_sha)
        new_blob = blob_bytes(repo, new_sha)
        if old_blob is None or new_blob is None:
            return False
        if old_blob.replace(old_encoded, new_encoded) != new_blob:
            return False
    return True


def is_mechanical(pin: Pin, current: dict[str, str], found: Drift, target: str) -> bool:
    """Whether release drift can be resolved without upstream review."""
    if pin.release is None or found.added:
        return False
    if any(path not in current for path in found.changed):
        return False
    if pin.bump == "auto":
        return True
    old_version = version_string(pin.release)
    new_version = version_string(target)
    return all(
        mechanical_tree_change(
            pin.repo,
            pin.trees[path],
            current[path],
            old_version,
            new_version,
        )
        for path in found.changed
    )


def release_commit(repo: str, release: str) -> str:
    ref = quote(release, safe="")
    return gh("api", f"repos/{repo}/commits/{ref}", "--jq", ".sha")


def apply_bump(
    root: Path, pin: Pin, target: str, commit: str, current: dict[str, str]
) -> list[str]:
    """Rewrite a release pin and its consumers; return repo-relative paths."""
    if pin.release is None:
        raise ValueError(f"{pin.skill}: branch pins never bump mechanically")
    pin_relative = f"skills/current/{pin.skill}/UPSTREAM.json"
    pin_path = root / pin_relative
    raw: object = json.loads(pin_path.read_text(encoding="utf-8"))
    if not is_record(raw) or not is_record(raw.get("trees")):
        raise ValueError(f"{pin.skill}: UPSTREAM.json must be an object")
    trees = raw["trees"]
    if not is_record(trees):
        raise ValueError(f"{pin.skill}: trees must be an object")
    for path in pin.trees:
        if path not in current:
            raise ValueError(f"{pin.skill}: upstream tree vanished: {path}")
        trees[path] = current[path]
    old_version = version_string(pin.release).encode("utf-8")
    new_version = version_string(target).encode("utf-8")
    replacements: list[tuple[Path, bytes]] = []
    for consumer in pin.consumers:
        path = root / consumer
        content = path.read_bytes()
        if old_version not in content:
            raise ValueError(
                f"{consumer}: declared upstream consumer lacks version "
                f"{version_string(pin.release)}"
            )
        replacements.append((path, content.replace(old_version, new_version)))

    raw["release"] = target
    raw["commit"] = commit
    pin_path.write_text(json.dumps(raw, indent=2) + "\n", encoding="utf-8")
    for path, content in replacements:
        path.write_bytes(content)
    return [pin_relative, *pin.consumers]


def backups(root: Path, paths: Sequence[str]) -> dict[str, bytes]:
    return {path: (root / path).read_bytes() for path in paths}


def restore(root: Path, saved: dict[str, bytes]) -> None:
    for path, content in saved.items():
        (root / path).write_bytes(content)


def run_checks(
    root: Path, skill: str, package_version: str | None = None
) -> tuple[bool, str]:
    """Run the consistency check, the skill's gates, and an optional smoke test.

    With `package_version`, the skill's wrapper must start and print that version.
    A release tag can exist before, or without, its published package.
    """
    output: list[str] = []
    commands = [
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
            f"skills/current/{skill}",
            "--tests",
        ],
    ]
    smoke = [
        "uv",
        "run",
        "--script",
        f"skills/current/{skill}/scripts/cli.py",
        "--version",
    ]
    if package_version is not None:
        commands.append(smoke)
    env = {
        key: value
        for key, value in os.environ.items()
        if key not in {"GH_TOKEN", "GITHUB_TOKEN"}
    }
    for command in commands:
        try:
            completed = subprocess.run(
                command,
                cwd=root,
                env=env,
                capture_output=True,
                text=True,
                check=False,
                timeout=1800,
            )
        except subprocess.TimeoutExpired as exc:
            stdout = exc.stdout if isinstance(exc.stdout, str) else ""
            stderr = exc.stderr if isinstance(exc.stderr, str) else ""
            output.append(
                f"$ {' '.join(command)}\n{stdout}{stderr}timed out after 1800 seconds\n"
            )
            return False, "".join(output)
        output.append(f"$ {' '.join(command)}\n{completed.stdout}{completed.stderr}")
        if completed.returncode != 0:
            return False, "".join(output)
        if command is smoke and package_version not in completed.stdout.split():
            output.append(f"the wrapper did not print version {package_version}\n")
            return False, "".join(output)
    return True, "".join(output)


def issue_number(repo: str, title: str) -> str | None:
    number = gh(
        "issue", "list", "--repo", repo, "--state", "open", "--search",
        f'"{title}" in:title', "--json", "number,title", "--jq",
        f'map(select(.title == "{title}")) | first | .number // empty',
    )  # fmt: skip
    return number or None


def report(repo: str, title: str, body: str) -> None:
    """Create the open issue with this title, or refresh its body."""
    number = issue_number(repo, title)
    if number:
        _ = gh("issue", "edit", number, "--repo", repo, "--body", body)
        print(f"updated #{number}: {title}")
        return
    print(gh("issue", "create", "--repo", repo, "--title", title, "--body", body))


def commit_and_push(
    root: Path,
    pin: Pin,
    target: str,
    paths: Sequence[str],
    issue: str | None,
) -> None:
    git(root, "add", "--", *paths)
    subject = f"skills({pin.skill}): bump upstream to {target}"
    command = [
        "-c",
        f"user.name={BOT_NAME}",
        "-c",
        f"user.email={BOT_EMAIL}",
        "commit",
        "-m",
        subject,
    ]
    if issue is not None:
        command.extend(["-m", f"Closes #{issue}"])
    git(root, *command)
    if not os.environ.get("GH_TOKEN"):
        raise ValueError("GH_TOKEN is required to push a mechanical bump")
    git(
        root,
        "-c",
        "credential.helper=",
        "-c",
        f"credential.helper={GIT_CREDENTIAL_HELPER}",
        "push",
        "origin",
        "HEAD:main",
    )


def attempt_bump(
    root: Path,
    pin: Pin,
    target: str,
    found: Drift,
    current: dict[str, str],
    issues_repo: str,
) -> bool:
    """Gate and publish one mechanical bump; report gate failure instead."""
    pin_relative = f"skills/current/{pin.skill}/UPSTREAM.json"
    paths = [pin_relative, *pin.consumers]
    saved = backups(root, paths)
    commit = release_commit(pin.repo, target)
    verified = tree_hashes(pin.repo, commit, lookup_parents(pin))
    if verified != current:
        raise ValueError(
            f"{pin.skill}: release {target} moved while it was being checked"
        )
    try:
        changed = apply_bump(root, pin, target, commit, current)
    except OSError, ValueError:
        restore(root, saved)
        raise
    package_version = version_string(target) if pin.bump == "auto" else None
    passed, output = run_checks(root, pin.skill, package_version)
    if not passed:
        restore(root, saved)
        report(
            issues_repo,
            issue_title(pin),
            issue_body(pin, target, found, failure=output),
        )
        print(f"{pin.skill}: mechanical bump failed its checks; issue refreshed")
        return False
    commit_and_push(
        root, pin, target, changed, issue_number(issues_repo, issue_title(pin))
    )
    print(f"{pin.skill}: pushed mechanical bump to {target}")
    return True


def settled_release(
    releases: Sequence[object], pinned: str, cutoff: datetime
) -> str | None:
    """Newest stable release published by `cutoff`, unless the pin is that new."""
    stable = sorted(
        (
            (datetime.fromisoformat(published), tag)
            for entry in releases
            if is_record(entry)
            and not entry.get("draft")
            and not entry.get("prerelease")
            and isinstance(tag := entry.get("tag_name"), str)
            and isinstance(published := entry.get("published_at"), str)
        ),
        reverse=True,
    )
    for published, tag in stable:
        if tag == pinned:
            return None
        if published <= cutoff:
            return tag
    return None


def target_ref(pin: Pin, cutoff: datetime) -> str | None:
    """The upstream ref to compare against, or None when the pin is not behind it."""
    if pin.release is not None:
        releases: object = json.loads(
            gh("api", f"repos/{pin.repo}/releases?per_page=100")
        )
        return settled_release(
            releases if is_list(releases) else [], pin.release, cutoff
        )
    until = cutoff.strftime("%Y-%m-%dT%H:%M:%SZ")
    branch = quote(pin.branch or "", safe="")
    settled = gh(
        "api", f"repos/{pin.repo}/commits?sha={branch}&until={until}&per_page=1",
        "--jq", ".[0].sha // empty",
    )  # fmt: skip
    if not settled:
        return None
    status = gh(
        "api", f"repos/{pin.repo}/compare/{settled}...{pin.commit}", "--jq", ".status"
    )
    # A merged side branch can surface an older commit that lacks the pin
    # ("diverged"); only a settled head that contains the pin is newer.
    return settled if status == "behind" else None


def tree_hashes(repo: str, ref: str, parents: list[str]) -> dict[str, str]:
    """Map each directory under `parents` at `ref` to its tree hash."""
    hashes: dict[str, str] = {}
    encoded_ref = quote(ref, safe="")
    for parent in parents:
        encoded_parent = quote(parent, safe="/")
        listing: object = json.loads(
            gh("api", f"repos/{repo}/contents/{encoded_parent}?ref={encoded_ref}")
        )
        entries: list[object] = listing if is_list(listing) else []
        for entry in entries:
            if is_record(entry) and entry.get("type") == "dir":
                path, sha = entry.get("path"), entry.get("sha")
                if isinstance(path, str) and isinstance(sha, str):
                    hashes[path] = sha
    return hashes


def check_consistency(root: Path) -> int:
    findings = consistency_findings(root)
    if findings:
        print("\n".join(findings))
        return 1
    print("upstream consumers: consistent")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--issues-repo",
        help="push mechanical bumps and report reviewable drift in owner/repo",
    )
    parser.add_argument(
        "--check-consistency",
        action="store_true",
        help="validate pin consumers without network access",
    )
    args = parser.parse_args()
    issues_repo: str | None = args.issues_repo
    consistency_only: bool = args.check_consistency
    root = Path(__file__).resolve().parents[2]
    if consistency_only:
        if issues_repo:
            parser.error("--check-consistency cannot be combined with network modes")
        return check_consistency(root)
    cutoff = datetime.now(UTC) - COOLDOWN
    behind = 0
    pushed = False
    for pin in pins(root):
        target = target_ref(pin, cutoff)
        if target is None:
            print(f"{pin.skill}: no {pin.repo} change older than {COOLDOWN.days} days")
            continue
        current = tree_hashes(pin.repo, target, lookup_parents(pin))
        found = drift(pin, current)
        if not found:
            print(f"{pin.skill}: current with {pin.repo} {target}")
            continue
        behind += 1
        mechanical = is_mechanical(pin, current, found, target)
        print(
            f"{pin.skill}: {len(found.changed)} changed, {len(found.added)} new "
            f"in {pin.repo} {target}"
            + ("; mechanical" if mechanical else "; needs review")
        )
        if mechanical and issues_repo is not None:
            pushed = (
                attempt_bump(root, pin, target, found, current, issues_repo) or pushed
            )
            continue
        if issues_repo:
            report(issues_repo, issue_title(pin), issue_body(pin, target, found))
    if pushed:
        print(gh("workflow", "run", "ci.yml", "--ref", "main"))
    return 0 if issues_repo or not behind else 1


if __name__ == "__main__":
    sys.exit(main())
