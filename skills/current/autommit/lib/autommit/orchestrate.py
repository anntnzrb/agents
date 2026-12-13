"""Own the autommit loop: prepare, plan, validate, critique, apply."""

import json
import os
import re
import signal
import sys
import tempfile
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from types import FrameType
from typing import Final, Literal, TypeIs

from autommit.client import HttpResponse, ModelRequest, call_critic, call_planner
from autommit.config import ConfigOverrides, load_config
from autommit.errors import AutommitError, CancelledError
from autommit.git import try_git
from autommit.hooks import run_pre_commit_gate
from autommit.inventory import (
    CRITIC_SYSTEM,
    PLAN_SYSTEM,
    CriticEvidence,
    FileInventory,
    PlannerEvidence,
    build_inventory,
    planner_diff,
    render_critic_prompt,
    render_planner_prompt,
    stack_correction,
)
from autommit.proposal import (
    normalize_atomicity_decision,
    normalize_proposal,
    requires_atomicity_review,
)
from autommit.service import apply, prepare, validate_plan
from autommit.transaction import format_recovery_hint, read_recovery_point

_json_loads: Callable[..., object] = json.loads


def _is_list(val: object) -> TypeIs[list[object]]:
    return isinstance(val, list)


def _list_val(val: object) -> list[object]:
    return val if _is_list(val) else []


def _is_dict(val: object) -> TypeIs[dict[str, object]]:
    return isinstance(val, dict)


def _str_tuple(val: object) -> tuple[str, ...]:
    if _is_list(val):
        return tuple(item for item in val if isinstance(item, str))
    return ()


def _dict_list(val: object) -> list[dict[str, object]]:
    if not _is_list(val):
        return []
    return [item for item in val if _is_dict(item)]


def _int_val(val: object, default: int = 0) -> int:
    return val if isinstance(val, int) and not isinstance(val, bool) else default


SCHEMA: Final[str] = "autommit/v1"
MAX_PLAN_ATTEMPTS: Final[int] = 3
MAX_FORCED_SPLIT_ATTEMPTS: Final[int] = 3
MAX_CRITIC_ATTEMPTS: Final[int] = 2
RETRYABLE_PLAN_CODES: Final[frozenset[str]] = frozenset(
    {"invalid_plan", "split_required"}
)
MIN_SPLIT_COMMITS: Final[int] = 2
MAX_ERROR_CHARS: Final[int] = 2000
_SUBJECT: Final[re.Pattern[str]] = re.compile(r"^### \S+ (.+)$", re.MULTILINE)
_CONVENTIONAL: Final[re.Pattern[str]] = re.compile(r"[a-z]+(\([^)]*\))?!?: ")
_PREFIX: Final[re.Pattern[str]] = re.compile(r"[a-z][a-z0-9-]*(\([^)]*\))?!?: ")


@dataclass(frozen=True, slots=True)
class RunOptions:
    """Everything one single-command run needs."""

    repo: Path
    scope: Literal["auto", "staged", "all"] = "auto"
    context: tuple[str, ...] = ()
    model: str | None = None
    base_url: str | None = None
    api_key: str | None = None
    timeout: float | None = None
    reasoning_effort: str | None = None
    smoke: str | None = None
    base: str | None = None
    dry_run: bool = False
    json_output: bool = False
    no_verify: bool = False
    post: Callable[[dict[str, object]], HttpResponse] | None = None


@dataclass(frozen=True, slots=True)
class _Brain:
    """Resolved endpoint settings shared by every model call."""

    model: str
    base_url: str
    api_key: str
    timeout: float
    reasoning_effort: str | None = None
    notify: Callable[[str], None] | None = None
    fallback_models: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class _PlanContext:
    """Everything the plan and critic steps need."""

    options: RunOptions
    brain: _Brain
    snapshot: str
    plan_path: Path
    decision_path: Path
    evidence: PlannerEvidence
    staged_count: int
    hunk_count: int
    diff: str
    move_commit: dict[str, object] | None = None
    whole_files: frozenset[str] = frozenset()


