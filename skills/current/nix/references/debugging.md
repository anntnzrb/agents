# Debugging Nix Evaluations, Builds, and Runtimes

Read when a Nix evaluation, build, install, or NixOS activation fails and the error message alone does not explain the cause.

## Contents

- Triage order
- Error-message table
- Evaluation debugging
- Build debugging
- Dependency and closure debugging
- Performance diagnosis
- Dynamic linking failures
- Store corruption and cache misses

## Triage order

Classify the failure first; the fix path differs completely per class.

1. **Evaluation error**: Nix aborts before any derivation is instantiated. Symptom: `error:` lines with a position in `.nix` files, no build output. Fix in the expression, never in the build.
2. **Fetch/hash error**: evaluation succeeds, but fetching a fixed-output derivation fails (`hash mismatch`, network errors). Fix the hash or the fetcher inputs.
3. **Build failure**: a `.drv` is being realised and a phase or builder exits nonzero. Inspect the log, then reproduce interactively.
4. **Runtime failure**: the package builds and installs but crashes or misbehaves when run. Usually dynamic linking, missing data files, or sandbox assumptions leaking in.
5. **Activation failure**: `nixos-rebuild switch` builds fine but `switch-to-configuration` or systemd units fail. Check `journalctl -u <unit>` and the activation script; see `nixos.md`.

## Error-message table

