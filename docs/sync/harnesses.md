# Harness adapter reference

`HARNESS_ADAPTERS` in `sync/src/domain/HarnessAdapters.ts` defines the adapters that sync understands. A matching directory under `harnesses/` enables an adapter when the current platform appears in its `platforms` field.

Harness-specific values, such as package names, default launch arguments, environment variables, manager setting keys, install paths, and preserved JSON paths, live in the adapter definitions and in `harnesses/<id>/`. This page describes mechanisms only; read the harness source for the values it owns.

Sync supports macOS, Linux, and Windows. Windows static releases use `.exe` binaries and extract archives with the system `tar.exe`. Only Unix installs man page links.

## Adapter fields

| Field | Meaning |
| --- | --- |
| `id` | Adapter ID, source directory name, package-cache name, and launch argument |
| `homeSegments` | Path components from the user home to the generated harness home |
| `platforms` | Host platforms on which sync enables the adapter |
| `launcher` | npm or static release launcher specification |
| `launcher.defaultArgs` | Arguments passed before caller arguments |
| `launcher.env` | Environment overrides applied to every launch, taking precedence over the parent environment and `.env` |
| `instructionFile` | Harness instruction filename when it differs from `AGENTS.md` |
| `runtimeSubdir` | Subdirectory appended to the source and generated roots |
| `preserveJsonKeys` | Source JSON files sync copies over the generated file, re-injecting only the listed dot-paths from the previous file |
| `cliproxyTemplates` | Source-relative paths whose endpoint placeholders sync replaces |
| `cliproxyPreserveTopLevels` | Per-template TOML table names re-injected from the previous generated file during endpoint publication |
| `pythonEnvSegments` | Home-relative segments of a Python environment bootstrapped before reconciliation |
| `hooks` | Extension-dependency jobs |

Without `runtimeSubdir`, the source root is `harnesses/<id>/` and the generated root comes from `homeSegments`. With `runtimeSubdir`, sync appends that value to both roots.

## Published configuration