def _raise_cancelled(signum: int, frame: object) -> None:
    del signum, frame
    raise CancelledError


type _SignalHandler = (
    Callable[[int, FrameType | None], object] | int | signal.Handlers | None
)


def _install_signal_handlers() -> dict[int, _SignalHandler]:
    previous: dict[int, _SignalHandler] = {}
    for name in ("SIGINT", "SIGTERM"):
        signum: object = getattr(signal, name, None)
        if not isinstance(signum, int):
            continue
        previous[signum] = signal.getsignal(signum)
        _ = signal.signal(signum, _raise_cancelled)
    return previous


def _restore_signal_handlers(previous: dict[int, _SignalHandler]) -> None:
    for signum, handler in previous.items():
        if handler is not None:
            _ = signal.signal(signum, handler)


def _write(message: str) -> None:
    _ = sys.stdout.write(message + "\n")
    _ = sys.stdout.flush()


def _write_error(message: str) -> None:
    _ = sys.stderr.write(message + "\n")
    _ = sys.stderr.flush()


def _note(options: RunOptions, message: str) -> None:
    """Write one human line to stdout unless the caller asked for JSON."""
    if options.json_output:
        return
    _write(message)


def _stderr_line(message: str) -> None:
    _ = sys.stderr.write(message + "\n")
    _ = sys.stderr.flush()


def _progress(options: RunOptions, message: str) -> None:
    """Announce a blocking stage on stderr; machine output stays on stdout."""
    if not options.json_output:
        _stderr_line(message)


def _emit(payload: dict[str, object], *, error: bool = False) -> None:
    stream = sys.stderr if error else sys.stdout
    _ = stream.write(json.dumps(payload, separators=(",", ":")) + "\n")
    _ = stream.flush()


def _success(data: object) -> dict[str, object]:
    return {"schema": SCHEMA, "ok": True, "command": "run", "result": data}


def _failure(error: AutommitError, message: str) -> dict[str, object]:
    return {
        "schema": SCHEMA,
        "ok": False,
        "command": "run",
        "error": {"code": error.code, "message": message},
    }


def _recovery_hint(repo: Path) -> str | None:
    result = try_git(repo, "rev-parse", "--absolute-git-dir")
    if result.returncode != 0:
        return None
    point = read_recovery_point(Path(result.stdout.strip()).resolve())
    if point is None:
        return None
    return format_recovery_hint(point.ref, point.before)


def _planner_request(
    brain: _Brain, evidence: PlannerEvidence, label: str
) -> ModelRequest:
    return ModelRequest(
        model=brain.model,
        base_url=brain.base_url,
        api_key=brain.api_key,
        timeout=brain.timeout,
        system=PLAN_SYSTEM,
        user=render_planner_prompt(evidence),
        reasoning_effort=brain.reasoning_effort,
        label=label,
        notify=brain.notify,
        fallback_models=brain.fallback_models,
    )


def _critic_request(
    brain: _Brain, evidence: CriticEvidence, label: str
) -> ModelRequest:
    return ModelRequest(
        model=brain.model,
        base_url=brain.base_url,
        api_key=brain.api_key,
        timeout=brain.timeout,
        system=CRITIC_SYSTEM,
        user=render_critic_prompt(evidence),
        reasoning_effort=brain.reasoning_effort,
        label=label,
        notify=brain.notify,
        fallback_models=brain.fallback_models,
    )


def _with_correction(
    evidence: PlannerEvidence, correction: str | None
) -> PlannerEvidence:
    return PlannerEvidence(
        inventory=evidence.inventory,
        staged_files=evidence.staged_files,
        repository_context=evidence.repository_context,
        user_context=evidence.user_context,
        correction=correction,
        diff=evidence.diff,
    )


