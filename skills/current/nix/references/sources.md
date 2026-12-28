# Nix sources and lookups

Read this file before you use an option, package attribute, builder argument, or `lib` function that you have not confirmed.

## Contents

- Source order
- Look up facts in the pinned nixpkgs
- Look up options
- Check release status
- Official documentation
- Search services
- Context7

## Source order

1. The source and evaluated options at the revision that the project pins
2. The manual for the same release
3. Release notes, for anything that changed between two releases
4. nix.dev guides
5. The official wiki at `wiki.nixos.org`, for hardware, desktop, and application recipes
6. Forum posts, blogs, and other people's configurations

Sources 5 and 6 are leads. Confirm them against 1 to 3. `nixos.wiki` is the old unofficial wiki; prefer `wiki.nixos.org`.

## Look up facts in the pinned nixpkgs

Get the source path of the nixpkgs input that the current flake locks:

```sh
nix eval --raw --impure --expr '(builtins.getFlake (toString ./.)).inputs.nixpkgs.outPath'
```

Use a release branch when no project pin exists. [Check release status](#check-release-status) shows the stable one:

```sh
nix eval --raw 'github:NixOS/nixpkgs/nixos-<release>#path'
```

Then search that directory with `rg`:

| Question | Location in nixpkgs |
| --- | --- |
| How is a package built? | `pkgs/by-name/<first two letters>/<name>/package.nix`, else `pkgs/top-level/all-packages.nix` |
| What arguments does a builder take? | `pkgs/build-support/` and `pkgs/development/`, with prose in `doc/languages-frameworks/` and `doc/build-helpers/` |
| What does a setup hook do? | `doc/hooks/` and `pkgs/build-support/setup-hooks/` |
| What does a `lib` function do? | `lib/*.nix`, with doc comments above each function |
| How does a NixOS module work? | `nixos/modules/` |
| Is there a VM test to copy? | `nixos/tests/` |
| Was a package renamed or removed? | `pkgs/top-level/aliases.nix` |
| Was an option renamed or removed? | `nixos/modules/rename.nix`, and `mkRenamedOptionModule` in the module itself |
| What changed in a release? | `doc/release-notes/` for Nixpkgs and `nixos/doc/manual/release-notes/` for NixOS |

Find the file that defines a package, and its main program:

```sh
nix eval --json 'nixpkgs#ripgrep.meta' --apply 'm: { inherit (m) mainProgram position; }'
```

Replace `nixpkgs` with the pinned reference. A bare `nixpkgs` resolves through the flake registry and can differ from the project's pin.

`nix search <flake> <regex> --json` evaluates the whole package set on the first run. It prints progress on standard error, so keep the streams separate.

## Look up options

Query the project's own configuration. The answer includes third-party modules and the project's own modules:

```sh
nix eval --json '.#nixosConfigurations.<host>.options.services.openssh' --apply builtins.attrNames
nix eval --raw '.#nixosConfigurations.<host>.options.services.openssh.settings.type.description'
nix eval --json '.#nixosConfigurations.<host>.options.services.openssh.settings.declarationPositions'
nix eval --json '.#nixosConfigurations.<host>.options.services.openssh.enable.definitionsWithLocations'
```

The same queries work under `darwinConfigurations.<host>` and `homeConfigurations.<name>`.

Query a release without a project:

```sh
nix eval --json --impure --expr '
  let
    nixpkgs = builtins.getFlake "github:NixOS/nixpkgs/nixos-<release>";
    system = nixpkgs.lib.nixosSystem {
      modules = [ { nixpkgs.hostPlatform = "x86_64-linux"; } ];
    };
  in
  builtins.attrNames system.options.services.openssh'
```

## Check release status

Release dates and defaults change after this skill is written. Check them when they affect an answer. This query prints each channel with its status, such as `stable`, `deprecated`, or `rolling`:

```sh
curl -fsS 'https://prometheus.nixos.org/api/v1/query?query=channel_revision' |
  jq -r '.data.result[].metric | "\(.channel) \(.status)"' | sort
```

A `deprecated` channel is close to its end of life, and an `unmaintained` channel no longer gets updates. Use the stable release in place of `<release>` in these commands:

| Question | Source |
| --- | --- |
| Release and end-of-life dates | [NixOS announcements](https://nixos.org/blog/announcements/) |
| Channel freshness | [NixOS status](https://status.nixos.org/) |
| Default Nix version in a release | `nix eval --raw 'github:NixOS/nixpkgs/nixos-<release>#nix.version'` |
| Existing release branches of a project | `git ls-remote --heads https://github.com/<owner>/<repo>` |
| Changes in Nix | [Nix release notes](https://nix.dev/manual/nix/latest/release-notes/) |

## Official documentation

| Topic | URL |
| --- | --- |
| Index of official learning material | [nixos.org/learn](https://nixos.org/learn/) |
| Tutorials, guides, and best practices | [nix.dev](https://nix.dev/) |
| Nix language, CLI, and configuration | [Nix manual](https://nix.dev/manual/nix/latest/) |
| Packaging and `lib` | [Nixpkgs manual](https://nixos.org/manual/nixpkgs/stable/), or [unstable](https://nixos.org/manual/nixpkgs/unstable/) |
| Operating system and module authoring | [NixOS manual](https://nixos.org/manual/nixos/stable/), or [unstable](https://nixos.org/manual/nixos/unstable/) |
| How derivations and nixpkgs work internally | [Nix Pills](https://nixos.org/guides/nix-pills/). The concepts hold, but the commands are old |
| Home Manager | [Home Manager manual](https://nix-community.github.io/home-manager/) |
| nix-darwin options | [nix-darwin manual](https://nix-darwin.github.io/nix-darwin/manual/) |
| flake-parts | [flake.parts](https://flake.parts/) |

`https://nix.dev/manual/nix/stable/` and `/latest/` redirect to different Nix versions. Use `https://nix.dev/manual/nix/<major>.<minor>/` to match an installed version.

The Nixpkgs and NixOS manuals are single pages of a megabyte or more. Search the Markdown under `doc/` or `nixos/doc/manual/` instead of fetching the page.

## Search services

| Need | Service |
| --- | --- |
| Packages and NixOS options per channel | [search.nixos.org](https://search.nixos.org/packages) |
| `lib` and `builtins` functions | [noogle.dev](https://noogle.dev/) |
| Home Manager options | [Home Manager option search](https://home-manager-options.extranix.com/) |
| Nixpkgs revision that had a given package version | [nixhub.io](https://www.nixhub.io/) |
| Package that provides a file | `nix-locate` from nix-index |
| Real configurations that use an option | GitHub code search with `language:Nix` |

These pages need JavaScript. A plain fetch can return an empty result list, which does not mean that the option is missing.

## Context7

Use the `context7` skill for a documentation excerpt when no local source is available. These library IDs resolved on 2026-12-22: `/nixos/nixpkgs`, `/nixos/nix.dev`, and `/nix-community/home-manager`. Resolve other libraries live. Context7 does not follow the project's pin, so confirm names in the pinned source.
