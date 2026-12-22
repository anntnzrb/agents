# Nix ecosystem tools

Read this file before you add a third-party Nix tool or flake input, or when a project already uses one.

## Contents

- Selection rules
- Do not choose for new work
- Project structure and pinning
- Language packaging
- Development environments
- Deployment and machine setup
- Building, inspecting, and testing
- Binary caches
- Editor support

## Selection rules

- Start with Nixpkgs, NixOS, and the Nix CLI. Add a tool only when it removes work that the task has now.
- Keep the tool that a project already uses, unless it is in the next section and the task includes a migration.
- Most tools in this file are packaged in Nixpkgs. Run one without an install through `nix run nixpkgs#<name> -- <args>`. `comin` and `bun2nix` are not packaged in 26.11.
- Add `inputs.<name>.inputs.nixpkgs.follows = "nixpkgs"` to avoid a second nixpkgs. Skip `follows` when the upstream documentation asks for it, because the tool's binary cache then misses. Determinate Nix is one such case ([README](https://github.com/DeterminateSystems/determinate)).
- Read the tool's own source at the locked revision for option names: `nix flake metadata --json` gives the revision, and `nix flake prefetch --json <ref>` gives a local path.

## Do not choose for new work

| Tool | State | Use instead |
| --- | --- | --- |
| `nixos-generators` | [Deprecated by its maintainers](https://github.com/nix-community/nixos-generators). Most formats moved into NixOS 25.05 | `nixos-rebuild build-image`, see `cross-images.md` |
| `poetry2nix` | [Unmaintained](https://github.com/nix-community/poetry2nix) | `uv2nix`, or `buildPythonPackage` |
| `node2nix`, `nodePackages` | Removed from Nixpkgs in 26.05 | `buildNpmPackage`, or the pnpm and yarn hooks |
| `nixfmt-rfc-style`, `nixfmt-classic` | The first is an alias of `nixfmt`. The second is removed | `nixfmt`, or `nixfmt-tree` for a whole tree |
| `niv` | `npins` imports its pins with `npins import-niv` | `npins` |
| `flake-utils` | It still works, but it adds an input for a short function | `lib.genAttrs`, or flake-parts |
| `edolstra/flake-compat` | [Moved](https://github.com/NixOS/flake-compat) | `NixOS/flake-compat` |

## Project structure and pinning

| Tool | Choose it when |
| --- | --- |
| [flake-parts](https://flake.parts/) | A flake has several output types or needs reusable modules. See `flakes.md` |
| [blueprint](https://github.com/numtide/blueprint) | The project prefers a fixed folder layout to explicit wiring |
| [npins](https://github.com/andir/npins) | The project pins dependencies without flakes. Run `npins upgrade` after a CLI update that changes the pin format |
| [nix-systems](https://github.com/nix-systems/default) | A flake lets its consumers override the system list. The default list no longer has `x86_64-darwin` |
| [flake-compat](https://github.com/NixOS/flake-compat) | Users without flakes need `default.nix` or `shell.nix` from an existing flake |

## Language packaging

Use the Nixpkgs builders in `language-builders.md` first. They are the only accepted choice inside Nixpkgs.

| Tool | Choose it when |
| --- | --- |
| [crane](https://github.com/ipetkov/crane) | CI builds, lints, and tests one Rust workspace and must reuse its compiled dependencies |
| [fenix](https://github.com/nix-community/fenix) | A Rust project needs nightly or `rust-analyzer` nightly. Pure evaluation needs a `sha256` for `fromToolchainFile` |
| [rust-overlay](https://github.com/oxalica/rust-overlay) | A Rust project needs an exact toolchain without a manifest hash. Use `selectLatestNightlyWith`, because the newest nightly can lack components |
| [uv2nix](https://github.com/pyproject-nix/uv2nix) | A Python workspace has `uv.lock`. Compose the `build-system-pkgs` overlay before the workspace overlay, because uv does not lock build systems |
| [bun2nix](https://github.com/nix-community/bun2nix) | A Bun project is packaged outside Nixpkgs. Version 2 removed the version 1 functions, so pin a release tag |
| [gomod2nix](https://github.com/nix-community/gomod2nix) | A Go project needs per-module caching and accepts a generated `gomod2nix.toml` |

## Development environments

| Tool | Choose it when |
| --- | --- |
| `mkShell` with [nix-direnv](https://github.com/nix-community/nix-direnv) | The project needs tools and variables. This is the default |
| [devenv](https://github.com/cachix/devenv) | The project also needs declared services, processes, and tasks, and accepts a separate CLI |
| [process-compose-flake](https://github.com/Platonic-Systems/process-compose-flake) with [services-flake](https://github.com/juspay/services-flake) | A flake-parts project needs local databases or other services without containers |
| [treefmt-nix](https://github.com/numtide/treefmt-nix) | One `nix fmt` must format several languages |
| [git-hooks.nix](https://github.com/cachix/git-hooks.nix) | Checks must run at commit time and in `nix flake check` |

## Deployment and machine setup

`deployment-secrets.md` has the procedures.

| Tool | Choose it when |
| --- | --- |
| `nixos-rebuild --target-host` | You manage a few hosts and need no extra tool |
| [deploy-rs](https://github.com/serokell/deploy-rs) | A failed connection after activation must roll back automatically |
| [colmena](https://github.com/zhaofengli/colmena) | You deploy a fleet in parallel and select hosts by tag. The flake output is `colmenaHive` |
| [comin](https://github.com/nlewo/comin) | Hosts must pull their configuration from Git because nothing can reach them over SSH |
| [nixos-anywhere](https://github.com/nix-community/nixos-anywhere) with [disko](https://github.com/nix-community/disko) | You install NixOS on a remote machine. Both can erase disks |
| `hardware.facter` | A hardware report should replace `hardware-configuration.nix`. The module is in Nixpkgs, and [nixos-facter](https://github.com/nix-community/nixos-facter) creates the report |
| [nixos-hardware](https://github.com/NixOS/nixos-hardware) | The machine model has a module. Check the exact name in its `flake.nix` |
| [lanzaboote](https://github.com/nix-community/lanzaboote) | A NixOS machine needs Secure Boot. It replaces the systemd-boot module |
| [preservation](https://github.com/nix-community/preservation) | A machine with a temporary root has no interpreter at activation. The options differ from impermanence |
| [impermanence](https://github.com/nix-community/impermanence) | A machine with a temporary root uses standard activation scripts, or also persists Home Manager paths |
| [NixOS-WSL](https://github.com/nix-community/NixOS-WSL) | NixOS runs under WSL. Import `nixosModules.default`, then set `wsl.enable` and `wsl.defaultUser` |
| [nix-homebrew](https://github.com/zhaofengli/nix-homebrew) | nix-darwin must also install Homebrew itself and pin its taps |

## Building, inspecting, and testing

| Need | Command |
| --- | --- |
| Compare two system closures | `dix diff <old> <new>`. Add `--exit-code` in scripts. `nix store diff-closures` needs no extra tool |
| Find why two derivations differ | `nix-diff --json --skip-already-compared <a.drv> <b.drv>` |
| Print a dependency graph | `nix-tree --dot <path>`. Without `--dot` the tool is interactive |
| Build all checks in CI, without rebuilding cached ones | `nix-fast-build --skip-cached --no-nom --flake '.#checks.<system>'` |
| Evaluate many attributes to JSON lines | `nix-eval-jobs --flake '.#checks'` |
| Unit-test expressions, including expected errors | `nix-unit --flake '.#<tests>'`. See `testing.md` |
| Compute a fetcher hash | `nurl -H <url> <rev>` |
| Generate a package skeleton without prompts | `nix-init --headless --url <url>` |
| Update a version and its hashes | `nix-update --flake <attr>`, with `--version=branch` for the newest commit |
| Review the packages that a nixpkgs change affects | `nixpkgs-review wip --no-shell --print-result` |
| Find the package that has a file | `nix-locate <path>` |
| Run a program once by its command name | `, <command>` from comma |

- `nix-locate` and comma need a file database. Generate it with `nix-index`, or import the prebuilt one from [nix-index-database](https://github.com/nix-community/nix-index-database). With that module, enable comma through `programs.nix-index-database.comma.enable`; the plain package does not find the database.
- [nh](https://github.com/nix-community/nh) reimplements the NixOS, Home Manager, and nix-darwin rebuild commands. `nh os build` is safe. `nh os switch`, `boot`, and `test`, and every `nh clean` command change the machine.

## Binary caches

| Option | Choose it when |
| --- | --- |
| [Cachix](https://www.cachix.org/) | You want a hosted cache. `cachix/cachix-action` integrates it with GitHub Actions |
| [harmonia](https://github.com/nix-community/harmonia) | One machine serves its own store. NixOS has `services.harmonia.cache.enable` and `services.harmonia.cache.signKeyPaths` |
| [attic](https://github.com/zhaofengli/attic) | A team needs a multi-tenant cache on object storage. NixOS has `services.atticd`. Its README calls it an early prototype |

Clients need the substituter URL and its public key. See `cli-store.md` for the trust rules.

## Editor support

- [nixd](https://github.com/nix-community/nixd) evaluates the project, so it can complete NixOS and Home Manager options. Configure `nixpkgs.expr` and `options.<name>.expr` in the editor's `nixd` settings. It no longer reads `.nixd.json`.
- [nil](https://github.com/oxalica/nil) analyzes files with little evaluation. Choose it when nixd is too slow for the project.
- Both take a formatter through `formatting.command`, for example `[ "nixfmt" ]`.