def _brain(options: RunOptions) -> _Brain:
    config = load_config(
        overrides=ConfigOverrides(
            model=options.model,
            base_url=options.base_url,
            api_key=options.api_key,
            timeout=options.timeout,
            reasoning_effort=options.reasoning_effort,
        ),
        environ=os.environ,
    )
    return _Brain(
        model=config.model,
        base_url=config.base_url,
        api_key=config.api_key,
        timeout=config.timeout,
        reasoning_effort=config.reasoning_effort,
        notify=None if options.json_output else _stderr_line,
        fallback_models=config.fallback_models,
    )


def _attempt_plan(
    context: _PlanContext,
    evidence: PlannerEvidence,
    *,
    require_split: bool,
    attempts: int,
) -> tuple[tuple[dict[str, object], bool] | None, str]:
    """Run a bounded planner loop, feeding exact validation errors back.

    Returns the settled plan (or None) and the last validation error. Pure
    renames never reach the model; their move-only commit is appended here,
    and the split and critic gates judge the model's commits alone.
    """
    current = evidence
    last_error = ""
    stage = "Replanning for the critic" if require_split else "Planning"
    for attempt in range(1, max(1, attempts) + 1):
        try:
            planned = call_planner(
                _planner_request(
                    context.brain, current, f"{stage} (attempt {attempt}/{attempts})"
                ),
                post=context.options.post,
            )
            planned = _dedupe_whole_files(
                _whole_file_selectors(planned, context.whole_files)
            )
            model_proposal = normalize_proposal(planned)
            if require_split and len(model_proposal.commits) < MIN_SPLIT_COMMITS:
                raise AutommitError(
                    "split_required",
                    "Atomicity review requires at least two commits.",
                )
            payload = _with_move_commit(planned, context.move_commit)
            _ = context.plan_path.write_text(json.dumps(payload), encoding="utf-8")
            _ = validate_plan(context.options.repo, context.snapshot, context.plan_path)
        except AutommitError as error:
            if error.code not in RETRYABLE_PLAN_CODES:
                raise
            last_error = error.message
            # keep the standing correction (the critic's concerns) and add the rejection
            current = _with_correction(
                evidence, stack_correction(evidence.correction, error.message)
            )
            continue
        return (payload, requires_atomicity_review(model_proposal, context.diff)), ""
    return None, last_error


def _plan(
    context: _PlanContext, evidence: PlannerEvidence
) -> tuple[tuple[dict[str, object], bool] | None, str]:
    """Plan the staged snapshot; a moves-only snapshot needs no model."""
    if not evidence.staged_files and context.move_commit is not None:
        payload: dict[str, object] = {"commits": [context.move_commit]}
        _ = context.plan_path.write_text(json.dumps(payload), encoding="utf-8")
        _ = validate_plan(context.options.repo, context.snapshot, context.plan_path)
        return (payload, False), ""
    if context.move_commit is not None:
        changes_raw = context.move_commit.get("changes")
        moved = len(changes_raw) if _is_list(changes_raw) else 0
        _progress(
            context.options,
            f"Committing {moved} pure rename(s) as one move-only commit.",
        )
    return _attempt_plan(
        context, evidence, require_split=False, attempts=MAX_PLAN_ATTEMPTS
    )


def _whole_file_selectors(
    planned: dict[str, object], whole_files: frozenset[str]
) -> dict[str, object]:
    """Select hunkless files whole: no other selector can apply to them."""
    commits = planned.get("commits")
    if not whole_files or not _is_list(commits):
        return planned
    new_commits: list[object] = []
    for commit in commits:
        if _is_dict(commit):
            raw_changes = commit.get("changes", [])
            if _is_list(raw_changes):
                new_changes: list[object] = [
                    {**change, "hunks": "all"}
                    if _is_dict(change) and change.get("path") in whole_files
                    else change
                    for change in raw_changes
                ]
                new_commits.append({**commit, "changes": new_changes})
            else:
                new_commits.append(commit)
        else:
            new_commits.append(commit)
    return {**planned, "commits": new_commits}


