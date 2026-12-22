---
name: nix
description: "Use when writing or debugging Nix flakes, derivations, nixpkgs packages, devShells, NixOS, nix-darwin, or Home Manager, not for Clan deployment."
license: AGPL-3.0-or-later
metadata:
  author: anntnzrb

---

# Nix

Nix APIs change every six months, and remembered details are often stale. Take each option, builder argument, and hash rule from the revision that the project pins, then prove the result with an evaluation or a build.

Clan inventory, services, vars, and deployment belong to the matching `nix-clan-*` skill.

## Version baseline

These facts were checked on 2026-12-22. Recheck them in `references/sources.md` when the date matters.

- NixOS and Nixpkgs 26.11 is the stable release, supported until 2027-06-30. Release 26.05 reaches end of life on 2026-12-31. Unstable is 27.05pre.
- Nixpkgs 26.11 ships Nix 2.35 by default. Nix 2.36 is the latest release.
- The project's lock file and `nix --version` override this baseline.

## Workflow

1. **Identify the project.** Read `flake.nix` and `flake.lock`, or `npins/`, `default.nix`, `shell.nix`, `system.nix`, or `configuration.nix`. Note the pinned nixpkgs, the systems, the framework (such as flake-parts), and the formatter. Follow the existing structure.
2. **Read the matching reference** from the table below.
3. **Look up exact names in the pinned source.** Use the commands in `references/sources.md`. Web search indexes show current channels, not the project's pin.
4. **Make the smallest change.** Add an overlay, module, input, or helper library only when the task needs it.
5. **Verify** with the narrowest check below that observes the requested behavior.

## Verification

| Change | Check |
| --- | --- |
| Any expression | `nix eval .#<attr>`, or `nix-instantiate --eval --strict -A <attr>` without flakes |
| Package | `nix build .#<name> -L --no-link --print-out-paths`, then run the built program |
| Dev shell | `nix develop -c <command>` |
| NixOS configuration | `nixos-rebuild build --flake .#<host>`, or `nix build .#nixosConfigurations.<host>.config.system.build.toplevel --no-link` |
| nix-darwin configuration | `nix build .#darwinConfigurations.<host>.system --no-link` |
| Home Manager configuration | `nix build .#homeConfigurations.<name>.activationPackage --no-link` |
| Service behavior | A NixOS VM test, see `references/testing.md` |
| Whole flake | `nix flake check -L`. Add `--all-systems` only when builders for those systems exist |

Report the command and its result. Evaluation success does not prove that a package builds, and a build does not prove that a service starts.

## Rules that prevent common failures

- New files are invisible to a Git flake until Git tracks them. Run `git add -N <file>` before evaluating.
- NEVER put a secret in a Nix expression, a flake source tree, or `builtins.readFile`. The store is world-readable. Use a runtime path from sops-nix, agenix, or systemd credentials.
- Obtain a hash by setting `lib.fakeHash`, building, and copying the `got:` value. After you change a `version`, reset every dependent hash too. A stale fixed-output hash can silently reuse the old source.
- NEVER raise `system.stateVersion` or `home.stateVersion` as part of an upgrade. It selects data formats and defaults for existing state.
- In overlays, take dependencies from `final` and the package being changed from `prev`.
- In modules, guard configuration with `lib.mkIf`, not `if`, when the condition reads `config`. NEVER make `imports` depend on `config` or `pkgs`; pass `specialArgs`.
- Prefer `finalAttrs` to `rec` in derivations, and `inherit (lib) ...` or qualified names to a top-level `with`.
- Use `substituteInPlace --replace-fail`. It stops the build when the pattern no longer matches.
- Call `runHook preX` and `runHook postX` in every phase you override.
- Set `meta.mainProgram` when a package has a main executable. From 27.05, `lib.getExe` fails without it.
- Prefer a `programs.<name>` or `services.<name>` module to a bare package plus handwritten configuration when the module exists.
- Fix the cause of a failure. Do not reach for `--impure`, `sandbox = false`, `doCheck = false`, `allowBroken`, or `mkForce` to silence an error. When one is necessary, keep it narrow and state the reason.

## Actions that need the user's request

Evaluation and builds are safe. The following actions change a machine, a lock file, or shared state. Run them only when the task asks for them:

- `nixos-rebuild switch`, `boot`, or `test`; `darwin-rebuild switch`; `home-manager switch`; and remote deployment
- Garbage collection, generation deletion, and profile changes
- `nix flake update`. To change one input, name it: `nix flake update <input>`

## Required follow-up reads

|Need|Read|When|
|---|---|---|
|Repository routing, Context7 queries, topic mapping|`reference.md`|Before selecting documentation sources|
