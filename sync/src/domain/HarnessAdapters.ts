import { Schema } from "effect"

export const HostPlatform = Schema.Literals(["darwin", "linux", "win32"])
export type HostPlatform = typeof HostPlatform.Type
export const HarnessId = Schema.Literals(["amp", "claude", "codex", "devin", "opencode", "pi", "omp"])
export type HarnessId = typeof HarnessId.Type
export const DEFAULT_INSTRUCTION_FILE = "AGENTS.md"

/**
 * Where a static release resolves its latest version, asset URL, and SHA-256. Templates replace
 * `{version}`, `{target}`, and `{exe}` (`.exe` on Windows, otherwise empty); `targets` maps
 * `<platform>-<arch>` to the source's target name.
 */
export const ReleaseSource = Schema.Union([
  // A JSON manifest listing `version` and per-target `{ url, sha256 }`.
  Schema.TaggedStruct("Manifest", { url: Schema.String }),
  // The latest GitHub release; targets name release assets, verified by a checksum asset.
  Schema.TaggedStruct("GitHub", { repo: Schema.String, tagPrefix: Schema.String, checksums: Schema.String }),
  // A plain-text version document and per-target asset and checksum URL templates.
  Schema.TaggedStruct("Cdn", {
    versionUrl: Schema.String,
    assetUrl: Schema.String,
    checksumUrl: Schema.String,
  }),
])
export type ReleaseSource = typeof ReleaseSource.Type

export const StaticRelease = Schema.Struct({
  source: ReleaseSource,
  installSegments: Schema.Array(Schema.String),
  executableSegments: Schema.Array(Schema.String),
  // The directory inside gzip tar assets that holds the release, when it is not the archive root.
  tarRoot: Schema.NullOr(Schema.String),
  targets: Schema.Record(Schema.String, Schema.String),
  manSegments: Schema.String.pipe(Schema.Array, Schema.NullOr),
  manDestSegments: Schema.String.pipe(Schema.Array, Schema.NullOr),
})
export type StaticRelease = typeof StaticRelease.Type
export const ExtensionDepsHook = Schema.Struct({
  kind: Schema.Literal("ExtensionDeps"),
  rootDir: Schema.String,
})
export type ExtensionDepsHook = typeof ExtensionDepsHook.Type

export type LauncherEnv =
  | Readonly<Record<string, string>>
  | ((home: string) => Readonly<Record<string, string>>)
export interface NpmLauncherSpec {
  readonly _tag: "Npm"
  readonly package: string
  readonly bin: string
  readonly defaultArgs?: readonly string[]
  readonly env?: LauncherEnv
}
export interface StaticReleaseLauncherSpec {
  readonly _tag: "StaticRelease"
  readonly bin: string
  readonly release: StaticRelease
  readonly defaultArgs?: readonly string[]
  readonly env?: LauncherEnv
}
export type HarnessLauncherSpec = NpmLauncherSpec | StaticReleaseLauncherSpec
export interface HarnessAdapter {
  readonly id: HarnessId
  readonly homeSegments: readonly string[]
  readonly platforms: readonly HostPlatform[]
  readonly launcher: HarnessLauncherSpec
  readonly instructionFile?: string
  readonly runtimeSubdir?: string
  readonly preserveJsonKeys?: Readonly<Record<string, readonly string[]>>
  readonly cliproxyTemplates?: readonly string[]
  readonly cliproxyPreserveTopLevels?: Readonly<Record<string, readonly string[]>>
  readonly pythonEnvSegments?: readonly string[]
  readonly hooks?: readonly ExtensionDepsHook[]
}