def _dedupe_whole_files(planned: dict[str, object]) -> dict[str, object]:
    """Keep a file selected whole only in its first whole-file commit.

    Every other selection of that file is redundant, so it is dropped; a commit
    left empty is removed and dependency indices are remapped.
    """
    commits = _dict_list(planned.get("commits", []))
    owner: dict[str, int] = {}
    for index, commit in enumerate(commits):
        for change in _dict_list(commit.get("changes", [])):
            path = str(change.get("path"))
            if change.get("hunks") == "all" and path not in owner:
                owner[path] = index
    kept: list[dict[str, object]] = []
    remap: dict[int, int] = {}
    for index, commit in enumerate(commits):
        changes = [
            change
            for change in _dict_list(commit.get("changes", []))
            if owner.get(str(change.get("path")), index) == index
            and not (change.get("hunks") != "all" and str(change.get("path")) in owner)
        ]
        if changes:
            remap[index] = len(kept)
            kept.append({**commit, "changes": changes})
    if len(kept) == len(commits) and all(
        len(_dict_list(a.get("changes", []))) == len(_dict_list(b.get("changes", [])))
        for a, b in zip(kept, commits, strict=True)
    ):
        return planned
    return {
        **planned,
        "commits": [
            {
                **commit,
                "dependencies": [
                    remap[dep]
                    for dep in _list_val(commit.get("dependencies"))
                    if isinstance(dep, int)
                    and not isinstance(dep, bool)
                    and dep in remap
                ],
            }
            for commit in kept
        ],
    }


def _with_move_commit(
    planned: dict[str, object], move_commit: dict[str, object] | None
) -> dict[str, object]:
    """Append the move-only commit and apply it first: later commits use its paths."""
    if move_commit is None:
        return planned
    raw_commits = planned.get("commits", [])
    commits = raw_commits if _is_list(raw_commits) else []
    move_index = len(commits)
    updated_commits: list[object] = []
    for commit in commits:
        if _is_dict(commit):
            raw_deps = commit.get("dependencies", [])
            deps = list(raw_deps) if _is_list(raw_deps) else []
            updated_commits.append({**commit, "dependencies": [*deps, move_index]})
        else:
            updated_commits.append(commit)
    updated_commits.append(move_commit)
    return {
        **planned,
        "commits": updated_commits,
    }


def _path_prefix(repo: Path, sources: tuple[str, ...]) -> str | None:
    """Return the subject prefix most used by recent commits on the moved sources."""
    result = try_git(repo, "log", "-20", "--format=%s", "--", *sources)
    if result.returncode != 0:
        return None
    prefixes = [
        match.group(0)[:-2]
        for line in result.stdout.splitlines()
        if (match := _PREFIX.match(line))
    ]
    if not prefixes:
        return None
    counts = Counter(prefixes)
    best = max(counts.values())
    return next(prefix for prefix in prefixes if counts[prefix] == best)


def _move_commit(
    moves: tuple[str, ...],
    repository_context: str,
    prefix: str | None = None,
) -> dict[str, object] | None:
    """One deterministic move-only commit for renames with identical content.

    The subject reuses the prefix that the moved files' own history uses; without
    one, it follows whether recent repository subjects are conventional.
    """
    if not moves:
        return None
    subjects = [m.group(1) for m in _SUBJECT.finditer(repository_context)]
    conventional = sum(1 for subject in subjects if _CONVENTIONAL.match(subject))
    if prefix is not None:
        summary = f"{prefix}: move files without content changes"
    elif subjects and conventional * 2 > len(subjects):
        summary = "refactor: move files without content changes"
    else:
        summary = "Move files without content changes"
    return {
        "summary": summary,
        "details": [f"Rename {len(moves)} file(s); content is unchanged."],
        "dependencies": [],
        "changes": [{"path": path, "hunks": "all"} for path in moves],
    }


