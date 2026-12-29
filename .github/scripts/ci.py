# /// script
# requires-python = ">=3.14"
# dependencies = []
# ///
"""Select and execute repository CI checks without changing generated homes."""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from typing import TypeIs

from upstream import consistency_findings

HARNESS_ROOTS = {
    "opencode": Path("harnesses/opencode"),
    "pi": Path("harnesses/pi/agent/extensions"),
}
SKILL_SHARDS = 4
# Approximate ten-second units from macOS gate timings. Unlisted owners cost one.
SKILL_COST = {
    "rust": 10,
    "autommit": 9,
    "clankctl": 8,
    "odoo-ops": 4,
    "amz-live": 3,
    "ebay-live": 3,
    "monid": 2,
    "ship": 2,
    "galeno": 2,
}


def skill_cost(name: str) -> int:
    return SKILL_COST.get(name, 1)


def skill_shards(names: list[str]) -> list[list[str]]:
    """Start long suites first and assign each to the least loaded runner."""
    loads = [0] * min(SKILL_SHARDS, len(names))
    groups: list[list[str]] = [[] for _ in loads]
    for name in sorted(names, key=skill_cost, reverse=True):
        index = min(range(len(loads)), key=loads.__getitem__)
        groups[index].append(name)
        loads[index] += skill_cost(name)
    return groups


def run(command: list[str], *, cwd: Path, env: dict[str, str] | None = None) -> None:
    """Run a bounded check and propagate failure to the workflow."""
    print(f"+ {' '.join(command)}", flush=True)
    subprocess.run(command, cwd=cwd, env=env, check=True, timeout=1200)


FORBIDDEN_SYNC_IMPORT = re.compile(
    r"""(?:from\s+|import\s*\(\s*|^\s*import\s+)[^"\n]*["'](node:[^"']+)["']"""
)
FORBIDDEN_SYNC_API = re.compile(
    r"""Bun\.file\s*\(|process\.env\b|console\.\w+\s*\(|Date\.now\s*\(|\bfetch\s*\("""
)


def sync_architecture(root: Path) -> None:
    """Reject direct host I/O from sync modules outside the platform boundary."""
    source = root / "sync/src"
    findings: list[str] = []
    for path in sorted(source.rglob("*.ts")):
        if path.relative_to(source).parts[:1] == ("platform",):
            continue
        relative = path.relative_to(root)
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            imported = FORBIDDEN_SYNC_IMPORT.search(line)
            if imported:
                module = next(group for group in imported.groups() if group is not None)
                findings.append(f"{relative}:{number}: direct import {module}")
            if FORBIDDEN_SYNC_API.search(line):
                findings.append(f"{relative}:{number}: direct host API")
    if findings:
        print("\n".join(findings), flush=True)
        raise ValueError(f"{len(findings)} sync architecture violation(s)")


def changed_paths(root: Path, base: str) -> list[Path]:
    """Return paths changed since the merge base, including both sides of renames."""
    diff = subprocess.check_output(
        ["git", "diff", "--name-only", "--no-renames", "-z", f"{base}...HEAD"],
        cwd=root,
    ).decode("utf-8")
    return [Path(name) for name in diff.split("\0") if name]


def plan(root: Path, base: str | None) -> dict[str, list[str]]:
    """Select current owners, including both sides of renames."""
    skills = {
        path.name
        for path in (root / "skills/current").iterdir()
        if (path / "SKILL.md").is_file()
        and ((path / "package.json").is_file() or any(path.rglob("*.py")))
    }
    harnesses = {name for name, path in HARNESS_ROOTS.items() if (root / path).is_dir()}
    if base is None:
        return {"skills": sorted(skills), "harnesses": sorted(harnesses)}
    paths = changed_paths(root, base)
    shared_ci = any(path.parts[0] == ".github" for path in paths)
    shared_skills = shared_ci or any(
        path.is_relative_to("skills/current/galeno")
        or path.as_posix() in {"docs/skills.md", "HARNESS.md"}
        for path in paths
    )
    selected_skills = (
        skills
        if shared_skills
        else {
            path.parts[2]
            for path in paths
            if path.is_relative_to("skills/current") and len(path.parts) > 2
        }
        & skills
    )
    selected_harnesses = (
        harnesses
        if shared_ci
        else {
            path.parts[1]
            for path in paths
            if path.is_relative_to("harnesses") and len(path.parts) > 1
        }
        & harnesses
    )
    return {
        "skills": sorted(selected_skills),
        "harnesses": sorted(selected_harnesses),
    }