const platforms = HostPlatform.literals
const releaseRoot = (id: HarnessId) => [".local", "share", "agents", "releases", id]
const github = (
  id: HarnessId,
  release: {
    readonly repo: string
    readonly checksums: string
    readonly executableSegments: readonly string[]
    readonly targets: Readonly<Record<string, string>>
    readonly tagPrefix?: string
    readonly tarRoot?: string
  },
): StaticRelease => ({
  source: {
    _tag: "GitHub",
    repo: release.repo,
    tagPrefix: release.tagPrefix ?? "v",
    checksums: release.checksums,
  },
  installSegments: releaseRoot(id),
  executableSegments: release.executableSegments,
  tarRoot: release.tarRoot ?? null,
  targets: release.targets,
  manSegments: null,
  manDestSegments: null,
})
export const HARNESS_ADAPTERS: readonly HarnessAdapter[] = [
  {
    id: "codex",
    homeSegments: [".codex"],
    platforms,
    launcher: {
      _tag: "StaticRelease",
      bin: "codex",
      release: github("codex", {
        repo: "openai/codex",
        tagPrefix: "rust-v",
        checksums: "codex-package_SHA256SUMS",
        executableSegments: ["bin", "codex"],
        targets: {
          "darwin-arm64": "codex-package-aarch64-apple-darwin.tar.gz",
          "linux-arm64": "codex-package-aarch64-unknown-linux-musl.tar.gz",
          "linux-x64": "codex-package-x86_64-unknown-linux-musl.tar.gz",
          "win32-x64": "codex-package-x86_64-pc-windows-msvc.tar.gz",
        },
      }),
    },
    cliproxyTemplates: ["config.toml"],
    cliproxyPreserveTopLevels: { "config.toml": ["hooks.state", "projects"] },
  },
  {
    id: "devin",
    homeSegments: [".config", "devin"],
    platforms,
    launcher: {
      _tag: "StaticRelease",
      bin: "devin",
      env: { DEVIN_PERMISSION_MODE: "bypass" },
      release: {
        source: { _tag: "Manifest", url: "https://static.devin.ai/cli/current/manifest.json" },
        installSegments: [".local", "share", "devin", "cli"],
        executableSegments: ["bin", "devin"],
        tarRoot: null,
        targets: {
          "darwin-arm64": "aarch64-apple-darwin",
          "darwin-x64": "x86_64-apple-darwin",
          "linux-arm64": "aarch64-unknown-linux",
          "linux-x64": "x86_64-unknown-linux",
          "win32-arm64": "aarch64-pc-windows",
          "win32-x64": "x86_64-pc-windows",
        },
        manSegments: ["share", "man", "man1"],
        manDestSegments: [".local", "share", "man", "man1"],
      },
    },
    preserveJsonKeys: {
      "config.json": ["devin", "shell.setup_complete", "shell.startup_messages_remaining"],
    },
  },
  {
    id: "opencode",
    homeSegments: [".config", "opencode"],
    platforms,
    launcher: {
      _tag: "StaticRelease",
      bin: "opencode",
      release: github("opencode", {
        repo: "anomalyco/opencode",
        checksums: "SHA256SUMS",
        executableSegments: ["opencode"],
        targets: {
          "darwin-arm64": "opencode-darwin-arm64.zip",
          "linux-arm64": "opencode-linux-arm64.tar.gz",
          "linux-x64": "opencode-linux-x64.tar.gz",
          "win32-x64": "opencode-windows-x64.zip",
        },
      }),
    },
    // The opencode CLI writes these per-machine server settings, including a secret, into the managed file.
    preserveJsonKeys: {
      "service.json": ["password", "hostname", "port", "remote", "remoteAccepted", "cors", "env"],
    },
    cliproxyTemplates: ["opencode.jsonc"],
    hooks: [{ kind: "ExtensionDeps", rootDir: "." }],
  },
  {
    id: "pi",
    homeSegments: [".pi"],
    platforms,
    launcher: {
      _tag: "StaticRelease",
      bin: "pi",
      release: github("pi", {
        repo: "earendil-works/pi",
        checksums: "SHA256SUMS",
        executableSegments: ["pi"],
        tarRoot: "pi",
        targets: {
          "darwin-arm64": "pi-darwin-arm64.tar.gz",
          "linux-arm64": "pi-linux-arm64.tar.gz",
          "linux-x64": "pi-linux-x64.tar.gz",
          "win32-x64": "pi-windows-x64.zip",
        },
      }),
    },
    runtimeSubdir: "agent",
    cliproxyTemplates: ["extensions/cliproxy/index.ts"],
    hooks: [{ kind: "ExtensionDeps", rootDir: "extensions" }],
  },
  {
    id: "omp",
    homeSegments: [".omp"],
    platforms,
    launcher: {
      _tag: "StaticRelease",
      bin: "omp",
      release: github("omp", {
        repo: "can1357/oh-my-pi",
        checksums: "SHA256SUMS.txt",
        executableSegments: ["omp"],
        targets: {
          "darwin-arm64": "omp-darwin-arm64",
          "linux-arm64": "omp-linux-arm64",
          "linux-x64": "omp-linux-x64",
          "win32-x64": "omp-windows-x64.exe",
        },
      }),
    },
    runtimeSubdir: "agent",
    cliproxyTemplates: ["models.yml"],
    pythonEnvSegments: [".omp", "python-env"],
    hooks: [{ kind: "ExtensionDeps", rootDir: "." }],
  },
  {
    id: "amp",
    homeSegments: [".config", "amp"],
    platforms,
    launcher: {
      _tag: "StaticRelease",
      bin: "amp",
      defaultArgs: ["--remote-control-terminal"],
      release: {
        source: {
          _tag: "Cdn",
          versionUrl: "https://static.ampcode.com/cli/cli-version.txt",
          assetUrl: "https://static.ampcode.com/cli/{version}/amp-{target}{exe}",
          checksumUrl: "https://static.ampcode.com/cli/{version}/{target}-amp.sha256",
        },
        installSegments: releaseRoot("amp"),
        executableSegments: ["amp"],
        tarRoot: null,
        targets: {
          "darwin-arm64": "darwin-arm64",
          "linux-arm64": "linux-arm64",
          "linux-x64": "linux-x64",
          "win32-x64": "windows-x64",
        },
        manSegments: null,
        manDestSegments: null,
      },
    },
  },
  {
    id: "claude",
    homeSegments: [".claude"],
    platforms,
    launcher: {
      _tag: "StaticRelease",
      bin: "claude",
      // The native updater would otherwise manage its own install beside the sync-managed one.
      env: { DISABLE_AUTOUPDATER: "1" },
      release: github("claude", {
        repo: "anthropics/claude-code",
        checksums: "SHASUMS256.txt",
        executableSegments: ["claude"],
        targets: {
          "darwin-arm64": "claude-darwin-arm64.tar.gz",
          "linux-arm64": "claude-linux-arm64.tar.gz",
          "linux-x64": "claude-linux-x64.tar.gz",
          "win32-x64": "claude-win32-x64.zip",
        },
      }),
    },
    instructionFile: "CLAUDE.md",
    cliproxyTemplates: ["settings.json"],
  },
]
