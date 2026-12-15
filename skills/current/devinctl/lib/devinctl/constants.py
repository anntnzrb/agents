# Copyright (c) 2026
"""Constants for devinctl worker orchestration."""

import re

SCHEMA_VERSION = 1
EFFORTS = ("low", "medium", "high", "xhigh", "max")
EFFORT_MODELS = {effort: f"swe-2-1-{effort}" for effort in EFFORTS}
ACCESS_MODES = ("write", "read")
TALK_POLICIES = ("none", "parent", "mesh")
NAME_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")
ALLOWED_MODEL_PATTERN = re.compile(r"^swe-2-1(-(low|medium|high|xhigh|max))?$")
SUBAGENT_MODEL_PATTERN = re.compile(r"^swe-2-1(-[a-z]+)?$")
RATE_LIMIT_PATTERN = re.compile(r"rate limit", re.IGNORECASE)
RATE_RESET_PATTERN = re.compile(r"reset in (\d+) minute", re.IGNORECASE)
TRANSIENT_PATTERN = re.compile(
    r"unavailable|connection|timed out|timeout|reset by peer|broken pipe|502|503|504",
    re.IGNORECASE,
)
HEADLESS_PREFIX = (
    "Headless worker: no human will answer questions. Make reasonable assumptions, "
    "finish the task, and end with a short report of what you changed and how you "
    "verified it."
)
NO_SUBAGENT_LINE = "Do not call run_subagent; do the work yourself."
TERMINAL_STATES = {"idle", "failed", "closed", "suspended"}
LIVE_STATES = {"pending", "running", "parked"}
HANDSHAKE_TIMEOUT = 90.0
CANCEL_TIMEOUT = 10.0
CLOSE_TIMEOUT = 5.0
IDLE_LINGER = 1800.0
WAIT_INITIAL_POLL = 0.05
WAIT_POLL = 0.5
INBOX_POLL = 0.2
SLOT_POLL = 1.0
STATUS_STREAM_INTERVAL = 2.0
RM_CLOSE_TIMEOUT = 15.0
RESPAWN_SYNC_TIMEOUT = 2.0
RESPAWN_POLL = 0.05
DEFAULT_WAIT_TIMEOUT = 600.0
DEFAULT_RUN_TIMEOUT = 3600.0
DEFAULT_IDLE_TIMEOUT = 600.0
DEFAULT_MAX_ACTIVE = 32
DEFAULT_OWNER_POLL = 2.0
DEFAULT_RATE_RESET_MINUTES = 3
RATE_LIMIT_EXTRA_SECONDS = 15.0
MAX_PARKS = 5
STILL_ACTIVE = 259
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
LINUX_STAT_START_INDEX = 19
MAX_WORKER_SPAWN_DEPTH = 2
DICT_TYPE_ARGUMENT_COUNT = 2
REAPER_SIGKILL_DELAY_SECONDS = 3.0
RUNNER_START_GRACE_SECONDS = 2.0
THROTTLE_LOCK_STALE = 10.0
DEFAULT_DECREASE_WINDOW = 60.0
DEFAULT_INCREASE_WINDOW = 120.0
WATCH_QUIET_FIRST = 120.0
WATCH_QUIET_REPEAT = 300.0
OWNER_FALLBACK_NAMES = {
    "sh",
    "bash",
    "zsh",
    "fish",
    "dash",
    "ksh",
    "tcsh",
    "nu",
    "pwsh",
    "powershell",
    "cmd",
    "env",
    "timeout",
    "nohup",
    "setsid",
    "uv",
    "uvx",
    "sudo",
    "script",
}