def _brief(message: str) -> str:
    if len(message) <= MAX_ERROR_CHARS:
        return message
    return message[:MAX_ERROR_CHARS].rstrip() + " ..."


def _forced_split_correction(concerns: tuple[str, ...], rationale: str) -> str:
    listed = "\n".join(f"- {concern}" for concern in concerns)
    return (
        "The independent atomicity critic rejected the single-commit proposal.\n"
        f"Concerns:\n{listed}\n"
        f"Rationale: {rationale}\n"
        "Return at least two commits in `commits`: one commit per concern above. "
        "A single commit is rejected."
    )


def _review(context: _PlanContext, proposal_payload: dict[str, object]) -> Path | None:
    """Run the critic gate; return a decision file when one is required."""
    _progress(context.options, "Reviewing atomicity...")
    provisional = normalize_proposal(proposal_payload)
    first = provisional.commits[0]
    evidence = CriticEvidence(
        summary=first.summary,
        details=first.details,
        staged_count=context.staged_count,
        hunk_count=context.hunk_count,
        diff=context.diff,
    )
    decision: dict[str, object] | None = None
    for attempt in range(1, MAX_CRITIC_ATTEMPTS + 1):
        try:
            decision = call_critic(
                _critic_request(
                    context.brain,
                    evidence,
                    f"Reviewing atomicity (attempt {attempt}/{MAX_CRITIC_ATTEMPTS})",
                ),
                post=context.options.post,
            )
        except AutommitError as error:
            if error.code != "invalid_atomicity_decision":
                raise
            continue
        break
    if decision is None:
        raise AutommitError(
            "invalid_atomicity_decision",
            f"Atomicity critic produced no verdict after {MAX_CRITIC_ATTEMPTS} attempts.",
        )
    verdict = normalize_atomicity_decision(decision)
    if verdict.decision == "accept":
        _ = context.decision_path.write_text(json.dumps(decision), encoding="utf-8")
        return context.decision_path
    forced, last_error = _attempt_plan(
        context,
        _with_correction(
            context.evidence,
            _forced_split_correction(verdict.concerns, verdict.rationale),
        ),
        require_split=True,
        attempts=MAX_FORCED_SPLIT_ATTEMPTS,
    )
    if forced is None:
        raise AutommitError(
            "atomicity_split_required",
            f"The atomicity critic required a split and no valid multi-commit plan was produced. Last error: {_brief(last_error)}",
        )
    return None


def _dry_run_payload(
    prepared: dict[str, object],
    inventory: tuple[FileInventory, ...],
    staged_files: tuple[str, ...],
) -> dict[str, object]:
    return {
        "status": "dry_run",
        "snapshot": prepared.get("snapshot"),
        "staged_files": list(staged_files),
        "changed_hunk_count": prepared.get("changed_hunk_count"),
        "inventory": prepared.get("inventory"),
        "files": [file.path for file in inventory],
    }


def _report(options: RunOptions, result: dict[str, object]) -> None:
    commits = _dict_list(result.get("commits", []))
    if options.json_output:
        _emit(_success(result))
        return
    for commit in commits:
        sha = str(commit.get("sha", ""))[:7]
        summary = str(commit.get("summary", ""))
        _write(f"Created {sha} {summary}")
    before = str(result.get("before", ""))[:7]
    after = str(result.get("after", ""))[:7]
    _write(
        f"Created {len(commits)} commit(s) on {result.get('ref', '')} ({before} -> {after})."
    )