def sync_selected(root: Path, base: str | None) -> bool:
    """Select sync gates, which read only sync/, when it or the CI setup changes."""
    return base is None or any(
        path.parts[0] in {"sync", ".github"} for path in changed_paths(root, base)
    )


def metadata(root: Path) -> None:
    """Validate and lint every published skill with its owning validators."""
    skills = sorted(
        path for path in (root / "skills/current").iterdir() if path.is_dir()
    )
    if not skills:
        raise ValueError("No active skills found")
    validator = "skills/current/galeno/scripts/cli.py"
    relative = [str(skill.relative_to(root)) for skill in skills]
    for command in ("quick-validate", "lint"):
        run(["uv", "run", "--script", validator, command, *relative], cwd=root)
    print(f"Validated {len(skills)} active skills", flush=True)
    upstream_consistency(root)
    prose(root)
    sync_architecture(root)


def upstream_consistency(root: Path) -> None:
    """Validate that pinned release versions have exactly their declared copies."""
    findings = consistency_findings(root)
    if findings:
        print("\n".join(findings), flush=True)
        raise ValueError(f"{len(findings)} upstream consumer consistency finding(s)")
    print("Upstream consumers consistent", flush=True)


DASHES = {"\N{EN DASH}": "U+2013 en dash", "\N{EM DASH}": "U+2014 em dash"}


def markdown_paths(root: Path) -> list[Path]:
    """Return tracked and untracked Markdown files, honoring Git ignore rules."""
    try:
        output = subprocess.check_output(
            ["git", "ls-files", "-co", "--exclude-standard", "-z", "--", "*.md"],
            cwd=root,
            stderr=subprocess.DEVNULL,
        ).decode("utf-8")
    except subprocess.CalledProcessError, FileNotFoundError:
        return sorted(root.rglob("*.md"))
    return sorted(root / name for name in output.split("\0") if name)


def prose(root: Path) -> None:
    """Reject en and em dashes in Markdown outside skills, which the skill lint owns."""
    skip = {".git", "node_modules", "legacy"}
    findings: list[str] = []
    paths = markdown_paths(root)
    for path in paths:
        relative = path.relative_to(root)
        if skip & set(relative.parts) or relative.parts[:1] == ("skills",):
            continue
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            findings.extend(
                f"{relative}:{number}: {name}"
                for dash, name in DASHES.items()
                if dash in line
            )
    if findings:
        print("\n".join(findings), flush=True)
        raise ValueError(f"{len(findings)} dash finding(s) in repository prose")


def run_owners(
    root: Path, names: list[str], harnesses: list[str], *, workers: int
) -> None:
    """Run independent owner gates and cancel queued work on failure."""

    def check_skill(name: str) -> None:
        started = perf_counter()
        run(
            [
                "uv",
                "run",
                "--script",
                "skills/current/galeno/scripts/cli.py",
                "gates",
                f"skills/current/{name}",
                "--tests",
            ],
            cwd=root,
        )
        print(f"{name}: {perf_counter() - started:.2f}s", flush=True)

    if workers == 1:
        for name in names:
            check_skill(name)
        for name in harnesses:
            harness(root, name)
        return
    with ThreadPoolExecutor(max_workers=workers) as pool:
        checks = [pool.submit(harness, root, name) for name in harnesses]
        checks.extend(pool.submit(check_skill, name) for name in names)
        try:
            for check in as_completed(checks):
                check.result()
        finally:
            for check in checks:
                check.cancel()


def harness(root: Path, name: str) -> None:
    """Install frozen test dependencies in a temporary copy of the owner."""
    with TemporaryDirectory(prefix=f"agents-ci-{name}-") as temporary:
        target = Path(temporary) / name
        shutil.copytree(
            root / HARNESS_ROOTS[name],
            target,
            ignore=shutil.ignore_patterns("node_modules", ".git"),
        )
        run(["bun", "install", "--frozen-lockfile"], cwd=target)
        paths = [str(target / "node_modules/.bin")]
        if name == "pi":
            run(["bun", "run", "typecheck"], cwd=target)
            # Search tests use a standalone, pinned ripgrep binary.
            bundled = sorted((target / "node_modules/@vscode").glob("ripgrep-*/bin"))
            if not bundled:
                raise ValueError(
                    "Pinned ripgrep package did not include its executable"
                )
            paths.extend(str(path) for path in bundled)
        paths.append(os.environ["PATH"])
        env = os.environ | {"PATH": os.pathsep.join(paths)}
        run(
            ["bun", "test", "--preload", str(root / ".github/scripts/offline-bun.ts")],
            cwd=target,
            env=env,
        )


