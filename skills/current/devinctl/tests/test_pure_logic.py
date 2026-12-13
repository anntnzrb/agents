# Copyright (c) 2026
"""Verify pure logic exposed by the devinctl library modules."""

from typing import TYPE_CHECKING

from devinctl.constants import EFFORT_MODELS, EFFORTS
from devinctl.messaging import talk_target_allowed
from devinctl.procs import owner_excluded
from devinctl.records import (
    TokenCounts,
    WorkerStatus,
    decode_worker_status,
    encode_struct,
)
from devinctl.throttle import decreased_limit, increased_limit

if TYPE_CHECKING:
    import pytest


def test_effort_models_cover_the_closed_effort_domain() -> None:
    """Verify every effort maps to its corresponding SWE model."""
    assert tuple(EFFORT_MODELS) == EFFORTS
    assert EFFORT_MODELS == {
        "low": "swe-2-1-low",
        "medium": "swe-2-1-medium",
        "high": "swe-2-1-high",
        "xhigh": "swe-2-1-xhigh",
        "max": "swe-2-1-max",
    }


def test_status_record_decoding_round_trip() -> None:
    """Verify status record decoding preserves typed fields."""
    status = WorkerStatus(
        worker_id="worker",
        state="running",
        session_id="session-1",
        runner_pid=1234,
        runner_start="start-token",
        turns=2,
        tokens=TokenCounts(input_tokens=11, output_tokens=8),
        stop_reason=None,
        error=None,
        updated_at=12.5,
        effort="high",
        access="read",
        talk="mesh",
        group="team",
        allow_spawn=True,
        depth=1,
    )
    decoded = decode_worker_status(encode_struct(status), "worker")
    assert decoded == status


def test_status_record_decode_failure_uses_default_state() -> None:
    """Verify malformed status input decodes to the documented default."""
    decoded = decode_worker_status("not json", "missing-worker")
    assert decoded.worker_id == "missing-worker"
    assert decoded.state == "pending"


def test_talk_policy_none_parent_and_mesh(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify direct talk policy decisions without spawning workers."""
    silent = WorkerStatus(worker_id="silent", talk="none")
    assert not talk_target_allowed(silent, "parent")

    parent_only = WorkerStatus(worker_id="parent-only", talk="parent")
    assert talk_target_allowed(parent_only, "parent")
    assert not talk_target_allowed(parent_only, "peer")

    caller = WorkerStatus(worker_id="caller", talk="mesh", group="team")

    def load_peer(worker_id: str) -> WorkerStatus:
        """Return a same-group peer status for the messaging lookup."""
        return WorkerStatus(worker_id=worker_id, group="team")

    monkeypatch.setattr("devinctl.messaging.load_status_only", load_peer)
    assert talk_target_allowed(caller, "peer")
    assert talk_target_allowed(caller, "parent")

    def load_outsider(worker_id: str) -> WorkerStatus:
        """Return an outside-group peer status for the messaging lookup."""
        return WorkerStatus(worker_id=worker_id, group="other")

    monkeypatch.setattr("devinctl.messaging.load_status_only", load_outsider)
    assert not talk_target_allowed(caller, "peer")


def test_throttle_decrease_halves_the_active_limit() -> None:
    """Verify multiplicative decrease halves concurrency with a floor."""
    limit = 8
    active = 4
    minimum = 1
    assert decreased_limit(limit, active) == active // 2
    assert decreased_limit(limit, 0) == minimum


def test_throttle_increase_adds_one_until_the_ceiling() -> None:
    """Verify additive increase is bounded by the ceiling."""
    initial_limit = 1
    ceiling = 3
    assert increased_limit(initial_limit, ceiling) == initial_limit + 1
    assert increased_limit(ceiling, ceiling) == ceiling


def test_owner_walk_skips_launchers_including_nix_wrappers() -> None:
    """Skip shells, uv, and Nix-wrapped launchers when looking for the owner."""
    for name in (
        "bash",
        "uv",
        ".uv-wrapped",
        "/nix/store/x/bin/.uv-wrapped",
        "python3.14",
    ):
        assert owner_excluded(name), name
    for name in ("claude", "codex", "omp", "fakeharness"):
        assert not owner_excluded(name), name
