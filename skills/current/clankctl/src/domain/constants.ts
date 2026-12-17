export const SCHEMA_VERSION = 1
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const
export type Effort = (typeof EFFORTS)[number]
export const EFFORT_MODELS: Readonly<Record<Effort, string>> = {
  low: "swe-2-1-low",
  medium: "swe-2-1-medium",
  high: "swe-2-1-high",
  xhigh: "swe-2-1-xhigh",
  max: "swe-2-1-max",
}
export const DEFAULT_EFFORT: Effort = "xhigh"
export const BACKENDS = ["devin"] as const
export const ACCESS_MODES = ["write", "read"] as const
export const TALK_POLICIES = ["none", "parent", "mesh"] as const
export const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/
export const TERMINAL_STATES: ReadonlySet<string> = new Set(["idle", "failed", "closed", "suspended"])
export const LIVE_STATES: ReadonlySet<string> = new Set(["pending", "running", "parked"])

export const HANDSHAKE_TIMEOUT = 90.0
export const CANCEL_TIMEOUT = 10.0
export const CLOSE_TIMEOUT = 5.0
export const IDLE_LINGER = 1800.0
export const WAIT_INITIAL_POLL = 0.05
export const WAIT_POLL = 0.5
export const INBOX_POLL = 0.2
export const SLOT_POLL = 1.0
export const STATUS_STREAM_INTERVAL = 2.0
export const RM_CLOSE_TIMEOUT = 15.0
export const RESPAWN_SYNC_TIMEOUT = 2.0
export const RESPAWN_POLL = 0.05
export const DEFAULT_WAIT_TIMEOUT = 600.0
export const DEFAULT_RUN_TIMEOUT = 3600.0
export const DEFAULT_IDLE_TIMEOUT = 600.0
export const DEFAULT_MAX_ACTIVE = 32
export const DEFAULT_OWNER_POLL = 2.0
export const MAX_WORKER_SPAWN_DEPTH = 2
export const REAPER_SIGKILL_DELAY_SECONDS = 3.0
export const RUNNER_START_GRACE_SECONDS = 2.0
export const THROTTLE_LOCK_STALE = 10.0
export const DEFAULT_DECREASE_WINDOW = 60.0
export const DEFAULT_INCREASE_WINDOW = 120.0
export const WATCH_QUIET_FIRST = 120.0
export const WATCH_QUIET_REPEAT = 300.0
export const LINUX_STAT_START_INDEX = 19

export const OWNER_FALLBACK_NAMES: ReadonlySet<string> = new Set([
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
  "bun",
  "bunx",
  "node",
])