def local(root: Path, base: str, *, sync: bool) -> None:
    """Overlap sync gates with metadata, then launch the planned owners.

    Sync gates read only sync/, so they run only when the branch changes it.
    """
    selected = plan(root, base)
    sync = sync and any(
        path.is_relative_to("sync") for path in changed_paths(root, base)
    )
    with ThreadPoolExecutor(max_workers=1) as pool:
        gates = (
            pool.submit(run, ["bun", "run", "gates"], cwd=root / "sync")
            if sync
            else None
        )
        metadata(root)
        if gates is not None:
            gates.result()
    names = sorted(selected["skills"], key=skill_cost, reverse=True)
    run_owners(root, names, selected["harnesses"], workers=4)


def is_str_dict(value: object) -> TypeIs[dict[str, object]]:
    """Narrow JSON objects at the workflow boundary."""
    return isinstance(value, dict)


def is_object_list(value: object) -> TypeIs[list[object]]:
    """Narrow JSON arrays before checking their elements."""
    return isinstance(value, list)


def is_str_list(value: object) -> TypeIs[list[str]]:
    """Narrow the planned shard's skill names at the workflow boundary."""
    return is_object_list(value) and all(isinstance(name, str) for name in value)


# The plan output and value that let each job be skipped.
UNSELECTED = {
    "skills": ("skills", "[]"),
    "harnesses": ("harnesses", "[]"),
    "sync-checks": ("sync", "false"),
}


def required(raw: str) -> None:
    """Reject failures and skips unless the plan left the job unselected."""
    needs: object = json.loads(raw)
    if not is_str_dict(needs):
        raise ValueError("CI_NEEDS must be an object")
    planned = needs.get("plan")
    if not is_str_dict(planned) or planned.get("result") != "success":
        raise ValueError("plan did not succeed")
    outputs = planned.get("outputs")
    if not is_str_dict(outputs):
        raise ValueError("Missing plan outputs")
    for name in ("repository-checks", "sync-checks", "skills", "harnesses"):
        job = needs.get(name)
        if not is_str_dict(job):
            raise ValueError(f"Missing job result: {name}")
        result = job.get("result")
        if result == "success":
            continue
        if name in UNSELECTED and result == "skipped":
            output, unselected = UNSELECTED[name]
            if outputs.get(output) == unselected:
                continue
        raise ValueError(f"{name} did not succeed: {result}")
    print("Every selected CI check succeeded", flush=True)


def main() -> int:
    """Dispatch the focused check from the repository root."""
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    selection = commands.add_parser("plan")
    selection.add_argument("--base")
    commands.add_parser("metadata")
    commands.add_parser("sync-architecture")
    skill_checks = commands.add_parser("skills")
    skill_checks.add_argument("--parallel", action="store_true")
    commands.add_parser("required")
    branch = commands.add_parser("local")
    branch.add_argument("--base", default="origin/main")
    branch.add_argument(
        "--sync", action="store_true", help="also run bun run gates in sync/"
    )
    extension = commands.add_parser("harness")
    extension.add_argument("name", choices=sorted(HARNESS_ROOTS))
    args = parser.parse_args()
    root = Path.cwd()
    try:
        if args.command == "plan":
            selected = plan(root, args.base)
            print(json.dumps(selected))
            if output := os.environ.get("GITHUB_OUTPUT"):
                with Path(output).open("a", encoding="utf-8") as stream:
                    for key, names in selected.items():
                        stream.write(f"{key}={json.dumps(names)}\n")
                    sync = sync_selected(root, args.base)
                    stream.write(f"sync={json.dumps(sync)}\n")
                    shards: list[dict[str, object]] = []
                    for index, names in enumerate(skill_shards(selected["skills"])):
                        inputs = [
                            f"skills/current/{name}/{file}"
                            for name in names
                            for file in ("scripts/cli.py", "pyproject.toml")
                        ]
                        inputs.append("skills/current/galeno/scripts/*.py")
                        shards.append(
                            {
                                "id": index,
                                "skills": names,
                                "cache-inputs": "\n".join(inputs),
                            }
                        )
                    stream.write(f"skill-shards={json.dumps(shards)}\n")
        elif args.command == "metadata":
            metadata(root)
        elif args.command == "sync-architecture":
            sync_architecture(root)
        elif args.command == "skills":
            owners: object = json.loads(os.environ["SKILLS"])
            if not is_str_list(owners) or not owners:
                raise ValueError("SKILLS must be a nonempty array of skill names")
            run_owners(root, owners, [], workers=2 if args.parallel else 1)
        elif args.command == "required":
            required(os.environ["CI_NEEDS"])
        elif args.command == "local":
            local(root, args.base, sync=args.sync)
        else:
            harness(root, args.name)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
        print(f"CI check failed: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
