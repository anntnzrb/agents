import { Schema } from "effect";

/** Stable domain contracts for the sysdiag collector.
 *
 * These are deliberately plain data types. They can be returned from an
 * Effect program, serialized as JSON, or consumed by a different renderer
 * without importing a runtime service.
 */

const PlatformKindSchema = Schema.Literals(["darwin", "linux", "windows", "other"] as const);
const RuntimeKindSchema = Schema.Literals(["bun", "node", "unknown"] as const);
const ProbeStatusSchema = Schema.Literals(["ok", "skipped", "limited", "error"] as const);
const ProbeCostSchema = Schema.Literals(["low", "medium", "high"] as const);
const FreshnessStatusSchema = Schema.Literals(["fresh", "stale", "unknown"] as const);
const ConfidenceSchema = Schema.Literals(["high", "medium", "low", "unknown"] as const);

export const PlatformInfoSchema = Schema.Struct({
  kind: PlatformKindSchema,
  osPlatform: Schema.String,
  architecture: Schema.String,
  release: Schema.String,
  version: Schema.NullOr(Schema.String),
  runtime: RuntimeKindSchema,
  runtimeVersion: Schema.NullOr(Schema.String),
});

export const FreshnessSchema = Schema.Struct({
  status: FreshnessStatusSchema,
  freshUntil: Schema.NullOr(Schema.String),
});

export const ObservationSchema = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  value: Schema.Unknown,
  unit: Schema.NullOr(Schema.String),
  source: Schema.String,
  observedAt: Schema.String,
  freshness: FreshnessSchema,
  scope: Schema.String,
  confidence: ConfidenceSchema,
  redactions: Schema.Array(Schema.String),
  probeId: Schema.String,
});

export const ProbeResultSchema = Schema.Struct({
  probeId: Schema.String,
  status: ProbeStatusSchema,
  reason: Schema.NullOr(Schema.String),
  durationMs: Schema.Finite,
  cost: ProbeCostSchema,
  active: Schema.Literal(false),
  source: Schema.String,
  data: Schema.optional(Schema.Unknown),
});

export const HypothesisSchema = Schema.Struct({
  id: Schema.String,
  statement: Schema.String,
  confidence: ConfidenceSchema,
  supportingObservationIds: Schema.Array(Schema.String),
  contradictingObservationIds: Schema.Array(Schema.String),
});

export const ActionSchema = Schema.Struct({
  id: Schema.String,
  description: Schema.String,
  rank: Schema.Finite,
  impact: ProbeCostSchema,
  requiresConsent: Schema.Boolean,
});

export const SourceSchema = Schema.Struct({
  id: Schema.String,
  description: Schema.String,
  kind: Schema.Literals(["runtime", "command", "file", "api"] as const),
});

export const AuditReportSchema = Schema.Struct({
  schemaVersion: Schema.Literal("1"),
  reportId: Schema.String,
  startedAt: Schema.String,
  completedAt: Schema.String,
  hostScope: Schema.Literal("local"),
  platform: PlatformInfoSchema,
  mode: Schema.Literals(["snapshot", "doctor", "capabilities"] as const),
  summary: Schema.String,
  observations: Schema.Array(ObservationSchema),
  probes: Schema.Array(ProbeResultSchema),
  hypotheses: Schema.Array(HypothesisSchema),
  actions: Schema.Array(ActionSchema),
  limitations: Schema.Array(Schema.String),
  sources: Schema.Array(SourceSchema),
});

export type PlatformKind = Schema.Schema.Type<typeof PlatformKindSchema>;

export type RuntimeKind = Schema.Schema.Type<typeof RuntimeKindSchema>;

export type PlatformInfo = Schema.Schema.Type<typeof PlatformInfoSchema>;

export type ProbeStatus = Schema.Schema.Type<typeof ProbeStatusSchema>;

export type ProbeCost = Schema.Schema.Type<typeof ProbeCostSchema>;

/** The single probe contract used by collectors, the baseline, and reports. */
export interface ProbeResult<T = unknown> extends Omit<
  Schema.Schema.Type<typeof ProbeResultSchema>,
  "data"
> {
  readonly data?: T;
}

export type FreshnessStatus = Schema.Schema.Type<typeof FreshnessStatusSchema>;

export type Freshness = Schema.Schema.Type<typeof FreshnessSchema>;

export type Confidence = Schema.Schema.Type<typeof ConfidenceSchema>;

export type Observation = Schema.Schema.Type<typeof ObservationSchema>;

export type Hypothesis = Schema.Schema.Type<typeof HypothesisSchema>;

export type Action = Schema.Schema.Type<typeof ActionSchema>;

export type Source = Schema.Schema.Type<typeof SourceSchema>;

export type AuditReport = Schema.Schema.Type<typeof AuditReportSchema>;

export const decodeAuditReport = Schema.decodeUnknownEffect(AuditReportSchema);
export const encodeAuditReport = Schema.encodeEffect(AuditReportSchema);

export type CommandStatus = "ok" | "nonzero" | "not-found" | "timeout" | "output-limit" | "error";

export interface CommandResult {
  readonly argv: readonly string[];
  readonly status: CommandStatus;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
  readonly durationMs: number;
  readonly reason: string | null;
}

export interface CommandOptions {
  /** argv is passed directly to Bun.spawn; no shell is involved. */
  readonly argv: readonly string[];
  readonly timeoutMs?: number;
  /** Maximum bytes retained per output stream. */
  readonly maxOutputBytes?: number;
  /** Only allowlisted variables are passed to the child process. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cwd?: string;
  /** Written to the child's stdin, then closed; stdin is ignored when absent. */
  readonly input?: string;
}

export interface BaselineSnapshot {
  readonly platform: PlatformInfo;
  readonly observations: readonly Observation[];
  readonly probe: ProbeResult;
  readonly limitations: readonly string[];
}

/** Inside WSL, generic probes that describe the Windows host carry this
 * prefix (`windows-host.memory`) so they never mix with the Linux VM's. */
export const WINDOWS_HOST_PREFIX = "windows-host.";

export const DEFAULT_COMMAND_TIMEOUT_MS = 2_000;
export const DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024;

export const CONTROLLED_ENV_KEYS = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LC_ALL",
  "LANG",
  "LANGUAGE",
  "TZ",
  // Windows children (PowerShell, Dism, whoami) fail without their system
  // environment; these carry locations, not secrets.
  // Executable resolution inside child shells.
  "PATHEXT",
  "ComSpec",
  "SystemRoot",
  "SystemDrive",
  "windir",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "ProgramData",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "ProgramW6432",
  "CommonProgramFiles",
  "PUBLIC",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
] as const;

export type ControlledEnvKey = (typeof CONTROLLED_ENV_KEYS)[number];

export function freshAt(): Freshness {
  return { status: "fresh", freshUntil: null };
}

export function unknownFreshness(): Freshness {
  return { status: "unknown", freshUntil: null };
}

export function createObservation(
  input: Omit<Observation, "freshness"> & { readonly freshness?: Freshness },
): Observation {
  return {
    ...input,
    freshness: input.freshness ?? freshAt(),
  };
}