Sync publishes the repository's `HARNESS.md` as the harness instruction file (`AGENTS.md` unless the adapter sets `instructionFile`) and `skills/current/` as `skills/` to every enabled harness. Sync never publishes `tools/` into a harness home; it copies or renders selected tool files into each tool's own home, as the [Sync reference](sync.md#tool-launchers) describes.

## Launchers

Sync supports two launcher kinds, discriminated by the adapter's `launcher` value.

- `Npm` installs a versioned npm package. `package` and `bin` describe it. Sync resolves `latest` and checks installs with `--version`.
- `StaticRelease` installs an upstream release binary or archive described by `release`. `source` says where the latest version comes from, `targets` maps `<platform>-<arch>` keys to the source's target names, `installSegments` is the home-relative install root, `executableSegments` is the path to the binary inside the version directory, and `tarRoot` names the directory inside gzip tar assets that holds the release when it is not the archive root.

Release sources:

- `Manifest` reads a JSON manifest of the shape `{"version": "1.2.3", "platforms": {"<target>": {"url": "...", "sha256": "..."}}}`. Its assets are always archives: ZIP on Windows, gzip tar elsewhere. Sync writes the distribution marker that the upstream updater reads.
- `GitHub` reads the tag of the repository's latest release from the `releases/latest` redirect, without the GitHub API or its rate limit, and strips `tagPrefix` to get the version. Targets name release assets, and the `checksums` asset lists their SHA-256 digests as `<sha256>  <asset>` lines. `AGENTS_SYNC_GITHUB_URL` replaces the `https://github.com` base, for a mirror.
- `Cdn` reads the version from the plain-text `versionUrl` and fills `assetUrl` and `checksumUrl` templates, replacing `{version}`, `{target}`, and `{exe}` (`.exe` on Windows, otherwise empty). The checksum document holds the asset's digest.

`GitHub` and `Cdn` assets ending in `.zip`, `.tar.gz`, or `.tgz` are extracted; any other asset is the executable itself. Windows extracts archives with the system `System32\tar.exe`, regardless of `PATH`; elsewhere, ZIP extraction requires `unzip` on `PATH`. Sync verifies the asset SHA-256, installs it into `<install root>/_versions/<version>/`, checks the executable with `--version`, and rotates the `current` and `previous` symlinks. An already installed version is reused without re-downloading, and a failed lookup, installation, or smoke check falls back to the current cached install.

When `manSegments` and `manDestSegments` are set, sync also publishes versioned man page symlinks into the destination directory and removes owned stale links whose target points into the install root. It never removes unrelated entries in the shared man directory.

Adapters can declare these hooks:

- `ExtensionDepsHook` installs dependencies for generated extensions and plugins when the hook inputs change. Runtime imports belong in the generated root's committed `package.json`; the hook preserves its generated `node_modules` and lockfile while the source fingerprint is unchanged.

## Gateway integration

A harness uses the model gateway when its committed source defines a `cliproxy` provider or points its API base URL at an endpoint placeholder. Sync does not inject a provider or manage client credentials, and it probes the gateway without authorization.

Sync replaces `${CLIPROXY_CLIENT_BASE_URL}` with `gateway.base_url` from `agents.toml`, and `${CLIPROXY_CLIENT_ORIGIN}` with the same URL without its `/v1` path. A provider that requires a non-empty client key uses a static placeholder, which the gateway ignores. The replacement targets are the adapter's `cliproxyTemplates`; a declaration without a placeholder is inert. During publication, `cliproxyPreserveTopLevels` re-injects named TOML tables from the previous generated file. This is distinct from `preserveJsonKeys`, which preserves JSON dot-paths.

Harnesses use their native model discovery or configured model definitions against the gateway endpoint.
## Launch wrappers

Sync writes wrappers under `~/.local/bin/` and expects that directory on `PATH`.

Each wrapper calls the installed sync runtime with `launch` and forwards the arguments. On Windows, `.cmd` wrappers invoke `sync-current\sync.exe`. On Unix, shell wrappers invoke `sync-current/sync`. The harness exit status is the wrapper's exit status.

When the installed sync runtime is missing, the wrapper prints a hint to run sync from the agents repository and exits with status `127`.

The wrapper command is `launcher.bin`. The wrapper passes the adapter `id` to the installed runtime, so the command and source directory name can differ.

Wrapper state lives at `~/.local/share/agents/sync-managed/wrappers.json`. Sync removes stale wrappers only when they contain its ownership marker and remain in an allowed wrapper directory. Sync preserves unmanaged conflicts and reports them.

## Preserved JSON keys

`preserveJsonKeys` maps each source JSON filename to the dot-paths allowed to survive from the previous generated file. Sync copies the source file verbatim over the destination, then re-injects each declared path's previous value only where the source leaves it undefined: the source wins collisions, paths absent from the destination are skipped, and undeclared destination keys are removed. An empty path list is a pure copy, and a missing source file is a sync error.

## Package cache

Each npm launcher has a versioned cache under `<cache-home>/npm-tools/`. `<cache-home>` is `XDG_CACHE_HOME` or `~/.cache`.

The cache keeps the current and previous known-good package versions, and any older version a running process still executes (see [Launch behavior](sync.md#launch-behavior)). Newly installed packages pass the `--version` smoke check before promotion. Cached packages are checked for package identity and an executable before promotion. Changing an adapter's npm package selects a separate package-key cache; it does not reuse the previous package's `current` install. The wrapper name and generated home can remain unchanged during that migration.

Static release harnesses install one directory per resolved manifest version under the adapter's `installSegments` root instead of the npm cache. Those installs also keep the current and previous versions.

## Shared harness environment

`sync` resolves shared environment variables from `.env` in the repository root (`~/src/agents/.env`).

- If `.env` is absent, `sync` continues with an empty default environment map.
- Variables are decoded at the `SyncEnv` boundary with variable expansion disabled, preserving quoted and unquoted strings as well as literal variable syntax while omitting empty values.
- Decoded variables are forwarded to child processes of every enabled harness.
- Precedence:
  1. Explicit adapter overrides (`launcher.env`).
  2. Parent-process environment variables inherited from the invoking environment.
  3. Default values defined in `.env`.
- Generated launch wrappers under `~/.local/bin/` do not embed `.env` values; they dynamically invoke the sync runtime on each launch.
