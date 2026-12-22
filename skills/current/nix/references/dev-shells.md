# Development shells and project tooling

Read when writing `mkShell` environments, wiring direnv, debugging shell environments, setting up formatters/linters/git hooks, or writing Nix CI on GitHub Actions.

## Contents

- mkShell basics
- inputsFrom, env, shellHook
- nix develop vs nix-shell vs nix shell
- Library paths and dependencies
- direnv with nix-direnv
- Running build phases in a shell
- Reproducible shebangs and writeShellApplication
- Formatting: treefmt-nix and nixfmt state
- Linters: statix, deadnix
- git-hooks.nix
- GitHub Actions CI
- Editor language servers: nixd and nil
- Per-language notes

## mkShell basics

`pkgs.mkShell` is a special `stdenv.mkDerivation` consumed by shells, not built for output ([implementation](https://github.com/NixOS/nixpkgs/blob/master/pkgs/build-support/mkshell/default.nix), [manual](https://nixos.org/manual/nixpkgs/stable/#sec-pkgs-mkShell)):

```nix
pkgs.mkShell {
  packages = [
    pkgs.ripgrep
    pkgs.jq
  ];
  shellHook = ''
    echo "entered dev shell"
  '';
}
```

- `packages` is the idiomatic list of tools; mkShell maps it onto `nativeBuildInputs` internally. `nativeBuildInputs`/`buildInputs` still work and follow stdenv semantics (setup hooks, pkg-config/cmake propagation); for plain tool provisioning prefer `packages`.
- `mkShellNoCC`: same but without a C compiler toolchain in the environment. Use it for scripting/data shells where a stray gcc/clang would shadow or where you do not want `cc` picking up impure host paths; required when mixing with another compiler toolchain (e.g. a specific llvmStdenv) to avoid wrapper collisions.
- Because a shell is a derivation, ALL stdenv input machinery applies: `pkg-config` discovery via `buildInputs`, cmake, `PKG_CONFIG_PATH`, `NIX_CFLAGS_COMPILE` etc. get set by setup hooks.

## inputsFrom, env, shellHook

- `inputsFrom = [ otherDrv ];` merges the INPUTS of other derivations into your shell without depending on the derivations themselves: their `buildInputs`, `nativeBuildInputs`, `propagatedBuildInputs`, `propagatedNativeBuildInputs` are flattened in, minus the derivations themselves. `shellHook`s of `inputsFrom` entries run before your own. Use it to hack on package `foo` in a shell shaped like foo's build:

```nix
pkgs.mkShell {
  inputsFrom = [ pkgs.curl ];
  packages = [ pkgs.gdb ];
}
```

- Environment variables: any attribute set on the derivation is exported in the shell (`FOO = "bar";` -> `$FOO`). Since structured attrs became common, prefer the explicit `env` attrset for clarity (`env.FOO = "bar";`), which also composes correctly with `__structuredAttrs` packages.
- `shellHook` traps:
  - Runs in bash, in every shell entry; it is NOT run by `nix print-dev-env`-style consumers unless they choose to.
  - Executed AFTER stdenv setup; do not rely on ordering between hooks beyond inputsFrom-then-own.
  - Do not `exec` or long-running-process anything; do not mutate project files unconditionally (every `nix develop` pays the cost).
  - `cd` in shellHook is fine for UX but breaks `nix develop --command` workflows that expect the project root.
  - Keep it fast: it runs on each direnv reload too.

## nix develop vs nix-shell vs nix shell

| Command | Purpose | Target |
|---|---|---|
| `nix develop` | enter build environment of a derivation or devShell | flake `devShells.<system>.<name>` (falls back to `packages`) |
| `nix shell` | put packages' binaries on PATH, NO build env/setup hooks | flake `packages` or legacy `nixpkgs#<name>` |
| `nix-shell` | legacy CLI; build env of `shell.nix`/`-p` packages | non-flake |
| `nix-shell -p` | ad-hoc package shell | channel/`<nixpkgs>` lookup |

- `nix shell nixpkgs#hello` is for running tools, not compiling against them: no `NIX_CFLAGS_COMPILE`, no pkg-config wiring. Use `nix develop` with a `mkShell` for anything involving builds.
- Attribute resolution order of `nix develop` with no attr: `devShells.<system>.default` then `packages.<system>.default`; with `#name`: `devShells.<system>.<name>` then `packages.<system>.<name>` then `legacyPackages.<system>.<name>` ([nix develop docs](https://nix.dev/manual/nix/latest/command-ref/new-cli/nix3-develop.html)).
- `nix develop --command <cmd> ...` runs non-interactively (CI-friendly). `--profile <path>` records the environment for reuse and GC protection; `nix develop <that-profile>` re-enters without re-evaluation. `--redirect <installable> <path>` rewrites store paths of inputs to a writable directory, useful when rebuilding against a locally modified dependency.
- Since Nix 2.34 `nix develop` no longer fails when `inputs.nixpkgs` has `flake = false`.

## Library paths and dependencies

- NEVER export `LD_LIBRARY_PATH` in shellHook as a first resort: it leaks into every binary including non-Nix ones, breaking host tools (glibc version mismatches) and masking missing rpath entries. The Nix way is patching/rpath at build time.
- When you do need it (proprietary binaries, dlopen'd plugins, Python native wheels in a venv), construct it with `lib.makeLibraryPath`:

```nix
pkgs.mkShell {
  packages = [ pkgs.python3 ];
  env.LD_LIBRARY_PATH = pkgs.lib.makeLibraryPath [
    pkgs.stdenv.cc.cc.lib
    pkgs.zlib
    pkgs.openssl
  ];
}
```

  Use `lib.makeSearchPath` for other path-style variables. Remember `stdenv.cc.cc.lib` for `libstdc++.so` when running prebuilt binaries.
- pkg-config style C dependencies: put the dev libraries in `buildInputs` (or `packages`, same effect in a shell) and pkg-config finds them automatically through setup hooks:

```nix
pkgs.mkShell {
  packages = [ pkgs.pkg-config ];
  buildInputs = [ pkgs.openssl.dev pkgs.zlib ];
}
```

  No manual `-I`/`-L` flags needed; `PKG_CONFIG_PATH` is wired by the setup hook. Same mechanism drives cmake's `find_package` when `cmake` is present.

## direnv with nix-direnv

Use [nix-direnv](https://github.com/nix-community/nix-direnv), not direnv's built-in `use nix`: it caches the shell environment (near-instant reloads) and adds gcroots so GC does not collect your shell. `.envrc`:

```sh
use flake
# or, for shell.nix:
use nix
```

- `use flake .#<name>` selects a non-default devShell.
- `watch_file <file>` MUST be called BEFORE `use flake`/`use nix` to register extra trigger files (e.g. `watch_file package.json`); nix-direnv already watches `flake.nix`, `flake.lock`, `shell.nix`, `default.nix` and `.envrc` itself.
- Install preferably via home-manager `programs.direnv.enable = true; programs.direnv.nix-direnv.enable = true;` or nix profile; requires bash >= 4.4 (macOS ships 3.2; install bash via Nix/Homebrew).
- First entry in a fresh project: `direnv allow`.

## Running build phases inside nix develop

Inside `nix develop` the stdenv phases exist as shell functions; run them interactively and incrementally ([nix develop examples](https://nix.dev/manual/nix/latest/command-ref/new-cli/nix3-develop.html)). Only inside a derivation's own build environment, NOT inside a plain `mkShell`, which has no `src` or phases of its own:

```console
$ nix develop nixpkgs#hello
$ unpackPhase; cd hello-*
$ configurePhase   # or: ./configure --prefix=$out / cmake ..
$ buildPhase       # or: make
$ installPhase
```

- Shortcuts: `nix develop --unpack`, `--configure`, `--build`, `--check`, `--install`, and `--installcheck` each run only that phase in the current directory and exit. Run the earlier phases first.
- `$out` inside the shell points at a throwaway path; do not expect installed artifacts to persist unless you redirect.
- `genericBuild` runs the whole default chain at once.

## Reproducible shebangs and writeShellApplication

Script shebangs for one-off reproducible scripts:

```sh
#!/usr/bin/env nix-shell
#!nix-shell -i bash -p jq curl
# legacy CLI; works everywhere nix-shell exists
```

```sh
#!/usr/bin/env nix
#!nix shell nixpkgs#jq nixpkgs#curl --command bash
```

- The new-CLI form requires the `nix` binary with `nix-command` and `flakes` experimental features enabled. `nixpkgs#...` refs float with the flake registry, so pin when reproducibility matters: `#!nix shell github:NixOS/nixpkgs/<rev>#jq --command bash`. `--override-input` does not change a `nixpkgs#` reference. Pin the `nix-shell` form with `-I nixpkgs=https://github.com/NixOS/nixpkgs/archive/<rev>.tar.gz`. Other interpreters also work (`-i python3 -p python3`).
- Multi-line `#!` lines each need the `#!nix-shell`/`#!nix` prefix.

`writeShellApplication` for packaged scripts ([manual](https://nixos.org/manual/nixpkgs/stable/#trivial-builder-writeShellApplication)): runs shellcheck and `bash -n` at build time, sets `errexit`/`nounset`/`pipefail` by default (override via `bashOptions`, set to `[ ]` to disable all), and wires runtime PATH to the `runtimeInputs` plus the inherited `$PATH` (drop that with `inheritPath = false;`):

```nix
pkgs.writeShellApplication {
  name = "deploy-docs";
  runtimeInputs = [ pkgs.rsync pkgs.openssh ];
  text = ''
    rsync -a ./site/ "<host>:/var/www/"
  '';
}
```

- `runtimeEnv` sets runtime env vars; `derivationArgs` passes extra mkDerivation attrs; `excludeShellChecks = [ "SC2016" ];` silences specific shellcheck rules. `meta` is supported, so `mainProgram` works with `lib.getExe`. Prefer this over `writeShellScriptBin` whenever the script has external command dependencies, so closure size and PATH correctness are guaranteed.

## Formatting: treefmt-nix and nixfmt state

- Current nixfmt naming in nixpkgs (26.11): `pkgs.nixfmt` IS the RFC-style formatter (the old `nixfmt-rfc-style` is a deprecated alias for it); `nixfmt-classic` was removed entirely (throw alias since 2026-07). `pkgs.nixfmt-tree` is `nixfmt` wrapped with treefmt so `nix fmt` formats whole trees ([nixpkgs aliases](https://github.com/NixOS/nixpkgs/blob/master/pkgs/top-level/aliases.nix)). nixfmt also has a `--mergetool` mode for resolving git merge conflicts in formatted files.
- Set `formatter.<system> = pkgs.nixfmt-tree;` in flakes; `nix fmt` then formats the repo. Bare `pkgs.nixfmt` only formats files given as arguments.
- [treefmt-nix](https://github.com/numtide/treefmt-nix) for multi-language formatting; typical flake-parts wiring (`inputs.treefmt-nix.url = "github:numtide/treefmt-nix";`):

```nix
# inside flake-parts module
imports = [ inputs.treefmt-nix.flakeModule ];
perSystem = { pkgs, ... }: {
  treefmt = {
    projectRootFile = "flake.nix";
    programs.nixfmt.enable = true;
    programs.rustfmt.enable = true;
    programs.prettier.enable = true;
  };
};
```

  This sets `formatter` and adds a `checks` entry that fails CI on unformatted code. `inputs.treefmt-nix.flakeModule` is the module attribute (singular, NOT `flakeModules.default`). Without flake-parts use `treefmt-nix.lib.evalModule pkgs { ... }` then `.config.build.wrapper` / `.config.build.check`.

## Linters: statix, deadnix

- `pkgs.statix`: lints antipatterns (`statix check`, `statix fix`); `pkgs.deadnix`: finds unused bindings (`deadnix --edit`, useful flags `--no-underscore`, `--fail`, `--output-format json`, `--exclude`). Add them to a dev shell or run them as flake checks:

```nix
checks.statix = pkgs.runCommand "statix" { nativeBuildInputs = [ pkgs.statix ]; } ''
  cd ${self}
  statix check .
  touch $out
'';
```

## git-hooks.nix

[git-hooks.nix](https://github.com/cachix/git-hooks.nix) (formerly pre-commit-hooks.nix, actively maintained by cachix) generates git pre-commit hooks from Nix. [prek](https://github.com/j178/prek) is the default hook runner. In the flake-parts module, set `pre-commit.settings.package = pkgs.pre-commit;` to use upstream pre-commit. Integrates with flake-parts via `inputs.git-hooks.flakeModule` (the input name is what matters; `git-hooks-nix` is a common choice):

```nix
perSystem = { config, pkgs, ... }: {
  pre-commit = {
    check.enable = true; # adds a flake check
    settings.hooks = {
      nixfmt.enable = true;
      statix.enable = true;
      deadnix.enable = true;
    };
  };
  devShells.default = pkgs.mkShell {
    inputsFrom = [ config.pre-commit.devShell ];
  };
};
```

- `config.pre-commit.devShell` is the ready-made shell with hooks and tools wired; alternatively use `config.pre-commit.installationScript` in your own `shellHook` (both options exist in the flake-parts module).
- Without flake-parts, the canonical pattern inherits from the check: `inherit (self.checks.${system}.pre-commit-check) shellHook enabledPackages;` then `pkgs.mkShell { inherit shellHook; buildInputs = enabledPackages; };` ([README](https://github.com/cachix/git-hooks.nix)).
- `pre-commit.formatter` is auto-wired so `nix fmt` runs the hooks over the tree (exclude a hook with `hooks.<name>.formatter = false;`); useful because `nix flake check` runs sandboxed and cannot fix files, so use `nix fmt` to apply fixes.
- Gitignore `/.pre-commit-config.yaml`: it is generated. Hook settings worth knowing: `hooks.nixfmt.settings.width`/`.indent`; deadnix `edit`/`exclude`/`hidden`/`noLambdaArg`/`noUnderscore`; statix `ignore`/`format`/`unrestricted`.

## GitHub Actions CI

Current maintained pieces (verified December 2026 against upstream repos):

- Install Nix: `cachix/install-nix-action@v32` (latest major tag v32, composite action running the upstream `install-nix.sh`, installs vanilla Nix, fast). Inputs beyond the documented `github_access_token` (pass it: unauthenticated GitHub tarball fetches hit the 60/h API cap): `extra_nix_config`, `nix_path`, `enable_kvm` (default true since v31), `set_as_trusted_user` (default true) ([action.yml](https://github.com/cachix/install-nix-action/blob/master/action.yml)). Or `DeterminateSystems/nix-installer-action@main` (major release tags up to v23 for pinning): installs Determinate Nix by default (`determinate` input default true; set `determinate: false` for upstream Nix), enables flakes, `kvm` default true, and `github-token` defaults to `${{ github.token }}` so rate limits are handled WITHOUT extra wiring, unlike install-nix-action.
- Cache: `DeterminateSystems/magic-nix-cache-action@main` (latest major tag v15) uses the GitHub Actions cache as a free binary cache; add it right after the install step. It works without any FlakeHub account or secrets, ONLY inside CI (the cache is not publicly available, so no sharing with local machines). Note `use-flakehub` defaults to opportunistic: set `use-flakehub: disabled` if you never want the paid FlakeHub Cache ([action.yml](https://github.com/DeterminateSystems/magic-nix-cache-action/blob/main/action.yml)).
- Alternative: `cachix/cachix-action@v18` with a Cachix cache for binaries shareable outside CI (needs `CACHIX_AUTH_TOKEN` or a signing key for pushes). Inputs are camelCase (`name`, `authToken`, `signingKey`, `skipPush`, `pushFilter`); `useDaemon` now defaults to true, pushing store paths via post-build hooks as they are built ([action.yml](https://github.com/cachix/cachix-action/blob/master/action.yml)).

Typical workflow:

```yaml
name: ci
on: [push, pull_request]
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: cachix/install-nix-action@v32
        with:
          github_access_token: ${{ secrets.GITHUB_TOKEN }}
      - uses: DeterminateSystems/magic-nix-cache-action@main
      - run: nix flake check --print-out-paths
```

- KVM is available on GitHub-hosted Linux runners (both installer actions enable it in Nix by default), so `nix flake check` can run NixOS VM tests there without extra setup.

## Per-language shell notes

Python:

- Never pip-install into the Nix python; create a venv INSIDE the project: `python -m venv .venv && source .venv/bin/activate` in shellHook or manually, then `pip install`/`uv pip install` works because venv pips write to `.venv`.
- Prefer `pkgs.uv` for speed; `uv venv` + `uv pip install -r requirements.txt`. Wheels linking native libs often need the `LD_LIBRARY_PATH` pattern above (`stdenv.cc.cc.lib`, `zlib`).
- For fully declarative setups use `python3.withPackages (ps: [ ps.numpy ])` and per-language builders (see `language-builders.md`); but withPackages environments cannot be pip-extended.

Rust:

```nix
pkgs.mkShell {
  packages = [ pkgs.rustc pkgs.cargo pkgs.rustfmt pkgs.clippy ];
  env.RUST_SRC_PATH = "${pkgs.rustPlatform.rustLibSrc}";
}
```

- For pinned toolchains use fenix or rust-overlay inputs rather than nixpkgs versions. Crates needing openssl/sqlite: add `pkgs.openssl` + `pkgs.pkg-config` to the shell, rust-openssl picks it up via pkg-config.

Node:

- `packages = [ pkgs.nodejs_24 ];` (the `pkgs.nodejs` default is also 24 in 26.11; the nodejs attr is a symlink join over `nodejs-slim`, use slim when you do not need npm); plain `npm install` in the project works. node-gyp native builds need `python3` and the compiler toolchain present (default mkShell has cc; mkShellNoCC does not). pnpm/yarn: corepack IS bundled in nixpkgs nodejs builds for versions below 25 (`bundlesCorepack = !versionAtLeast version "25.0.0"`); for nodejs 25+ or standalone use add `pkgs.corepack_24` or the package managers directly.

## Editor language servers: nixd and nil

Two maintained Nix language servers, both packaged in nixpkgs (`pkgs.nixd`, `pkgs.nil`); drop them into devShells and point the editor at them. Configuration goes through LSP `workspace/configuration`, NOT files:

- nixd ([configuration docs](https://github.com/nix-community/nixd/blob/main/nixd/docs/configuration.md)): all keys under `"nixd"`. Legacy `.nixd.json` files are no longer read at all. Keys: `nixpkgs.expr` (default `import <nixpkgs> { }`), `formatting.command` (e.g. `[ "nixfmt" ]`), `options.nixos.expr` (conventional: `(builtins.getFlake (builtins.toString ./.)).nixosConfigurations.<name>.options`), `options.home-manager.expr`, `diagnostic.suppress` (list of diagnostic ids).
- nil ([configuration docs](https://github.com/oxalica/nil/blob/main/docs/configuration.md)): all keys under `"nil"`. Keys: `formatting.command` (array, stdin/stdout), `diagnostics.ignored`, `diagnostics.excludedFiles`, `nix.binary` (default `nix`), `nix.maxMemoryMB` (default 2560), `nix.flake.autoArchive` (default null meaning ask), `nix.flake.autoEvalInputs` (default false), `nix.flake.nixpkgsInputName` (default `nixpkgs`).
- For flake projects, point nixd's `nixpkgs.expr` at the flake input (`import (builtins.getFlake (builtins.toString ./.)).inputs.nixpkgs { }`) or set `nix.nixPath = [ "nixpkgs=${inputs.nixpkgs}" ];` in the system configuration so channels-era lookups resolve to the same pin.

Related: `flakes.md` for devShell output schema, `language-builders.md` for packaging language deps, `packaging.md` for stdenv phases referenced above.
