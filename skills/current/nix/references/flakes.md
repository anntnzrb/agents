# Flakes

Read when writing or debugging `flake.nix`, choosing an input-pinning strategy, using flake-parts, or when flake behavior differs across Nix versions.

## Contents

- Choosing flakes vs npins vs system.nix
- Output schema
- Minimal multi-system flake
- Input URLs and attributes
- Channel tarballs
- Lock file commands
- Git tracking, purity, secrets
- Store copies and lazy trees
- `legacyPackages` vs `import nixpkgs`
- Registry, templates, `nix flake check`
- flake-parts
- flake-compat
- Changes by Nix version

## Choosing flakes vs npins vs system.nix

- Flakes are still technically an experimental feature of the Nix CLI but are the de facto standard; enable with `experimental-features = nix-command flakes`. Choose them for anything shared, composable, or needing hermetic pinning of several inputs.
- Use `npins` (or plain `builtins.fetchTarball`) for small non-flake projects, or when you must support consumers on stock Nix without experimental features enabled. npins facts that differ from what you would guess ([README](https://github.com/andir/npins)):
  - `sources.json` format version is 8; the generated `npins/default.nix` hard-errors on older versions (`npins upgrade` rewrites them).
  - Pins are functors: `(import ./npins).<name>` is the plain path for most types, but container pins REQUIRE a nixpkgs value (`(import ./npins).mycontainer { inherit pkgs; }`); passing `{ pkgs }` switches fetching to `pkgs.fetchzip`/`pkgs.fetchgit`, needed in restricted pure-eval or IFD-avoiding contexts.
  - Pin types: `channel`, `github`, `forgejo`, `gitlab`, `git`, `pypi`, `container`, `tarball`, `url`; `NPINS_OVERRIDE_<NAME>` env vars point a pin at a local path during development; `--lock-file` mode stores pins in a lock file instead of generating `default.nix`.
- Since NixOS 26.05, `/etc/nixos/system.nix` is a third entry point besides `configuration.nix` and `flake.nix` for configuring NixOS without channels. It must evaluate to a NixOS system derivation (or an attrset of them, selected with `--attr`). Default location `/etc/nixos/system.nix`, overridable via the `<nixos-system>` search path; `nixos-rebuild` and `nixos-install` also accept a `system.nix` in the current directory (with `--attr`) or one specified with `--file` ([26.05 release notes](https://nixos.org/manual/nixos/stable/release-notes#sec-release-26.05)). Shape:

```nix
# system.nix
let
  # Get the latest commit of the stable channel with
  # `curl -I https://channels.nixos.org/nixos-26.11` and its sha256 with
  # `nix-prefetch-url --unpack <url>`.
  nixpkgs = builtins.fetchTarball {
    url = "https://github.com/NixOS/nixpkgs/archive/<rev>.tar.gz";
    sha256 = "<sha256>";
  };
in
import "${nixpkgs}/nixos" {
  configuration = ./configuration.nix;
}
```

- Decision rule: NixOS host config without flakes -> system.nix; libraries/tools consumed by others -> flake (plus flake-compat for non-flake users); ad-hoc pinning inside one repo -> npins.

## Output schema

`outputs` must return an attrset. Attribute shapes as of Nix 2.36 ([nix flake](https://nix.dev/manual/nix/latest/command-ref/new-cli/nix3-flake.html), [nix flake check](https://nix.dev/manual/nix/latest/command-ref/new-cli/nix3-flake-check.html)):

| Output | Shape | Consumed by |
|---|---|---|
| `packages.<system>.<name>` | derivation | `nix build`, `nix flake check` |
| `apps.<system>.<name>` | `{ type = "app"; program = "<store-path-or-exe>"; }` | `nix run` |
| `checks.<system>.<name>` | derivation | `nix flake check` |
| `devShells.<system>.<name>` | derivation (mkShell) | `nix develop` |
| `legacyPackages.<system>` | deep attrset of derivations, NO recursion into subattrs by tooling | nixpkgs itself; `nix-env`-like eval |
| `nixosModules.<name>` | NixOS module | consumers' `modules` list |
| `nixosConfigurations.<host>` | `lib.nixosSystem` result; build `.config.system.build.toplevel` | `nixos-rebuild --flake .#<host>` |
| `overlays.<name>` | `final: prev: { ... }` | consumers' `nixpkgs.overlays` |
| `formatter.<system>` | derivation | `nix fmt` |
| `templates.<name>` | `{ path = ./tmpl; description = "..."; }` | `nix flake init -t` / `nix flake new` |
| `bundlers.<name>` | bundler function | `nix bundle` |
| `hydraJobs` | arbitrarily nested derivations | Hydra; also evaluated (not built) by `nix flake check` |

- `default` entries (`packages.<system>.default`, `apps.<system>.default`, `devShells.<system>.default`, `templates.default`, `overlays.default`, `nixosModules.default`) are the defaults. `nix build`, `nix run`, `nix develop`, and `nix flake init` select them when the reference has no attribute. For overlays and modules, `default` is only a naming convention.
- Legacy names (`defaultPackage`, `devShell`, `overlay`, `nixosModule`, ...) still work but emit warnings; never write them in new code.
- `legacyPackages` exists so huge pre-system-keyed sets (nixpkgs) are not forced attribute-by-attribute during evaluation; do not use it for your own few packages, use `packages`.

## Minimal multi-system flake, no helper library

```nix
{
  description = "Example multi-system flake";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";

  outputs =
    { self, nixpkgs }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];
      forAllSystems =
        f:
        nixpkgs.lib.genAttrs systems (
          system: f nixpkgs.legacyPackages.${system}
        );
    in
    {
      packages = forAllSystems (pkgs: {
        default = pkgs.hello;
      });

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell {
          packages = [ pkgs.hello ];
        };
      });

      formatter = forAllSystems (pkgs: pkgs.nixfmt-tree);
    };
}
```

- `x86_64-darwin` support was dropped in Nixpkgs 26.11: no binary builds, no source builds supported; evaluating nixpkgs for that system errors and tells users to switch to 26.05, which maintains the platform with binaries until it goes out of support at the end of 2026 ([26.11 release notes](https://nixos.org/manual/nixpkgs/stable/#x86_64-darwin-26.11)). NEVER include `x86_64-darwin` in a systems list for new work. The shared `github:nix-systems/default` list already excludes it (`[ "aarch64-darwin" "aarch64-linux" "x86_64-linux" ]`), but the four-system list in the flake-utils README and in old blog posts still contains it: never copy that one.
- flake-utils is effectively superseded by flake-parts (its own ecosystem calls it the old way; no deprecation notice, but choose it only for trivial flakes). Its default system list follows `nix-systems/default` at runtime, so it is safe today; the stale part is only its documentation.
- `lib.genAttrs` plus `nixpkgs.legacyPackages.${system}` is all the plumbing needed; helper libraries (flake-utils, flake-parts) only add convenience.

## Input URLs and attributes

Forms ([flake reference docs](https://nix.dev/manual/nix/latest/command-ref/new-cli/nix3-flake.html#flake-inputs)):

| Form | Meaning |
|---|---|
| `github:<owner>/<repo>(/<rev-or-ref>)` | GitHub tarball fetch (fast, no history); `?host=` for enterprise |
| `gitlab:<owner>/<repo>`, `sourcehut:~<owner>/<repo>` | same pattern; subgroup slashes as `%2F` |
| `git+https://<url>`, `git+ssh://git@<host>/<path>` | real git clone; add `?ref=<branch>&rev=<hash>` |
| `git+file:///<path>` | local repo; untracked files are invisible, uncommitted changes make it "dirty" |
| `path:<abs-path>` or `./rel` | plain directory copy (NOT a git repo); includes everything |
| `tarball+https://<url>` or bare `https://...tar.gz` | tarball; extension `.zip/.tar/.tgz/.tar.gz/.tar.xz/.tar.bz2/.tar.zst` implies tarball |
| `nixpkgs` (bare id) | indirect lookup in the flake registry |
| `github:<owner>/<repo>/pull/<N>/head` | a pull request head |

Attributes:

- `?dir=<subdir>`: flake lives in a subdirectory; since Nix 2.30 also works on non-flake inputs.
- `ref`/`rev`: for git inputs `rev` must be a commit in the branch or tag given by `ref`, since Nix does not do a full clone and the Git protocol cannot fetch a `rev` without a known `ref`; `github:` can fetch a bare commit without a branch.
- `shallow = true` / `?shallow=1`: fetches only the needed commit, which is much faster for a large Git repository; the `revCount` attribute is not available (since 2.35 `revCount` is only computed lazily when actually used).
- `submodules = true` / `?submodules=1`: fetch git submodules.
- `flake = false`: input is plain source, passed to outputs as a path-like attrset (has `outPath`), not evaluated as a flake. Use for importing non-flake repos as `src`.
- `narHash`: pins tarball-type inputs that lack a content id.
- SCP-like URLs (`git@host:owner/repo`) work in git-type inputs since Nix 2.35.

Self-attributes: a flake can declare how it should be fetched by consumers:

```nix
{
  inputs.self.submodules = true;
  inputs.self.lfs = true;
}
```

This frees consumers from passing `?submodules=1` themselves ([self-attributes](https://nix.dev/manual/nix/latest/command-ref/new-cli/nix3-flake.html#flake-inputs)).

`follows` deduplicates transitive inputs:

```nix
inputs.<input>.url = "github:<owner>/<repo>";
inputs.<input>.inputs.nixpkgs.follows = "nixpkgs";
```

- With `follows`, packages from the input build against your nixpkgs. This avoids evaluating and downloading a second nixpkgs.
- Without `follows`, those packages match what the input's authors tested and cached. Omit `follows` when the input publishes a binary cache that you want to use, or when its packages fail with your nixpkgs.
- An input that only provides an overlay, a module, or library functions usually uses the consumer's `pkgs`. There `follows` mainly shortens the lock file.

## Channel tarballs

- Prefer the zstd tarball for channel inputs: `nixpkgs.url = "https://channels.nixos.org/nixos-26.11/nixexprs.tar.zst";`. This URL works as a flake input: it is a `tarball`-type input, resolves through the channel redirect to a locked URL on `releases.nixos.org`, and DOES carry a `rev` (the tarball embeds the nixpkgs commit; `nix flake metadata` shows `Revision:`). The xz tarball `nixexprs.tar.xz` is discontinued with Nixpkgs 27.05 (after 2027-12-31); zst is also served for 26.05/26.11 channels and unpacks much faster ([26.11 release notes](https://nixos.org/manual/nixpkgs/stable/#sec-nixpkgs-release-26.11)).
- Channel inputs re-point as the channel advances, so the lock file is what pins them; for fully immutable pinning use a `github:NixOS/nixpkgs/<rev>` input instead.

## Lock file commands

- `nix flake update [<input>]`: re-resolve one input (or all with no argument) and write `flake.lock`.
- `nix flake lock`: write or update lock entries that are missing or out of date; does NOT re-resolve inputs whose lock entry is still current (use `nix flake update` for that). `--override-input <name> <flakeref>` swaps an input, non-persistent unless followed by a lock write; use `nix flake lock --override-input nixpkgs github:NixOS/nixpkgs/<rev>` to test against another nixpkgs.
- `--no-update-lock-file` on build/eval commands: fail instead of touching `flake.lock` (CI hygiene; note flake.lock must then already satisfy flake.nix).
- `--commit-lock-file`: commit a written `flake.lock` to git automatically (message set by `commit-lock-file-summary`).
- Since Nix 2.31, when input `a` changes, locked nodes of `a`'s own inputs (e.g. `a/b`) are preserved instead of re-fetched.

## Git tracking, purity, secrets

- A flake inside a git repository is evaluated as a copy of the TRACKED files only. Untracked files (including a brand-new `flake.nix` or any `.nix` file you forgot to `git add`) are invisible; symptoms: `error: file '<name>' was not found in the Nix store`, missing packages, or mysteriously stale results. Rule: `git add -N <file>` (intent-to-add is enough) before evaluating.
- Uncommitted but staged/tracked changes are included, with a "dirty tree" warning.
- Flake evaluation is pure: no fetch without a hash or locked revision, no environment variables, no `builtins.currentSystem` except where explicitly impure (`nix eval` allows it in `--impure` mode), no absolute paths outside the flake. `--impure` is required for e.g. nixpkgs `config` that reads env vars.
- Secrets: NEVER reference a secret file by a path literal inside a flake (`./secrets` or string interpolation of secrets): it gets copied world-readable into `/nix/store`. Use runtime indirection instead: read secrets from outside the store at activation time (sops-nix, agenix, systemd credentials; see `deployment-secrets.md`).

## Store copies and lazy trees

- Historically every flake source tree was copied into `/nix/store` on each evaluation, expensive for large repos and dirty iterations.
- Since Nix 2.35 sources are lazily backed by their original filesystem location (or the git-backed `tarball-cache-v2` for tarball inputs); copying to the store is avoided unless the source ends up as an actual derivation input, giving ~2x faster nixpkgs tarball fetch/unpack and much less disk churn. Caveats: input `narHash` is still checked eagerly; `outPath` stays a valid content-addressed store path string; reading files through `outPath` still works and is not IFD; symlinks escaping the tree keep working but such usage is discouraged ([Nix 2.35 release notes](https://nix.dev/manual/nix/latest/release-notes/rl-2.35.html)).
- Tarball cache is in `~/.cache/nix/tarball-cache-v2` (a bare git repo); Nix does not garbage-collect it, reclaim manually ([2.34 notes](https://nix.dev/manual/nix/latest/release-notes/rl-2.34.html)).
- `nix flake prefetch-inputs` (since 2.31) fetches all inputs in parallel, useful before going offline or in CI warmup.

## `nixpkgs.legacyPackages` vs `import nixpkgs`

- `inputs.nixpkgs.legacyPackages.${system}` is the pre-evaluated nixpkgs attrset: cheap, no re-instantiation, but you CANNOT pass `config` (e.g. `allowUnfree`) or `overlays` to it.
- `import inputs.nixpkgs { inherit system; config.allowUnfree = true; overlays = [ ... ]; }` re-evaluates all of nixpkgs per system (seconds of eval time, multiplied per system), but is the only way to apply config/overlays.
- Decision: use `legacyPackages` by default; only `import` when you need unfree packages or overlays, and memoize it once in a `let` binding per system.

## Registry, templates, `nix flake check`

- The flake registry maps indirect ids like `nixpkgs` to real locations; default registry is `github:NixOS/flake-registry`. Pin your own entry with `nix registry add nixpkgs github:NixOS/nixpkgs/<rev>`, which writes `~/.config/nix/registry.json`, or with the `nix.registry` option of NixOS, nix-darwin, or Home Manager. `nix registry resolve` (since 2.33) prints what an id resolves to. Offline/hermetic contexts: the indirect registry is an impurity; prefer explicit URLs in inputs.
- Templates: `nix flake init -t <flakeref>#<name>` copies `templates.<name>.path` into the current directory without overwriting files. `nix flake new <dir> -t <flakeref>#<name>` creates a new directory. `nix flake show <flakeref>` lists the templates.
- `nix flake check` evaluates ALL outputs and verifies types per the schema table above (packages/checks/devShells must be derivations, apps/templates/overlays/nixosModules/bundlers well-formed, plus it evaluates `nixosConfigurations.<name>.config.system.build.toplevel` and the whole `hydraJobs` tree), then builds everything in `checks.<system>` for the current system. Since Nix 2.32 it skips derivations substitutable from a cache. Use `--no-build` for eval-only CI; `--print-out-paths`/`--out-link` exist since 2.35, and out links are not created by default anymore. Note it does NOT evaluate other systems by default; multi-system CI must run per-platform or use `--all-systems`, which also tries to build the checks of every system. Combine it with `--no-build` when no builder exists for a foreign system.

## flake-parts

flake-parts turns outputs into the Nix module system: `perSystem` options remove the `genAttrs` boilerplate and make flakes composable. Add `flake-parts.url = "github:hercules-ci/flake-parts";` then ([flake.parts getting started](https://flake.parts/getting-started.html)):

```nix
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";
    flake-parts.url = "github:hercules-ci/flake-parts";
  };

  outputs =
    inputs@{ flake-parts, ... }:
    flake-parts.lib.mkFlake { inherit inputs; } {
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];

      # Not per-system: plain flake outputs.
      flake = {
        # e.g. nixosModules, overlays, templates
      };

      perSystem =
        { config, pkgs, self', inputs', system, ... }:
        {
          packages.default = pkgs.hello;
          devShells.default = pkgs.mkShell {
            packages = [ self'.packages.default ];
          };
          formatter = pkgs.nixfmt-tree;
        };
    };
}
```

Key concepts ([module arguments](https://flake.parts/module-arguments.html)):

- Module arguments are lazy and name-based: in `perSystem` use `{ pkgs, system, self', inputs', ... }`; `self'`/`inputs'` are system-preselected views (`inputs'.foo.packages.bar` instead of `inputs.foo.packages.x86_64-linux.bar`). Writing `perSystem = args: ...` and using `args.pkgs` FAILS with `attribute 'pkgs' missing`: the module system inspects `builtins.functionArgs` and only passes explicitly named parameters; undeclared ones throw on evaluation.
- `pkgs` defaults to `inputs.nixpkgs.legacyPackages.${system}`; override with `_module.args.pkgs = import inputs.nixpkgs { inherit system; config.allowUnfree = true; };` inside the perSystem module.
- `flake = { ... }` holds non-system outputs (`overlays`, `nixosModules`, `templates`).
- `withSystem "<system>" (ctx@{ config, ... }: ...)`: enter a system's scope from the top level, required for e.g. `nixosConfigurations` that need per-system packages:

```nix
{ withSystem, inputs, ... }:
{
  flake.nixosConfigurations.host = withSystem "x86_64-linux" (
    { config, inputs', ... }:
    inputs.nixpkgs.lib.nixosSystem {
      specialArgs = { packages = config.packages; };
      modules = [ ./host/configuration.nix ];
    }
  );
}
```

- `moduleWithSystem`: same trick for modules you export, so a published module can reference the defining flake's packages without hardcoding the system ([docs](https://flake.parts/module-arguments.html)).
- `easyOverlay` (`flake-parts` extra module `inputs.flake-parts.flakeModules.easyOverlay`): derives `overlays.default` automatically from `perSystem` `packages` whose names live in the `overlayAttrs` option, reusing the `pkgs` module argument ([overlays guide](https://flake.parts/overlays.html)).
- partitions (`flake-parts` extra): group extra inputs and modules (dev-only tooling, tests) so consumers of your flake do not download those inputs; enabled via `inputs.flake-parts.flakeModules.partitions` plus the `partitions` and `partitionedAttrs` options.
- Dogfooding: you CANNOT import your own exported module through `self` (circular). Define the module in a `let` binding (or use `flake-parts-lib.importApply`), then reference it both in `imports` and in `flake.flakeModules.default` ([dogfooding guide](https://flake.parts/dogfood-a-reusable-module.html)).

## flake-compat

For consumers without flakes, ship a `default.nix`/`shell.nix` using [flake-compat](https://github.com/NixOS/flake-compat):

Pin it as a flake input (`flake = false`) and read the rev/narHash from the lock file, so pins stay identical:

```nix
# default.nix
(import (
  let
    lock = builtins.fromJSON (builtins.readFile ./flake.lock);
    nodeName = lock.nodes.root.inputs.flake-compat;
  in
  fetchTarball {
    url =
      lock.nodes.${nodeName}.locked.url
        or "https://github.com/NixOS/flake-compat/archive/${lock.nodes.${nodeName}.locked.rev}.tar.gz";
    sha256 = lock.nodes.${nodeName}.locked.narHash;
  }
) { src = ./.; }).defaultNix
```

Each output is re-exported: `.defaultNix` for packages-ish attrs, `.shellNix` for devShells, `.outputs` for direct access to any flake output. `shell.nix` is the same file with `shellNix` instead of `defaultNix`.

## Flake-relevant changes, Nix 2.30-2.36

| Version | Change |
|---|---|
| 2.30 | non-flake inputs gain `sourceInfo`; `?dir=` works on non-flake inputs; `nix flake archive --no-check-sigs` |
| 2.31 | `nix flake prefetch-inputs`; SQLite WAL for eval cache (no more blocking on concurrent flake evals); preserves locks of transitive inputs when a parent input changes |
| 2.32 | substituted flake inputs no longer re-copied to store (~2x perf in some cases); `nix flake check` skips substitutable derivations |
| 2.33 | `nix registry resolve`; `nix flake clone` supports all input types incl. tarball flakes; big tarball-unpack performance work against the libgit2-backed tarball cache; channel URLs moved from `nixos.org/channels/` to `channels.nixos.org` |
| 2.34 | multithreaded tarball unpacking (~1.8x); `nix develop` no longer fails when `inputs.nixpkgs` has `flake = false`; relative `file:` tarball paths rejected with clear error |
| 2.35 | lazy trees: sources no longer eagerly copied to store; SCP-like git URLs; `nix flake check --print-out-paths`/`--out-link`; `builtins.getFlake` accepts path values |
| 2.36 | path-like refs detect Mercurial checkouts; CLI color only on terminals/NO_COLOR respected; plugin input schemes can resolve path-like refs |

Cross-cutting notes: `dev-shells.md` covers devShells/`nix develop`; `overrides.md` covers overlay authoring itself; `cli-store.md` covers nix.conf, caches and registry configuration files.
