Maintainer procedure, not loaded by SKILL.md. Run it when NixOS publishes a release (May and November), when nixpkgs changes its default Nix version, or when an agent reports a stale fact.

# Refresh the Nix skill

The facts were observed on 2026-12-22 with nixpkgs `199870cd20d6` (27.05pre), the `nixos-26.11` branch at `1fbe61b5b277`, the Nix 2.36.1 source, and an installed Nix 2.34.9.

1. Read the new release notes in full: `doc/release-notes/` and `nixos/doc/manual/release-notes/` in nixpkgs, `doc/manual/source/release-notes/` in Nix, and the release notes of Home Manager and nix-darwin.
2. Update the facts below, then search `references/` for the old release numbers.
   Compare the release notes on the release branch with the copy on master. Master can list changes that the branch never received.
3. Evaluate every complete example against the new stable branch and unstable. Build the VM test in `references/testing.md`; evaluation alone does not show that a test passes.
4. Run the checks in `docs/skills.md`.

| Fact | Used in | Verify with |
| --- | --- | --- |
| Channel status query | `references/sources.md` | Run it. It must list one `stable` NixOS release |
| Paths in the map of live rules | `references/nixpkgs-contributing.md` | Open each path on nixpkgs `master`. Never copy a rule from those files into the skill |
| Default Nix version | `references/cli-store.md` | `nix eval --raw 'github:NixOS/nixpkgs/nixos-<release>#nix.version'` |
| Builder defaults for `__structuredAttrs` and `strictDeps` | `references/packaging.md`, `references/language-builders.md` | Builder source under `pkgs/` and the Nixpkgs release notes |
| `x86_64-darwin` support | `references/flakes.md`, `references/cross-images.md`, `references/home-manager-darwin.md` | Nixpkgs release notes |
| `lib.getExe` requires `meta.mainProgram` from 27.05 | `SKILL.md`, `references/packaging.md`, `references/language.md` | `lib/meta.nix` |
| Release branches of Home Manager and nix-darwin | `references/home-manager-darwin.md` | `git ls-remote --heads <repository>` |
| CI action versions | `references/dev-shells.md` | Latest release of each action |
| Status of third-party tools, and which ones are packaged | `references/ecosystem.md` | README of each repository, and `nix eval --raw 'github:NixOS/nixpkgs/nixos-<release>#<name>.version'` |
| Context7 library IDs | `references/sources.md` | `resolve-library-id` through the `context7` skill |