def run_orchestrated(options: RunOptions) -> int:
    """Run the full loop and return the process exit code."""
    previous = _install_signal_handlers()
    try:
        prepared = prepare(options.repo, options.context, scope=options.scope)
        if prepared.get("status") == "recovered":
            _note(
                options, f"Recovered an interrupted run at {prepared.get('after', '')}."
            )
            prepared = prepare(options.repo, options.context, scope=options.scope)
            if prepared.get("status") == "recovered":
                _note(options, "Nothing left to commit after recovery.")
                return 0
        snapshot = str(prepared["snapshot"])
        staged_files = _str_tuple(prepared.get("staged_files"))
        hunk_count = _int_val(prepared.get("changed_hunk_count"))
        inventory = build_inventory(options.repo, staged_files, str(prepared["diff"]))
        repository_context = str(prepared.get("repository_context", ""))
        user_context = _str_tuple(prepared.get("user_context", []))
        zero_diff = str(prepared.get("zero_diff", ""))
        ref = str(prepared["ref"])
        before = str(prepared["before"])
        _note(
            options,
            f"Prepared {len(staged_files)} file(s), {hunk_count} hunk(s) (snapshot {snapshot[:8]}).",
        )
        if not options.no_verify:
            run_pre_commit_gate(options.repo)

        if options.dry_run:
            payload = _dry_run_payload(prepared, inventory, staged_files)
            payload["zero_diff"] = zero_diff
            if options.json_output:
                _emit(_success(payload))
            else:
                for file in inventory:
                    _write(f"- {file.path} [{file.status}] {len(file.hunks)} hunk(s)")
                _write("Dry run only: no commits created.")
            return 0

        brain = _brain(options)
        moves = tuple(file.path for file in inventory if file.is_pure_rename)
        planned_diff = planner_diff(str(prepared["diff"]), frozenset(moves))
        evidence = PlannerEvidence(
            inventory=tuple(file for file in inventory if not file.is_pure_rename),
            staged_files=tuple(path for path in staged_files if path not in moves),
            repository_context=repository_context,
            user_context=user_context,
            correction=None,
            diff=planned_diff,
        )
        with tempfile.TemporaryDirectory(prefix="autommit-run-") as run_dir:
            context = _PlanContext(
                options=options,
                brain=brain,
                snapshot=snapshot,
                plan_path=Path(run_dir) / "plan.json",
                decision_path=Path(run_dir) / "decision.json",
                evidence=evidence,
                staged_count=len(evidence.staged_files),
                hunk_count=hunk_count,
                diff=planned_diff,
                move_commit=_move_commit(
                    moves,
                    repository_context,
                    _path_prefix(
                        options.repo,
                        tuple(
                            file.renamed_from or file.path
                            for file in inventory
                            if file.is_pure_rename
                        ),
                    ),
                ),
                whole_files=frozenset(
                    file.path for file in evidence.inventory if file.whole_file_only
                ),
            )
            _progress(options, "Planning...")
            planned, last_error = _plan(context, evidence)
            if planned is None:
                raise AutommitError(
                    "invalid_plan",
                    f"Planner produced no valid plan after {MAX_PLAN_ATTEMPTS} attempts. Last error: {_brief(last_error)}",
                )
            payload, review = planned
            decision_file = _review(context, payload) if review else None
            # a critic replan rewrites the plan file; count what will be applied
            settled = normalize_proposal(
                _json_loads(context.plan_path.read_text(encoding="utf-8"))
            )
            _progress(options, f"Applying {len(settled.commits)} commit(s)...")
            result = apply(
                options.repo,
                snapshot,
                context.plan_path,
                decision_file,
                smoke=options.smoke,
            )
            result["recovery_hint"] = format_recovery_hint(ref, before)
            _report(options, result)
            return 0
    except AutommitError as error:
        hint = _recovery_hint(options.repo)
        message = error.message if hint is None else f"{error.message} {hint}"
        if options.json_output:
            _emit(_failure(error, message), error=True)
        else:
            _write_error(f"Error [{error.code}]: {message}")
        return error.exit_code
    finally:
        _restore_signal_handlers(previous)
