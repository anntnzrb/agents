# Nix CLI and Store Reference

Read this when driving Nix from scripts or diagnosing store, cache, GC, or trust problems. Covers the new `nix` CLI as of Nix 2.34 through 2.36.

## Contents

- Old vs new CLI mapping
- Installables
- Command quick reference
- CLI changes 2.30 to 2.36
- Store model
- Garbage collection and roots
- Profiles
- nix.conf essentials and trust boundaries
- Binary caches and signing
- Remote builders and sandbox
- Lix and Determinate Nix
- Self-hosted binary caches

## Old vs new CLI mapping

| Legacy | New |
|---|---|
| `nix-build` | `nix build` |
| `nix-shell` | `nix develop` (flake shells) or `nix shell` (package env) |
| `nix-shell -p hello` | `nix shell nixpkgs#hello` |
| `nix-env -iA` | `nix profile add` |
| `nix-env -e` | `nix profile remove` |
| `nix-env -q` | `nix profile list` |
| `nix-env -u` | `nix profile upgrade` |
| `nix-env --rollback` | `nix profile rollback` |
| `nix-instantiate` | `nix-instantiate` still exists; `nix eval` for values |
| `nix-instantiate --eval` | `nix eval` |
| `nix repl '<nixpkgs>'` | `nix repl --file '<nixpkgs>'` or `nix repl nixpkgs` (flakes) |
| `nix-store -q` | `nix path-info` |
| `nix-store -q --references` | `nix-store -q` still canonical; `nix path-info` for metadata |
| `nix-store -q --tree` / `--graph` | `nix-store` only (no new-CLI equivalent; use `nix why-depends` for reasoning) |
| `nix why-depends` | same |
| `nix-store --gc` | `nix store gc` |
| `nix-collect-garbage -d` | `nix-collect-garbage -d` (no exact flake-era replacement; `nix store gc` does not delete profile generations) |
| `nix-store --optimise` | `nix store optimise` (2.36 added the American alias `nix store optimize`, and both `nix-store` spellings, [2.36 notes](https://nix.dev/manual/nix/2.36/release-notes/rl-2.36.html)) |
| `nix copy` | same |
| `nix-hash` | `nix hash` (`nix hash path`, `nix hash file`, `nix hash convert`) |
| `nix-prefetch-url` | `nix store prefetch-file` |
| `nix search` | same (flake-only) |
| `nix log` | same |
| `nix-store -r` | `nix build` |
| `nix-store -l` | `nix log` |
| `nix-channel` | still exists; prefer flakes |

## Installables

Most new commands take *installables* ([installables docs](https://nix.dev/manual/nix/latest/command-ref/new-cli/nix.html#installables)):

- Flake output attribute: `nixpkgs#hello`, `.#foo`, `github:owner/repo#pkg`. A bare path inside a Git repository resolves to `git+file://` and includes only files that Git tracks. Untracked files are invisible. Unstaged edits to tracked files are visible.
- Store path: `/nix/store/<hash>-<name>` or a symlink to one (e.g. `./result`).
- Nix file + attribute: `--file <file> <attr>` or `-f`.
- Nix expression: `--expr '<expr>'`, optionally with an attribute path.

Output selection for derivations: `nixpkgs#pkg^out` selects one output; `^*` selects all outputs; `^dev,doc` selects a comma-separated list. Without `^`, Nix uses the outputs in `meta.outputsToInstall`, or the default output when that attribute is absent. Example: `nix build "nixpkgs#openssl^*" --print-out-paths` prints every output path.

## Command quick reference

Flags verified against `--help` on Nix 2.34.9 and Nix 2.36, plus `src/nix/*.md` and `src/nix/*.cc` in the Nix source.

- `nix build <installable>`: `--no-link` skips the `result` symlink; `--print-out-paths` prints output paths to stdout (use this in scripts); `-L`/`--print-build-logs` streams build logs; `--rebuild` rebuilds even if cached; `--dry-run` prints what would be built; `--json` machine-readable summary; `--out-link <path>` custom symlink. Capture paths with `--print-out-paths` and parse.
- `nix run <installable> -- <args>`: passes args after `--`. Since [2.36](https://nix.dev/manual/nix/2.36/release-notes/rl-2.36.html) an installable that evaluates to a function is called automatically, like `nix build` already did.
- `nix shell <installables>`: drops into a shell with packages in `PATH`; `nix shell nixpkgs#hello -c hello` runs a command non-interactively (CI pattern); `-c` is short for `--command`.
- `nix develop [installable]`: enters the build environment of a derivation; `-c <cmd>` runs inside. The host environment stays visible inside the shell by default; `--ignore-env` clears it. `--impure` affects evaluation only. Other flags: `--check`, `--build`, `--unpack`, `--configure`, `--installcheck` run the respective build phases.
- `nix eval`: `--json` (must fully evaluate), `--raw` for strings, `--apply '<expr>'` to transform, `--impure` to allow `builtins.currentSystem` etc., `--read-only` skips instantiating derivations for speed. `nix eval --impure --expr 'builtins.currentSystem'` is the portable system-detection one-liner.
- `nix repl`: `:l <path>` load file, `:lf <flakeref>` load flake, `:b <expr>` build, `:p` print, `:t` show type, `:q` quit. Since 2.34 supports `inherit` and multiple bindings per line ([2.34 notes](https://nix.dev/manual/nix/2.34/release-notes/rl-2.34.html)).
- `nix path-info`: since 2.33 `--json` accepts a `--json-format <version>` flag; omitting it still works but prints a deprecation warning and defaults to version 1, and will become an error in a future release ([2.33 notes](https://nix.dev/manual/nix/2.33/release-notes/rl-2.33.html)). Automation MUST pass `--json-format` explicitly or the warning contaminates stderr. 2.34 accepts versions 1 and 2; 2.35 and later also accept 3 (structured signatures, [2.35 notes](https://nix.dev/manual/nix/2.35/release-notes/rl-2.35.html)). Observed shapes: version 1 is a flat object keyed by full store paths with string hashes like `"narHash": "sha256-..."`; version 2 and 3 wrap the map (keyed by store path basenames) under `{"version": N, "storeDir": ..., "info": {...}}` with SRI hashes. Other flags: `-S`/`--closure-size`, `-s`/`--size`, `-r`/`--recursive`, `-h`/`--human-readable`, `--sigs`, `--derivation`.
- `nix why-depends <pkg> <dep>`: `-a`/`--all` shows every dependency path, `--precise` shows the files in the parent that cause the dependency. Works on store paths or installables.
- `nix store gc`: garbage collection for the store; `--dry-run` and `--max <n>`; counts of freed paths since 2.34. `nix store delete` deletes specific paths: flags are `--ignore-liveness` (skip root checks), `--stdin`, and since 2.35 `--skip-alive` (plus `--skip-live` alias for Lix compatibility) and `--also-referrers` for collecting garbage within a closure. On 2.34 only `--ignore-liveness` and `--stdin` exist.
- `nix store optimise`: hard-link dedupe. `nix store info` tests whether a store can be accessed (`nix store ping` is its deprecated alias), `nix store cat`, `nix store ls`, `nix store add`, `nix store prefetch-file`, `nix store copy-log` copy build logs between stores, `nix store repair` fixes corrupt paths by re-substituting or rebuilding.
- `nix derivation show`: plain JSON output, no `--json` or `--json-format` flag. Since 2.33 the format is version 4, nested under `{"version": 4, "derivations": {...}}` with inputs restructured as `inputs.srcs`/`inputs.drvs`, keys and paths in store-path basename form (basenames since 2.32). Version 3 and earlier input is not accepted by `nix derivation add` either.
- `nix profile add/remove/list/rollback/history/wipe-history/upgrade`. `install` renamed to `add` in 2.30 (`install` remains an alias, [2.30 notes](https://nix.dev/manual/nix/2.30/release-notes/rl-2.30.html)).
- `nix search <flakeref> <regex>`: `--json` for machine use.
- `nix log <installable>`: prints the build log; accepts `-f <file> <attr>` or store paths. For remote builders use `nix store copy-log`.
- `nix copy --to <store-uri>` / `--from`: copies closures. `--no-check-sigs` for untrusted destinations; `--substitute-on-destination` substitutes on the target instead of uploading.
- `nix hash convert --hash-algo sha256 --to sri <hash>` converts between nix32/hex/base64/SRI formats (`--to sri` is valid and observed working). `nix hash path <path>` prints a NAR hash.
- `nix config check`: checks your system for potential problems and prints PASS or FAIL per check. `nix store verify` verifies store integrity (`--no-contents`, `--sigs-needed`).
- `nix registry add/list/remove/pin` manage the flake registry; `nix registry resolve nixpkgs` prints the flakeref a name resolves to (new in [2.33](https://nix.dev/manual/nix/2.33/release-notes/rl-2.33.html)).
- `nix version`: new in 2.36; `--json` output includes library versions, useful in scripts.

Common flags on all installable commands: `--impure` (disable pure eval), `--expr`, `--file`, `--arg`/`--argstr` for non-flake eval, `--override-input <name> <flakeref>`, `--no-write-lock-file`, `--no-update-lock-file`, `--refresh` (re-fetch inputs), `--offline` (`--no-net` is a deprecated alias), `--store <uri>`, `--extra-experimental-features`. Automation: set `--extra-experimental-features 'nix-command flakes'` or put them in nix.conf; everything here needs them.

## CLI changes 2.30 to 2.36

| Change | Since |
|---|---|
| `nix profile install` renamed `nix profile add` (alias kept) | 2.30 |
| Incomplete-closure mixed substitute/build removed; enable all substituters instead | 2.30 |
| `nix flake prefetch-inputs` new command, parallel input fetching | 2.31 |
| SSH store URIs accept `user@host:port` directly | 2.31 |
| `cores = 0` passes the detected core count in `NIX_BUILD_CORES` instead of `0` | 2.31 |
| Flake eval cache now `eval-cache-v6` (WAL SQLite) | 2.31 |
| HTTP caches support transparent narinfo/ls/log compression (`narinfo-compression` etc.) | 2.32 |
| Derivation JSON uses store-path basenames | 2.32 |
| `nix registry resolve` new command (upstreamed from Determinate Nix) | 2.33 |
| `nix path-info --json` gets `--json-format`; bare `--json` deprecated | 2.33 |
| Derivation JSON v4, nested `version`/`derivations`/`inputs` structure | 2.33 |
| Channel URLs moved to `channels.nixos.org` | 2.33 |
| `nix store roots-daemon` new | 2.34 |
| `nix repl` supports `inherit`/multiple bindings | 2.34 |
| `nix store gc`/`nix-collect-garbage --dry-run` report freed path counts | 2.34 |
| `narinfo-cache-meta-ttl` new setting | 2.34 |
| `nix flake check` supports `--print-out-paths` and `--out-link`; no out-links by default | 2.35 |
| `nix store delete --skip-alive`/`--also-referrers` | 2.35 |
| `nix realisation` renamed `nix store build-trace` (build traces keyed by `.drv` path plus output) | 2.35 |
| `optimize` spelling alias added to `nix store` and `nix-store` | 2.36 |
| `nix run`, `nix search`, `nix bundle` auto-call functions | 2.36 |
| `nix version` command | 2.36 |
| Styled output suppressed when stdout is not a terminal (script-safe) | 2.36 |

## Store model

- The store holds immutable *store objects* at `/nix/store/<hash>-<name>`. A `.drv` is a serialized derivation: inputs (other `.drv` outputs plus fixed input sources), builder, args, env.
- *Input-addressed* (default): output paths are a hash of the derivation. Bit-reproducibility is irrelevant to the path.
- *Fixed-output* (FOD): output path depends only on the declared output hash; the output must match `outputHash`/`outputHashAlgo` or the build fails. FODs are exempt from the sandbox network isolation. This is how all fetchers work.
- *Content-addressed* (CA, experimental `ca-derivations` feature): output paths are keyed by content hash, so identical outputs converge and trivial rebuilds can be skipped. Realisation tracking changed in 2.35: realisations are keyed by derivation store path plus output name, deep realisations removed, cache layout moved to `build-trace-v2/`, and the `nix realisation` command became `nix store build-trace` ([2.35 notes](https://nix.dev/manual/nix/2.35/release-notes/rl-2.35.html)).
- The *closure* of a path is the transitive runtime references; `nix-store -qR` or `nix path-info -r` prints it. Substituters must serve closures: since 2.30 Nix no longer mixes partial substitution with downstream builds when a cache serves an incomplete closure; enable both substituters instead.
- References between store objects are detected by scanning outputs for store-path strings; this scan is what makes string context matter at eval time (see `language.md`).

## Garbage collection and roots

- A path is alive if reachable from a GC root: symlinks in `/nix/var/nix/gcroots`, profiles (generations), `result` symlinks (auto-registered), running builds, and processes with open store paths.
- `nix-collect-garbage` collects unreachable paths. `-d`/`--delete-old` first deletes the old generations of every profile that the caller can modify, so root also removes the rollback generations of NixOS; `--delete-older-than 30d` time-bounded. `--dry-run` reports counts since 2.34.
- `nix store gc` is the newer equivalent but does NOT delete profile generations. `nix store optimise` hard-links identical files store-wide.
- `result` symlinks from `nix build` pin closures. Delete the symlink to release. Broken symlinks in `/nix/var/nix/gcroots/auto` are dropped automatically.
- Flake evaluation caches (`~/.cache/nix/eval-cache-v6` since 2.31) are not GC state; deleting them is safe but causes re-evaluation.

## Profiles

A profile is a sequence of numbered symlink generations. User profiles live in `~/.local/state/nix/profiles/`, root's in `/nix/var/nix/profiles/per-user/root/`, and the NixOS system profile is `/nix/var/nix/profiles/system` ([profiles](https://nix.dev/manual/nix/latest/command-ref/files/profiles.html)). `nix profile add` builds a new env generation and switches the symlink; rollback flips it back. Generations are GC roots. `nix profile wipe-history` deletes non-current generations so GC can collect them. `nix-env` still exists and uses the same profile layout; do not mix `nix-env` and `nix profile` on one profile: metadata formats differ.

## nix.conf essentials and trust boundaries

Locations: `/etc/nix/nix.conf`, then `$XDG_CONFIG_HOME/nix/nix.conf` or `~/.config/nix/nix.conf` (user config can only add to some keys), plus `nixConfig` inside flakes.

- `trusted-users = root <name>`: users whose directives the daemon obeys without restriction. **A trusted user is effectively root**: they can run builds with `post-build-hook` executing as root and control substituters. NEVER add users casually.
- `substituters`: default `https://cache.nixos.org`. Untrusted users can enable only the URLs listed in `trusted-substituters`; the daemon ignores any other URL with a warning. The fetched paths must still be signed by keys in `trusted-public-keys`.
- `trusted-public-keys`: signatures required for substitutes. A substitute unsigned by a trusted key is ignored.
- `accept-flake-config`: default `false`, so Nix asks before it applies most `nixConfig` settings of a flake. NEVER enable it globally. A flake can set `extra-trusted-public-keys` together with `extra-substituters`, so for a trusted user it can add a cache and the key that vouches for it.
- `experimental-features = nix-command flakes`: required everywhere unless Determinate Nix or a distro config enables them for you.
- `max-jobs` limits how many derivations build at once. `cores` limits the cores that each build may use, and `0` means all of them. `build-cores` is an old alias of `cores`.
- `sandbox = true` (default on Linux); `sandbox-paths`, `extra-sandbox-paths` bind-mount host paths into builds. They make builds depend on the host.
- `keep-outputs`/`keep-derivations` keep build-time dependencies alive for `nix develop` workflows. They do not interfere with delete commands since 2.35.
- `narinfo-cache-negative-ttl` (default 3600) and `narinfo-cache-positive-ttl` (default 2592000) control cache-hit/miss caching; since 2.34 `narinfo-cache-meta-ttl` (default 604800, previously hardcoded) controls `/nix-cache-info` metadata caching.
- `secret-key-files`: path to cache signing keys used when uploading (`nix copy --to`).
- `netrc-file`, `access-tokens` for private fetchers/caches: `access-tokens = github.com=<token>`.

## Binary caches and signing

- A binary cache is a NAR archive plus `.narinfo` metadata signed with an Ed25519 key. Generate with `nix-store --generate-binary-cache-key <name> <secret> <pub>` (the command fsyncs key files since 2.34).
- Serve statically over HTTP(S) or S3; clients add the URL to `substituters` and the public key to `trusted-public-keys`.
- S3 caches got a rewrite in 2.33: operations run over HTTP with libcurl SigV4 instead of the AWS SDK, and multipart upload options are `multipart-upload`, `multipart-threshold`, `multipart-chunk-size` (`buffer-size` is now an alias). `storage-class` and `versionId` query parameters supported ([2.33 notes](https://nix.dev/manual/nix/2.33/release-notes/rl-2.33.html)).
- HTTP caches can transparently compress `.narinfo`, `.ls`, and logs since 2.32 (`?narinfo-compression=gzip` in the cache URL, plus `ls-compression`, `log-compression`).
- Query a cache directly: `curl https://cache.nixos.org/<hash-part>.narinfo`.
- `nix copy --to 's3://<bucket>?region=...' /nix/store/...` uploads a closure, signing with `secret-key-files`.
- Never expose a cache without HTTPS when it matters: substitution integrity depends on signatures, but metadata leaks what you fetch.

## Remote builders and sandbox

- `builders` setting (default `@/etc/nix/machines`) lists SSH builders as semicolon- or newline-separated specs: `ssh://[user@]host[:port] <systems> <ssh-key> <max-jobs> <speed-factor> <supported-features> <mandatory-features> <base64-hostkey>`. Only the URI is required; use `-` for defaults. Since 2.31 `ssh://user@host:port` works directly. Bare `host` without `ssh://` is still accepted for backward compatibility.
- `builders-use-substitutes = true` makes builders download dependencies from caches instead of receiving them through your machine; big win for small uploads.
- `nix.distributedBuilds` in NixOS wires this up.
- Build failure on one remote triggers fallback to local or another machine; force local with `--builders ''`.
- Sandbox: Linux builds run in PID/mount/network/IPC/UTS namespaces with no network except FODs. `sandbox = relaxed` additionally leaves out of the sandbox derivations with `__noChroot = true`; `sandbox = false` disables. FODs never run in a private network namespace regardless. Default is `true` on Linux, `false` elsewhere; macOS sandbox is weaker.
- `impure-env` is a list of `name=value` entries passed to fixed-output builders of trusted users when the derivation lists them in `impureEnvVars`; using the setting requires the experimental feature `configurable-impure-env` even in 2.36.

## Lix and Determinate Nix

Three implementations you can encounter: CppNix (upstream `nix (Nix) 2.x`), Lix (community fork, prints `nix (Lix, like Nix) 2.9x` in `--version`), and Determinate Nix (downstream distribution of CppNix with `determinate-nixd`). Commands common to CppNix 2.34 and later usually work on all three, apart from the differences below. Detect the implementation by matching `(Lix, like Nix)` in `nix --version`; `nix version --json` existing implies CppNix 2.36+.

Verified Lix differences that change scripts ([Lix release notes](https://docs.lix.systems/manual/lix/stable/release-notes/release-notes.html)):

- The pipe-operator feature flag is singular: `pipe-operator` on Lix vs `pipe-operators` on CppNix; enabling the wrong name errors out.
- Lix removed the `recursive-nix` (2.93), `impure-derivations`/`dynamic-derivations` (2.94), and `fetch-closure` (2.95) experimental features; expressions using `__impure` or `builtins.fetchClosure` hard-fail on Lix. CppNix 2.36 still has them.
- `ssh://` stores are removed entirely in Lix; use `ssh-ng://` for remote builds and copies. Uploads through `ssh-ng` check signatures by default, so copying unsigned closures as an untrusted user fails on Lix while it can work on CppNix.
- Since Lix 2.96, `nix copy`, `nix path-info`, and `nix store dump-path`/`make-content-addressed`/`copy-sigs`/`sign`/`delete`/`verify` no longer implicitly build their installable arguments; the paths must already exist in the store. Build explicitly first in scripts that must run on both implementations.
- `--arg`/`--argstr` dotted names: `--arg config.allowUnfree true` is a single attribute literally named `config.allowUnfree` on CppNix, but a nested `{ allowUnfree = true; }` inside `config` on Lix 2.96 (and rejected outright on Lix 2.94/2.95). NEVER rely on dotted `--arg` names in portable scripts.
- Lix URL parsing is stricter: IPv6 literals must be bracketed (`ssh-ng://[2001:db8::f00]`), scoped IPv6 unsupported, non-UTF8 URLs invalid.
- Lix disallows building or substituting directly into a binary cache store (`nix build --store <cache>`); build locally and `nix copy` instead, which is also the CppNix-safe pattern.
- `nix-instantiate --parse` prints JSON on Lix, not the Nix-like AST format of CppNix.
- Lix has a `--extra-deprecated-features` escape hatch that CppNix lacks entirely; see `language.md` for the expression-level consequences.
- CppNix 2.35 added `--skip-alive` to `nix store delete` with a `--skip-live` alias "for compatibility with Lix users" ([2.35 notes](https://nix.dev/manual/nix/2.35/release-notes/rl-2.35.html)).

Determinate Nix specifics:

- Features land in Determinate Nix first and are upstreamed: `nix registry resolve` (3.14.0), `nix flake clone` for all input types (3.12.0), parallel `revCount` (3.12.2), git progress indication (3.13.0) all entered CppNix 2.33 ([2.33 notes](https://nix.dev/manual/nix/2.33/release-notes/rl-2.33.html)). Flakes and nix-command are enabled by default.
- On NixOS the `determinate` module moves user settings to `/etc/nix/nix.custom.conf` (generated from `nix.settings`), while `/etc/nix/nix.conf` is managed by `determinate-nixd` and includes the custom file; the module also repoints the `nixpkgs` registry entry to FlakeHub. Edit `nix.custom.conf` or NixOS `nix.settings`, never `nix.conf` directly.
- On macOS use the current `darwinModules.default` with `determinateNix.enable = true`; custom settings go in `determinateNix.customSettings` (written to `/etc/nix/nix.custom.conf`), not in nix-darwin's `nix.*` options, which the module disables. The separate legacy `darwinModules.migration` output aborts activation and directs users to the standalone installer; do not use it for fresh configs.

## Self-hosted binary caches

Alternatives to serving a static directory or S3 bucket:

- Static file cache: `nix copy --to` into any directory or webroot, serve over HTTPS. Simplest correct option; signing happens on upload with `secret-key-files`.
- harmonia: serves an existing `/nix/store` as a binary cache over HTTP with zstd compression. NixOS module: `services.harmonia.cache.enable = true` and `services.harmonia.cache.signKeyPaths` (the singular `signKeyPath` is deprecated in the nixpkgs module). Clients add the URL to `substituters` and the public key to `trusted-public-keys`.
- attic: self-hostable cache server backed by S3-compatible storage with global deduplication, multi-tenancy, and server-side signing (pushers never see the signing key). Its own README calls it "an early prototype"; weigh that before depending on it. NixOS module from the attic flake: `services.atticd.enable`, `services.atticd.settings`, and an environment file providing `ATTIC_SERVER_TOKEN_RS256_SECRET_BASE64`.
- Never build or substitute directly into a cache store (`nix build --store <cache>`): it is forbidden on Lix and fragile everywhere. Build locally, then `nix copy --to` the cache.
