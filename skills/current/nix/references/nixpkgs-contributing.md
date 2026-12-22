# Contributing to Nixpkgs

Read when adding, updating, or removing a package or module in Nixpkgs, or preparing a PR that CI and reviewers will accept.

## Contents

- Repository layout and `pkgs/by-name` rules
- Package expression conventions
- Scaffolding and version bumps
- Review with nixpkgs-review
- Branch choice and staging flow
- Commit and PR conventions
- Formatting and CI checks
- Maintainers and the merge bot
- Release notes, removals, security, AI policy

## Repository layout and `pkgs/by-name` rules

- New top-level packages go into `pkgs/by-name/<prefix>/<name>/package.nix`, where `<prefix>` is the lowercase first two letters of the attribute name. No entry in `pkgs/top-level/all-packages.nix` is needed; the directory is auto-discovered ([pkgs/by-name README](https://github.com/NixOS/nixpkgs/blob/master/pkgs/by-name/README.md)).
- `package.nix` MUST be a function taking its dependencies as named arguments (`{ lib, stdenv, ... }`) and returning a derivation. Files outside the package directory cannot be referenced; keep supporting files inside the package directory.
- Limits: only packages called with `pkgs.callPackage` (not e.g. `python3Packages.callPackage`), only top-level attributes. Non-conforming packages use the category hierarchy (`pkgs/<category>/...`) plus `all-packages.nix` ([limitations](https://github.com/NixOS/nixpkgs/blob/master/pkgs/by-name/README.md#limitations)).
- When a dependency version differs from the default (`libbar_2` instead of `libbar`), use the versioned name as the argument name rather than overriding in `all-packages.nix`; it makes the requirement part of the package interface.
- Validate locally before pushing: `./ci/nixpkgs-vet.sh master` runs the same `nixpkgs-vet` checks CI uses ([ci/README](https://github.com/NixOS/nixpkgs/blob/master/ci/README.md)).

## Package expression conventions

From [pkgs/README](https://github.com/NixOS/nixpkgs/blob/master/pkgs/README.md):

- `pname` matches the upstream name and must not contain uppercase letters. Attribute names are valid Nix identifiers; digit-leading names get an underscore prefix (`0ad` -> `_0ad`). Keep hyphens, do not convert them to snake or camel case.
- `version` MUST start with a digit (needed for `nix-env` name parsing). Untagged commits use `<prev-version>-unstable-YYYY-MM-DD` or `0-unstable-YYYY-MM-DD` when there is no preceding release ([versioning](https://github.com/NixOS/nixpkgs/blob/master/pkgs/README.md#versioning)). `fetchFromGitHub` rev can then be a commit hash.
- `meta` goes last in the derivation. `meta.description`: one sentence, capitalized, no leading article, no package name, no trailing period or punctuation. `meta.license` must be set and match upstream. `meta.maintainers` must be set for new packages. `meta.mainProgram` is required when one obvious executable exists in `$out/bin` (or `$bin/bin`), as a hardcoded string, never `pname`; omit it when there is no single main executable.
- `meta.sourceProvenance = [ lib.sourceTypes.binaryNativeCode ]` when repackaging binaries; it must be set whenever the package is not built from source.
- Conditional dependencies: `buildInputs = lib.optional cond pkg`, never `if cond then [ pkg ] else null`.
- Import-from-derivation is banned in nixpkgs; commit generated files instead ([pkgs README IFD](https://github.com/NixOS/nixpkgs/blob/master/pkgs/README.md#import-from-derivation)).
- Package internal tests go in `passthru.tests`; run them with `nix-build -A <pkg>.passthru.tests`. New NixOS modules should also link their VM test into the package's `passthru.tests`.

## Scaffolding and version bumps

- `nix-init` (package `nix-init` in nixpkgs, or `nix run github:nix-community/nix-init`) interactively generates a `package.nix` skeleton from a URL, with correct fetcher and hash. Language-specific generators within it cover common ecosystems.
- `nurl <url> <rev>` computes a hash for a fetcher invocation quickly, useful for manual bumps.
- Manual bump procedure: edit `version`, set hash to `lib.fakeHash`, build, copy the `got:` hash from the mismatch error.
- Automated bump: `nix-update <attr>` (package `nix-update`) edits the version and hashes in place. Flags: `--version branch` (or `branch=<name>`) updates to the latest commit of a branch, `--version-regex` filters tags, `--commit` creates the commit. Run from the nixpkgs checkout root.
- Per-package automation: `passthru.updateScript = nix-update-script { };` (optionally `extraArgs`, `attrPath`) so the `@r-ryantm` bot keeps the package updated automatically. Alternatives: `gitUpdater`, `unstableGitUpdater` (for `-unstable-` versions), `directoryListingUpdater`, or a custom script/attrset as documented in [pkgs README automatic updates](https://github.com/NixOS/nixpkgs/blob/master/pkgs/README.md#automatic-package-updates). Update scripts that declare the `commit` supported feature print a documented JSON object per updated attribute; `update.nix --argstr commit true` then creates one Git commit per object.

## Review with nixpkgs-review

- Build a PR and everything that depends on changed packages: `nixpkgs-review pr <N>` (e.g. via `nix run nixpkgs#nixpkgs-review -- pr <N>` or `nix-shell -p nixpkgs-review --run "nixpkgs-review pr <N>"`).
- `nixpkgs-review wip` reviews uncommitted changes (`--staged` restricts to staged ones); `nixpkgs-review rev HEAD` the last commit.
- After the run it drops you in a shell with the built packages on PATH; `nixpkgs-review` prints a per-package result list you paste into the PR review. It reuses ofborg evaluation results to skip local evaluation when available, falling back to local evaluation otherwise ([README](https://github.com/Mic92/nixpkgs-review)).

## Branch choice and staging flow

Decision order, from [CONTRIBUTING.md](https://github.com/NixOS/nixpkgs/blob/master/CONTRIBUTING.md):

- Default: `master`.
- Mass rebuild: CI assigns `rebuild` labels automatically. As a rule of thumb, at 500+ rebuilds consider `staging`; at 1000+ the PR is a mass rebuild and MUST target `staging` instead of `master` ([CONTRIBUTING.md](https://github.com/NixOS/nixpkgs/blob/master/CONTRIBUTING.md#changes-causing-mass-rebuilds)). Release-branch mass rebuilds go to `staging-YY.MM`. Linux kernel updates are an exception: they go to `staging-nixos`.
- Changes rebuilding all NixOS tests (label `10.rebuild-nixos-tests`) and Linux kernel updates: `staging-nixos`, which is merged into `master` roughly weekly, typically when mainline kernel updates or critical security fixes land.
- Flow: `staging` is manually merged into `staging-next` (Hydra-built), `staging-next` is manually merged into `master` via PR once regressions are ruled out. Automated merges run continuously in the other direction: `master` into `staging-next`, and `staging-next` into `staging` ([branch overview](https://github.com/NixOS/nixpkgs/blob/master/CONTRIBUTING.md#staging)).
- Backports: acceptable changes are new packages/modules, security fixes, patch versions with fixes, and minor versions without breaking changes; breaking major updates only for security-critical applications (firefox, chromium) and clients that fail without updates (spotify, steam, discord) ([acceptable for releases](https://github.com/NixOS/nixpkgs/blob/master/CONTRIBUTING.md#changes-acceptable-for-releases)). A maintainer adds the `backport release-YY.MM` label, which opens the backport PR automatically. Manual backports: cherry-pick with `git cherry-pick -x` (or `-xe` with a reason), base branch `release-YY.MM`. NEVER use `nixos-YY.MM` as a base; it is the tested channel pointer. Oldest supported release: `nix-instantiate --eval -A lib.trivial.oldestSupportedRelease`.
- Rebasing a PR from `master` to `staging`: `git rebase --onto upstream/staging... upstream/master` (rebases onto the merge base to avoid mass local rebuilds), force-push, edit the PR base on GitHub, then final `git rebase upstream/staging` if conflicts require it.

## Commit and PR conventions

- Package commits: `<attr>: <old> -> <new>`, `<attr>: init at <version>`, `<attr>: fix build`, etc. Body links release notes/changelog. Example: `firefox: 54.0.1 -> 55.0`. For multi-version package sets use the unversioned attribute (`python3Packages.requests`), braces for several: `python3Packages.{numpy,scipy}: fix build`. The prefix drives CI auto-builds, so it is functional, not cosmetic.
- Module commits: `nixos/<module>: <what>` e.g. `nixos/nginx: refactor config generation`.
- Maintainer commits: `maintainers: add <handle>` as a separate commit, ordered before the commits that use it.
- One logical change per commit; squash fixups; no trailing period in the summary line.
- PR title starting with `WIP:` or containing `[WIP]` suppresses automatic builds; marking a PR as draft does NOT prevent automatic builds ([pkgs README](https://github.com/NixOS/nixpkgs/blob/master/pkgs/README.md#commit-conventions)). Test with sandboxing enabled (`sandbox = true` in `/etc/nix/nix.conf`, default on Linux, off on other platforms).
- PR template checkboxes: tick only what you actually did; inapplicable entries may be removed. Neither is a merge requirement.

## Formatting and CI checks

- CI enforces the official `nixfmt` (RFC-style) formatter on all Nix files via `.github/workflows/lint.yml`. Run `nix fmt`, `nix develop --command treefmt`, or `nix-shell --run treefmt` from the repo root. The treefmt configuration lives in `ci/treefmt.nix`.
- `nixpkgs-vet` validates the `pkgs/by-name` structure in CI; locally `./ci/nixpkgs-vet.sh master`.
- `ofborg` builds changed packages and runs NixOS tests; it still exists and its results appear on the PR, but it is not a required status check. The required checks are the `PR / ...` GitHub Actions jobs ([CONTRIBUTING.md merge section](https://github.com/NixOS/nixpkgs/blob/master/CONTRIBUTING.md#how-to-merge-pull-requests)).

## Maintainers and the merge bot

- Adding yourself as maintainer: edit `maintainers/maintainer-list.nix` in a commit `maintainers: add <handle>`, then reference `lib.maintainers.<handle>` in `meta.maintainers`. After merge you are invited to the `NixOS/nixpkgs-maintainers` team (invite valid one week, arrives by email).
- Merge bot: comment `@NixOS/nixpkgs-merge-bot merge` on a PR. Constraints ([ci/README merge-bot](https://github.com/NixOS/nixpkgs/blob/master/ci/README.md#nixpkgs-merge-bot)): the PR targets a development branch, touches only `pkgs/by-name` packages, is not a draft, is opened by a committer or `@r-ryantm` or backported via label or approved by a committer, you are in the `nixpkgs-maintainers` team and a maintainer of all touched packages, and no committer has an outstanding "changes requested" review. If CI is green the bot adds the PR to the merge queue; if pending it enables auto-merge; if CI already failed, fix it and comment again.
- Branch classes for CI: `master`/`release-*` are primary development branches (PRs required), `staging-*`/`haskell-updates` secondary, `backport-*`/`wip-*`/`revert-*` short-lived work branches, `nixos-*`/`nixpkgs-*` are channel branches that never receive PRs.

## Release notes, modules, removals, security, AI policy

- Release notes: breaking/significant package changes go into `doc/release-notes/rl-<next>.section.md`; NixOS module additions/removals and breaking module changes go into `nixos/doc/manual/release-notes/rl-<next>.section.md`. Package removals do NOT get release notes; they get a throwing alias instead.
- New NixOS module: add the module file under `nixos/modules/`, register it in `nixos/modules/module-list.nix`, add a VM test in `nixos/tests/` registered in `nixos/tests/all-tests.nix`, wire the test into the package's `passthru.tests`. Removed options use `mkRemovedOptionModule`, renames `mkRenamedOptionModuleWith`; details in `modules.md` and `testing.md`.
- Removing a package: delete its directory, remove from `all-packages.nix` if present, add a throwing alias in `pkgs/top-level/aliases.nix` explaining why and when (`pkgname = throw "'pkgname' was removed because ..."; # added YYYY-MM-DD`), verify with `nix-env -qaP -f . --show-trace`. Commit message `<pkg>: remove` with the reason and upstream reference.
- Security fixes: acceptable for backport at any severity. Security-critical fast-moving packages such as Chrome or Firefox and their forks must have at least one committer among the maintainers ([pkgs README](https://github.com/NixOS/nixpkgs/blob/master/pkgs/README.md)).
- AI/automation policy ([full text](https://github.com/NixOS/nixpkgs/blob/master/CONTRIBUTING.md#automationai-policy)): contributors must understand and review every contribution before submission; vibe coding without review is not permitted. LLM-based tool use on commits MUST be disclosed with an `Assisted-by:` commit trailer naming at least the tool and the primary model name/version; `Co-authored-by` does not satisfy this. LLM output is banned in prose of comments, issues, PR bodies, reviews, and commit message bodies (subject lines and trailers of commit messages are exempt). `nix-update`, `@r-ryantm`, CI bots and other standard community automation are exempt. Draft PRs may contain not fully reviewed automation output if it is reviewed by the time the PR is marked ready. Enforcement: violations can close or hide the contribution; deliberate violations count as Code of Conduct breaches ("wasting other people's time with low quality contributions").