| Message fragment | Cause | Fix |
| --- | --- | --- |
| `infinite recursion encountered` | A value depends on itself, often via `rec` or recursive overlays; get the full chain with `--show-trace` | In an overlay, take the package being changed from `prev`. In a module, use `lib.mkIf` instead of `if config...`, and keep `config` and `pkgs` out of `imports`. In a `rec` set, rename the binding that shadows the outer name |
| `attribute '<name>' missing` / `attribute 'x' in selection path not found` | Typo, wrong scope, or the attr exists only on another platform/arch ([eval.cc:1502](https://github.com/NixOS/nix/blob/2.36.1/src/libexpr/eval.cc)) | Check spelling with `nix repl` completion; use `lib.optionalAttrs` or `pkgs.stdenv.hostPlatform` guards |
| `Path '<path>' in the repository <repo> is not tracked by Git` | Flake in a Git repo: untracked files are invisible to flakes ([git.cc:803](https://github.com/NixOS/nix/blob/2.36.1/src/libfetchers/git.cc)) | `git add -N <file>` (or just `git add`); exact hint is in the error |
| `Path '<path>' does not exist in Git repository` | Reference to a file deleted or never present at the locked rev (same source as above) | Restore the file or update the input |
| `warning: Git tree '<path>' is dirty` | `git+file:` input (or local flake in a Git repo) with uncommitted changes. This is only a warning: dirty trees are allowed because `allow-dirty` defaults to `true` ([fetch-settings.hh](https://github.com/NixOS/nix/blob/2.36.1/src/libfetchers/include/nix/fetchers/fetch-settings.hh)); it becomes a hard error only if you set `allow-dirty = false` | Commit the changes, or live with the warning; note dirty changes to untracked files are silently ignored by flakes |
| `cannot coerce <type> to a string` | A set, list, function, or Boolean is used where a string is expected ([eval.cc:2633](https://github.com/NixOS/nix/blob/2.36.1/src/libexpr/eval.cc)) | Convert explicitly: `lib.boolToString`, `lib.concatStringsSep`, `builtins.toJSON`, or select the attribute that you meant. For a function, supply its missing argument |
| `hash mismatch in fixed-output derivation` / `NAR hash mismatch in input` | Downloaded content differs from the declared hash, or you are writing the hash for the first time ([derivation-check.cc](https://github.com/NixOS/nix/blob/2.36.1/src/libstore/build/derivation-check.cc)) | Copy the `got:` hash into the expression. If it changes on every attempt, the fetch is not reproducible (timestamps in tarballs, generated files): normalize in postFetch |
| `path '/nix/store/...' is not valid` | Store path was garbage-collected, never transferred, or is corrupted | Substitute the path with `nix-store --realise /nix/store/<path>`, or rebuild it from the expression that produced it |
| `access to absolute path '<path>' is forbidden in pure evaluation mode` | Pure eval blocks reading arbitrary filesystem paths; typical cause: `<nixpkgs>` lookup or an absolute path literal in a flake ([eval.cc:294](https://github.com/NixOS/nix/blob/2.36.1/src/libexpr/eval.cc)) | Pin via flake inputs, or pass `--impure` deliberately |
| `cannot look up '<nixpkgs>' in pure evaluation mode` | Channel/NIX_PATH lookup inside flake eval ([eval.cc:3346](https://github.com/NixOS/nix/blob/2.36.1/src/libexpr/eval.cc)) | Use flake inputs; never `<...>` in flake-controlled code |
| `has an unfree license` / `is marked as insecure` / `is marked as broken` | nixpkgs refuses non-free/insecure/broken packages by default ([check-meta.nix](https://github.com/NixOS/nixpkgs/blob/master/pkgs/stdenv/generic/check-meta.nix)) | Set `nixpkgs.config.allowUnfree = true` / `permittedInsecurePackages`, or env `NIXPKGS_ALLOW_UNFREE=1` / `NIXPKGS_ALLOW_INSECURE=1` for a quick test. Flake commands also need `--impure` to read the variable; details in `overrides.md` |
| `two given paths contain a conflicting subpath` (in `buildEnv`; older versions and `nix-env` print `collision between '<a>' and '<b>'`) | Two packages in one environment install the same file path | Pick one with `lib.hiPrio`/`lib.lowPrio`, or remove the duplicate; see `overrides.md` |
| `Permission denied` on `$HOME` or `/home/<user>` inside a build | Sandbox has no real HOME; writes to `$HOME` fail. HOME is set to `/homeless-shelter` in the sandbox | Add `writableTmpDirAsHomeHook` to `nativeBuildInputs` |
| network access (`Temporary failure in name resolution`, `Connection refused`) during build | The Linux sandbox blocks network outside fixed-output derivations | Never fetch at build time; move downloads into a `fetch*` fixed-output derivation |
| `error while loading shared libraries: lib<x>.so: cannot open shared object file` | Binary (often prebuilt) cannot find its libraries because Nix has no global library paths | Add `autoPatchelfHook` to `nativeBuildInputs` and the library packages to `buildInputs`. For libraries loaded with `dlopen`, use `runtimeDependencies` or a wrapper |
| `no such file or directory` executing an existing binary | The ELF interpreter (`/lib64/ld-linux-x86-64.so.2`) does not exist on NixOS | When packaging, use `autoPatchelfHook`. To run an unpackaged binary on NixOS, enable `programs.nix-ld`. For a script, check that its shebang interpreter exists |
| `experimental Nix feature '<feature>' is disabled` | Feature not enabled in nix.conf | Add to `--extra-experimental-features '<feature>'` once, or `experimental-features` in nix.conf; see `cli-store.md` |
| `ignoring untrusted substituter '<url>', you are not a trusted user` | Non-trusted user passed `--substituters` on the CLI ([daemon.cc:276](https://github.com/NixOS/nix/blob/2.36.1/src/libstore/daemon.cc)) | Add the URL to `substituters` or `trusted-substituters`, and its key to `trusted-public-keys`, in the system configuration. Do not add the user to `trusted-users` for this; that grants root. See `cli-store.md` |
| flake inputs differ / re-fetches everything: lock file out of date | `flake.lock` does not match `flake.nix` inputs | `nix flake lock` / `nix flake update` and commit the resulting `flake.lock`. In CI use `--no-update-lock-file` so a stale lock fails with an error instead of being silently updated; `--no-write-lock-file` only warns and evaluates with the updated in-memory lock, so it does not catch staleness |
| `The option '<name>' does not exist` | Typo, wrong nesting level, or module not imported | `nixos-option <prefix>` to explore; check `imports`; search `nixos/modules` |
| `error: The option '<name>' has conflicting definition values` | Two modules define the same non-mergeable value at equal priority | Use `lib.mkDefault` or `lib.mkForce` to change priority; the error message itself advises exactly these. `lib.mkOrder` does NOT resolve conflicts: it only sorts definitions of mergeable types (lists, strings with mkBefore/mkAfter-style ordering). See `modules.md` |
| `No space left on device` during build or `error: writing to file` | The build directory or `/nix/store` is full. Since Nix 2.30 the daemon builds in `/nix/var/nix/builds`, not in `TMPDIR` | Check `df` for both paths. Point the `build-dir` setting at a larger disk, or free space after the user agrees to garbage collection |
| `Unable to start any build; remote machines may not have all required system features` / `either increase '--max-jobs' or enable remote builds` | `max-jobs` is 0 and either no remote builders are configured, or none of them provide the `requiredSystemFeatures` (kvm, big-parallel, specific arch) the derivation needs ([worker.cc](https://github.com/NixOS/nix/blob/2.36.1/src/libstore/build/worker.cc)) | Add the features to a builder in `nix.settings.system-features` (e.g. `kvm`), raise `max-jobs`, or configure a remote machine that has them |

## Evaluation debugging

- Always rerun eval errors with `--show-trace`; the default error hides the chain through `callPackage` and modules ([Nix CLI reference](https://nix.dev/manual/nix/latest/command-ref/new-cli/nix)).
- `builtins.trace msg expr` prints and returns expr; prefer the lib variants: `lib.traceVal x`, `lib.traceValSeq`, `lib.traceSeq`, `lib.traceValFn`. See `language.md` for the full list.
- REPL workflow ([nix repl docs](https://nix.dev/manual/nix/latest/command-ref/new-cli/nix3-repl)):

  ```
  nix repl
  nix-repl> :lf .          # load flake in cwd, adds outputs to scope
  nix-repl> :l <nixpkgs>   # load a Nix file or lookup path
  nix-repl> pkgs.hello.src.url
  nix-repl> :p someExpr    # deep-print (forces evaluation fully)
  nix-repl> :e pkgs.hello  # open the defining file in $EDITOR
  nix-repl> :b drv         # build a derivation inside the repl
  nix-repl> :log drv       # print the build log of a built derivation
  ```

- Interactive debugger: `nix eval --debugger --expr '<expr>'` (new-style CLI only; the legacy `nix-instantiate` does NOT accept `--debugger`). Any error, or a `builtins.break` call in the expression, drops into a REPL at the error site where you can inspect lexical variables. `--debugger` and `builtins.break` exist since Nix 2.9 ([rl-2.9](https://nix.dev/manual/nix/latest/release-notes/rl-2.9)); access to `let` bindings improved in 2.21 ([rl-2.21](https://nix.dev/manual/nix/latest/release-notes/rl-2.21)). With `--debugger` plus `debugger-on-trace` enabled, even `builtins.trace` enters the debugger.

## Build debugging

- `nix log nixpkgs#hello` or `nix log /nix/store/<drv>.drv` shows the log of a completed or failed build; `-L` on the build command (`nix build -L`) streams the log live ([nix log](https://nix.dev/manual/nix/latest/command-ref/new-cli/nix3-log)).
- `nix-build -K` / `nix build --keep-failed` preserves the build directory on failure; the error message prints the kept path, and the full environment is in `<kept>/env-vars` which you can `source` to reproduce the builder's exact state.
- Interactive reproduction inside the package's own shell (`nix develop` workflow):

  ```
  cd "$(mktemp -d)"
  nix develop nixpkgs#<pkg>
  export out=$PWD/out
  runPhase unpackPhase
  runPhase patchPhase
  runPhase configurePhase
  runPhase buildPhase
  ```

  Phases are plain bash functions; `runPhase <name>` executes one phase respecting the `dont*` skip flags, `genericBuild` runs the whole sequence. Prefer `runPhase` over calling the phase directly: direct calls skip the skip-flags, the phase header, and the automatic `cd` into `sourceRoot` after unpackPhase. Note the shell's output variables (`$out` etc.) point at the real store paths, which are NOT writable in `nix develop`; redirect them to writable paths if the phase writes outputs, and expect `TMPDIR`/`HOME` to differ from the sandbox. See [stdenv.chapter.md](https://github.com/NixOS/nixpkgs/blob/master/doc/stdenv/stdenv.chapter.md) for the full list of differences.
- `breakpointHook` (Linux only): add `breakpointHook` to `nativeBuildInputs`. When a phase fails, the hook prints an attach command with a random id and sleeps instead of exiting. From another shell on the same machine, as root, run the printed `sudo <path-to-attach> <id>` command; it enters the build namespace via `nsenter` with the build environment loaded. `pkgs.breakpointHookCntr` is the older cntr-based variant (it requires cntr installed; prefer `breakpointHook`). The build must still be running and must be a local build, not remote ([breakpointHook attach.sh](https://github.com/NixOS/nixpkgs/blob/master/pkgs/by-name/br/breakpointHook/attach.sh), [docs](https://github.com/NixOS/nixpkgs/blob/master/doc/hooks/breakpoint.section.md)).
- `NIX_DEBUG=1` (up to 7) makes the cc-wrapper and other setup hooks verbose: shows include paths, linker invocations, hardening flags.
- Reproducibility: `nix build --rebuild` rebuilds a path that is already valid and fails if outputs differ (determinism check); diffoscope can be installed alongside: `diffoscope result-1 result-2`. With `--keep-failed`, Nix keeps the differing output next to the original with a `.check` suffix.

## Dependency and closure debugging

- `nix why-depends nixpkgs#<a> nixpkgs#<b>` shows the dependency chain explaining why `<a>` keeps `<b>` in its closure; `--all` shows every chain.
- `nix derivation show /nix/store/<x>.drv` dumps the instantiated derivation: inputs, env, builder.
- `nix-store -q --references /nix/store/<x>` / `--referrers` / `--requisites` for direct queries without flakes.
- `nix-tree` (nixpkgs package) interactively browses a closure with sizes.
- `nix-diff` (nixpkgs package) diffs two derivations semantically, much better than diffing `.drv` JSON.
- Closure size reduction, in order of leverage:
  1. Find the biggest contributors with `nix path-info -rsSh /nix/store/<x> | sort -h` or `nix-tree`.
  2. Set `outputs = [ "out" "dev" "man" ];` so that headers and documentation leave the runtime closure. Check that `$out` does not refer to `$dev`.
  3. Strip unneeded references: `disallowedReferences`, `removeReferencesTo`, or pruning wrapper scripts that capture whole paths.
  4. Replace heavy deps: `systemdLibs` instead of `systemd`, `lib.getLib`-style splitting, headless variants (`ffmpeg-headless`).
  5. For images and containers see `cross-images.md`.

## Performance diagnosis

- Eval statistics: `NIX_SHOW_STATS=1` (env var) or `--eval-profiler` settings; `NIX_SHOW_STATS` prints allocations, values, and evaluation time ([env-common](https://nix.dev/manual/nix/latest/command-ref/env-common)).
- Flamegraph profiling: `nix-instantiate '<nixpkgs>' -A hello --eval-profiler flamegraph` samples the evaluator call stack and writes folded stacks to `nix.profile` in the current directory (configurable with `eval-profile-file`, frequency with `eval-profiler-frequency`). The output is NOT an SVG: convert it yourself with `flamegraph.pl nix.profile > flamegraph.svg` ([eval-profiler docs](https://nix.dev/manual/nix/latest/advanced-topics/eval-profiler)).
- Import-from-derivation (IFD) detection: IFD forces sequential builds during evaluation and is the most common cause of multi-minute evals. Detect occurrences by evaluating with `allow-import-from-derivation = false` in nix.conf (errors point at IFD sites); for observability without failure, `trace-import-from-derivation = true` logs them ([eval-settings.hh](https://github.com/NixOS/nix/blob/2.36.1/src/libexpr/include/nix/expr/eval-settings.hh)). IFD is banned in nixpkgs itself.
- Parallelism confusion: `max-jobs` is the number of derivations built concurrently; `cores` is the cores each build may use (`NIX_BUILD_CORES` inside the build). Small builds benefit from raising `max-jobs`; big single builds from `cores`. `max-jobs = auto` and `cores = 0` mean "all cores". Details in `cli-store.md`.

## Dynamic linking failures

- `ldd result/bin/<prog>`: any `not found` line is a missing runtime dependency.
- `patchelf --print-interpreter` and `patchelf --print-rpath` show what a binary uses; fix with `patchelf --set-interpreter`/`--set-rpath`, or `autoPatchelfHook` in packaging; see `packaging.md`.
- `nix-locate libfoo.so` (from the `nix-index` package) finds which nixpkgs package provides a file; essential for translating ldd output into buildInputs.
- `comma` (`,`) runs a program transiently: `, <bin>` downloads and runs the package providing `<bin>` without installing; useful to compare behavior against upstream binaries.

## Store corruption and cache misses

- Verify integrity: `nix store verify --all` checks every path against its NAR hash; add `--repair` to refetch/rebuild damaged valid paths (`nix store verify` supports a `--repair` flag). Corruption usually comes from disk errors or interrupted operations.
- If a single path is corrupt: `nix store repair /nix/store/<path>`; requires substituters or rebuildability of the path.
- Cache-miss diagnosis when a build should hit cache.nixos.org:
  1. Compare the derivation: `nix derivation show` for your drv vs what the cache would serve; any input difference (different nixpkgs rev, overlay touching a dependency, different stdenv flags) changes the output hash.
  2. Check the path exists upstream: `curl -I https://cache.nixos.org/<hash-part>.narinfo` with the first component of the store path.
  3. Check the substituter is actually used: `nix config show substituters` and that you are a trusted user if you passed custom ones (see the `ignoring untrusted substituter` row).
  4. Hydra does not build unfree packages, most `cudaSupport` variants, or revisions that no channel released. Compare the locked revision from `nix flake metadata` with a channel revision.
