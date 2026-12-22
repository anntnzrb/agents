# Overriding packages, overlays, and nixpkgs configuration

Read this when modifying existing packages: choosing between `override`/`overrideAttrs`/language-specific mechanisms, writing overlays, configuring nixpkgs (`allowUnfree`, `cudaSupport`, `problems`), pinning foreign revisions, patching nixpkgs itself, or swapping system dependencies.

## Contents

- Override mechanism decision table
- overrideAttrs and finalAttrs pitfalls
- Version bumps: Go and Rust packages
- Language-specific overrides
- Overlays: definition rules
- Where overlays are applied
- nixpkgs config
- Foreign nixpkgs revisions
- Patching nixpkgs itself
- system.replaceDependencies

## Override mechanism decision table

| tool | what it changes | when to use |
|---|---|---|
| `<pkg>.override { }` | the arguments of the function that produced the package (callPackage args: dependency selection, feature flags declared as parameters) | swapping inputs or toggling upstream-declared options |
| `<pkg>.overrideAttrs` | the attrset passed to `mkDerivation` (src, version, patches, build inputs, phases, flags) | changing sources, patches, build logic; correct default choice |
| `<pkg>.overrideDerivation` | the raw derivation attrs, after mkDerivation processing | almost never; it evaluates the derivation before modifying it, breaking abstraction and costing performance. Prefer `overrideAttrs` ([manual](https://nixos.org/manual/nixpkgs/stable/#sec-pkg-overrideDerivation)) |
| `overridePythonAttrs` / `pythonPackagesExtensions` | python package attrs / all python package sets at once | see below |
| `<set>.overrideScope` | packages inside a scoped set such as `qt6Packages` or `perlPackages` | keeping a whole scope consistent |
| `haskellPackages.extend` | packages inside the Haskell set | replacing or adding a Haskell package for all its dependents |
| `overrideScope` on `pkgs` top level | n/a | does not exist; use overlays |

Key distinction ([manual](https://nixos.org/manual/nixpkgs/stable/#sec-pkg-override)): `override` reinvokes the package function with different arguments, so parameter-dependent defaults re-evaluate. `overrideAttrs` edits the already-computed mkDerivation input, so nothing downstream of the arguments recomputes unless you change it.

## overrideAttrs and finalAttrs pitfalls

Two-argument form is current practice:

```nix
pkgs.ripgrep.overrideAttrs (finalAttrs: prevAttrs: {
  version = "14.1.0";
  src = prevAttrs.src.override {
    tag = finalAttrs.version;
    hash = lib.fakeHash;
  };
})
```

Probed on 26.11: ripgrep's `src.url` changes from `.../15.2.0.tar.gz` to `.../14.1.0.tar.gz` and the derivation changes. `fetchFromGitHub` returns a functor, so `src.override` re-calls the fetcher with new arguments; use `tag` or `rev` exactly as the original package declared it, and never both (the fetcher errors with "requires one of either `rev` or `tag`"). If the original used `rev`, override `rev`; ripgrep uses `tag`.

- `finalAttrs` is the post-override attrset, `prevAttrs` the pre-override one. Use `finalAttrs.version` in `src` so later overrides compose. NEVER use `finalAttrs.src` when overriding `src` itself in the same call: that is infinite recursion. Use `prevAttrs.src` as the base for `src.override`.
- NEVER let the attribute NAMES of the returned set depend on `finalAttrs`; only values may. Names depending on `finalAttrs` cause infinite recursion ([make-derivation.nix](https://github.com/NixOS/nixpkgs/blob/master/pkgs/stdenv/generic/make-derivation.nix) line 235 comment).
- mkDerivation warns when an override sets `version` but not `src` in the same overrideAttrs call, regardless of whether the source actually follows the version. Silence only with `__intentionallyOverridingVersion = true` when genuinely intended.
- With modern finalAttrs-style packages, `src` urls often DO follow an overridden version automatically, because upstream wrote them in terms of `finalAttrs.version`. Probe before writing a redundant `src` override; but always re-fake the hash.
- Overriding `version` does not propagate into fields the original package computed with `rec` or pre-`finalAttrs` style. In that case you MUST re-override every dependent attribute (`src`, urls, filenames).
- `finalAttrs.finalPackage` is the resulting derivation itself (for `passthru.tests = { t = testers.testVersion { package = finalAttrs.finalPackage; }; }`).

## Version bumps: Go and Rust packages

Rule: any FOD hash attribute (`hash`, `vendorHash`, `cargoHash`, `npmDepsHash`, `outputHash`) whose input you invalidate must be re-faked in the same edit. Fixed-output derivations key on the hash, not on inputs: forget it and the vendor derivation still produces the OLD vendored tree, so the build fails spuriously or builds against stale dependencies.

`buildGoModule` pattern ([manual](https://nixos.org/manual/nixpkgs/stable/#sec-language-go)):

```nix
pkgs.gopls.overrideAttrs (finalAttrs: prevAttrs: {
  version = "0.20.0";
  src = prevAttrs.src.override {
    tag = "gopls/v${finalAttrs.version}";
    hash = lib.fakeHash;
  };
  vendorHash = lib.fakeHash;
})
```

Probed on 26.11 with gopls 0.24.0 to 0.20.0: `src.url` changes to `.../gopls/v0.20.0.tar.gz`, the `goModules` derivation changes from `gopls-0.24.0-go-modules.drv` to `gopls-0.20.0-go-modules.drv`, and `goModules.outputHash` becomes the fake hash. The `vendorHash` attrset entry flows into the separate `goModules` fixed-output derivation; overriding `goModules` itself with `overrideAttrs` is unsupported.

`buildRustPackage` pattern ([manual](https://nixos.org/manual/nixpkgs/stable/#rust)):

```nix
pkgs.ripgrep.overrideAttrs (finalAttrs: prevAttrs: {
  version = "14.1.0";
  src = prevAttrs.src.override {
    tag = finalAttrs.version;
    hash = lib.fakeHash;
  };
  cargoHash = lib.fakeHash;
})
```

Probed on 26.11 with ripgrep 15.2.0 to 14.1.0: `src.url` changes to `.../14.1.0.tar.gz` and `cargoDeps` changes from `ripgrep-15.2.0-vendor.drv` to `ripgrep-14.1.0-vendor.drv`. The `cargoHash` entry feeds the `cargoDeps` FOD.

## Language-specific overrides

Python: use `pythonPackagesExtensions` in an overlay when a package must change for ALL interpreter versions. It is a list of python-scope extensions applied to every interpreter's package set ([manual](https://nixos.org/manual/nixpkgs/stable/#how-to-override-a-python-package-for-all-python-versions-using-extensions)):

```nix
final: prev: {
  pythonPackagesExtensions = prev.pythonPackagesExtensions ++ [
    (python-final: python-prev: {
      foo = python-prev.foo.overridePythonAttrs (old: {
        patches = (old.patches or [ ]) ++ [ ./fix.patch ];
      });
    })
  ];
}
```

Probed on 26.11: an extension overriding `python-magic` changes the `.drvPath` of `python3.pkgs.python-magic` AND `python313.pkgs.python-magic` relative to the vanilla set, while each keeps its own interpreter. One sharp edge on 26.11: `pkgs/build-support/rust/fetch-cargo-vendor.nix` internally calls `python3.pkgs.requests.override` and `python3.pkgs.charset-normalizer.override`, which fails with "attribute 'override' missing" if your extension replaces those two packages with `overridePythonAttrs` results (the result exposes only `overridePythonAttrs`, not `override`). Avoid redefining `requests` and `charset-normalizer` through extensions, or expect that breakage.

For a single interpreter, override the interpreter itself:

```nix
python3.override {
  packageOverrides = pyfinal: pyprev: {
    foo = pyprev.foo.overridePythonAttrs (old: { doCheck = false; });
  };
}
```

Probed on 26.11: `py.pkgs.python-magic.drvPath` differs from `pkgs.python3.pkgs.python-magic.drvPath` while `python313` is untouched. Note this produces a new interpreter derivation too; `python3.pkgs` inside a NixOS or home-manager context still refers to the un-overridden interpreter unless you substitute it everywhere.

Haskell: use `haskellPackages.extend (hfinal: hprev: { ... })` to change a package for the whole set. Use `overrideScope` on one package to change the dependencies of only that package ([manual](https://nixos.org/manual/nixpkgs/stable/#haskell-overriding-haskell-packages)):

```nix
haskellPackages.haskell-ci.overrideScope (self: super: {
  Cabal = self.Cabal_3_14_2_0;
})
```

`haskellPackages` itself has `extend` and `override { overrides = ...; }`, but no `overrideScope` on 26.11. For attributes of the Haskell derivation itself, use `haskell.lib.compose.overrideCabal`. Other scoped sets do expose `overrideScope` on 26.11: `qt6Packages`, `perlPackages` (probed). `nodePackages` has been removed from nixpkgs entirely; use top-level packages or `buildNpmPackage`. Details: `language-builders.md`.

## Overlays: definition rules

An overlay is `final: prev: { ... }` ([manual](https://nixos.org/manual/nixpkgs/stable/#chap-overlays)):

- `final` is the fixed point of the whole package set (use it for referencing OTHER packages so their overlays apply); `prev` is the set before your overlay (use it for the thing you are modifying).
- Rules of thumb: `prev.foo` when extending or overriding `foo`; `final.foo` when introducing a NEW package that depends on other packages. Never reference `prev` for new dependencies you introduce (you skip other overlays), and never reference `final.<the same attr you are defining>`: infinite recursion.
- Infinite recursion causes: `foo = final.foo ...` self-reference at attr level; `rec` over the whole set; referencing `final` inside the very attribute being defined, including indirectly via `callPackage` default arguments that are themselves being overridden in the same overlay.
- Ordering: overlays in a list compose left-to-right; later overlays see earlier results through `prev` (probed: with overlays setting `x = ... + "-first"` then `x = prev.x + "-second"`, the result is `-first-second`). `lib.composeManyExtensions` preserves the same order (probed: `composeManyExtensions [ a b ]` applies `a` before `b`); it is defined as `lib.foldr composeExtensions (final: prev: { })`, and `composeExtensions f g` applies `f` then `g`.
- Mass rebuild cost: touching `stdenv`, `glibc`, `gcc`, `openssl`, `cmake`, `python3` in an overlay rebuilds everything downstream on that machine. Where possible override at the consumption site instead (a leaf package's `.override`).
- Scoping: prefer overriding inside the narrowest scope (`pythonPackagesExtensions`, `haskellPackages` scoped overrides) rather than top-level when the change is language-internal.

## Where overlays are applied

- Flakes: `pkgs = import nixpkgs { inherit system; overlays = [ ... ]; };` per output, or expose `overlays.default` for consumers. See `flakes.md`.
- NixOS: `nixpkgs.overlays = [ ... ];` ([option](https://nixos.org/manual/nixos/stable/#opt-nixpkgs.overlays)). If `nixpkgs.pkgs` is set, these overlays are applied after the ones already included in `nixpkgs.pkgs` ([nixpkgs.nix](https://github.com/NixOS/nixpkgs/blob/master/nixos/modules/misc/nixpkgs.nix)).
- `nixpkgs.pkgs`: supplying a fully constructed package set. When set, `nixpkgs.config`, `nixpkgs.hostPlatform`, `nixpkgs.buildPlatform` and related platform options are ignored (the module text says so for each); only `nixpkgs.overlays` still applies. Prefer setting overlays and config directly unless you must share one pkgs across configurations.
- home-manager: `nixpkgs.overlays` too; with `home-manager.useGlobalPkgs = true` home-manager reuses the NixOS/nix-darwin `pkgs` (including its overlays) and its own `nixpkgs.overlays` no longer has an effect, since the user's package set IS the global one. Details: `home-manager-darwin.md`.
- nix-darwin: same `nixpkgs.overlays` module options.

## nixpkgs config

Set via `import nixpkgs { config = { ... }; }` or `nixpkgs.config` in NixOS/HM ([manual](https://nixos.org/manual/nixpkgs/stable/#chap-packageconfig)). Since 26.05, when `config` is a function it receives `lib` in addition to `pkgs`; write `{ lib, ... }: { allowlistedLicenses = [ lib.licenses.nasa13 ]; }` rather than reaching licenses through `pkgs.lib`, which is slower and risks infinite recursion when pkgs depends on the computed config. For compatibility with older releases use `{ pkgs, lib ? pkgs.lib, ... }:` ([release notes](https://nixos.org/manual/nixpkgs/stable/release-notes#sec-nixpkgs-release-26.05)).

- `allowUnfree = true` or targeted: `allowUnfreePredicate = pkg: builtins.elem (lib.getName pkg) [ "nvidia-x11" ];` ([manual](https://nixos.org/manual/nixpkgs/stable/#sec-allow-unfree)).
- `permittedInsecurePackages = [ "openssl-1.1.1w" ]`: exact names with version, as in `lib.getName` output plus version ([manual](https://nixos.org/manual/nixpkgs/stable/#sec-allow-insecure)). Checked only when `allowInsecurePredicate` is not set.
- `allowlistedLicenses` / `blocklistedLicenses`: license objects or shortNames, mutually exclusive ([check-meta.nix](https://github.com/NixOS/nixpkgs/blob/master/pkgs/stdenv/generic/check-meta.nix) line 86; the older spellings `whitelistedLicenses`/`blacklistedLicenses` still work but are deprecated).
- `cudaSupport = true`: mass-rebuild flag (declared with `mkMassRebuild` in [config.nix](https://github.com/NixOS/nixpkgs/blob/master/pkgs/top-level/config.nix) line 315); expect long local builds.
- `config.problems` handles per-package problems, the RFC 127 mechanism (present in both 26.11 and master; the two `problems.nix` implementations are functionally identical) ([manual](https://nixos.org/manual/nixpkgs/stable/#sec-problems)):
  - Kinds: `removal`, `deprecated`, `maintainerless` (auto for empty `meta.maintainers` and `meta.teams`), `broken` (auto for `meta.broken = true`).
  - Handlers `error`/`warn`/`ignore` per package and problem name: `config.problems.handlers.hello.broken = "warn";` (probed: accepted by 26.11). Keys are problem NAMES, not kinds; for automatically generated problems the name is the kind. Handlers take precedence over matchers.
  - Matchers for generic policies: `config.problems.matchers = [ { kind = "removal"; handler = "error"; } ];` may match on `package`, `name`, `kind` or combinations (but never `package` and `name` together; use handlers for that). Highest severity wins when several match. Default: `{ kind = "removal"; handler = "warn"; }`.
  - `config.allowBrokenPredicate` is deprecated since 26.11 in favor of `config.problems.handlers.<pkg>.broken = "warn"` or `"ignore"` ([release notes](https://nixos.org/manual/nixpkgs/stable/release-notes#sec-nixpkgs-release-26.11-lib-deprecations)); never write it in new code. `config.showDerivationWarnings` is likewise deprecated in favor of `config.problems` ([config.nix](https://github.com/NixOS/nixpkgs/blob/master/pkgs/top-level/config.nix) line 536).
- `packageOverrides` still exists but is the legacy pre-overlay mechanism; use overlays ([manual](https://nixos.org/manual/nixpkgs/stable/#sec-modify-via-packageOverrides)).

## Foreign nixpkgs revisions

Use a package from another revision without replacing the whole set:

```nix
let
  oldPkgs = import (fetchTarball {
    url = "https://github.com/NixOS/nixpkgs/archive/<rev>.tar.gz";
    sha256 = lib.fakeHash;
  }) { inherit (pkgs.stdenv.hostPlatform) system; };
in
oldPkgs.<pkg>
```

- Use `pkgs.stdenv.hostPlatform.system`. The short form `pkgs.system` is an alias that warns.
- Cost: the foreign package links against ITS OWN dependency closure, so you duplicate the dep tree in the closure; fine for leaf tools, bad for libraries linked into the same process (never mix two glibcs/openssl in one closure graph without care; executables are usually fine).
- Pin by commit tarball, never channels, in reproducible code. In flakes: add a second input `nixpkgs-old` and use `inputs.nixpkgs-old.legacyPackages.${system}`.

## Patching nixpkgs itself

`pkgs.applyPatches` builds a patched copy of a source tree, typically nixpkgs:

```nix
let
  patchedNixpkgs = pkgs.applyPatches {
    src = pkgs.path;
    patches = [
      (pkgs.fetchpatch {
        url = "https://github.com/NixOS/nixpkgs/commit/<rev>.patch";
        hash = lib.fakeHash;
      })
    ];
  };
  patchedPkgs = import patchedNixpkgs { inherit (pkgs.stdenv.hostPlatform) system; };
in
patchedPkgs.hello
```

- `applyPatches` refuses `meta` and `passthru` arguments and carries `rev`/`tag`/`url`/hash attributes of `src` into its own passthru so updaters can still work ([trivial-builders/default.nix](https://github.com/NixOS/nixpkgs/blob/master/pkgs/build-support/trivial-builders/default.nix) line 1058).
- Importing a patched nixpkgs is import-from-derivation: it must build before evaluation continues, which blocks evaluation parallelism. Acceptable for a few patches; for ongoing maintenance prefer a flake input pointing at your fork.

## system.replaceDependencies

NixOS option `system.replaceDependencies.replacements` swaps store paths in the SYSTEM closure without rebuilding ([top-level.nix](https://github.com/NixOS/nixpkgs/blob/master/nixos/modules/system/activation/top-level.nix) line 258):

```nix
system.replaceDependencies.replacements = [
  { oldDependency = pkgs.openssl; newDependency = patchedOpenssl; }
];
```

- Mechanism: `pkgs.replaceDependencies` rewrites references in copies of every output in the closure, so the old derivation never needs rebuilding; used for hot-fixing a library system-wide when a mass rebuild is unacceptable.
- Hard requirement: old and new dependency store paths MUST have the same name LENGTH, and should have close-to-identical directory layout. Store paths are fixed-width strings inside binaries; the rewrite cannot grow them. It is a reference rewrite, not a re-link: the new dependency must be a drop-in ABI replacement.
- When `replacements` is empty the rewrite is skipped entirely, avoiding import-from-derivation (top-level.nix line 84).
- `system.replaceDependencies.cutoffPackages` exempts packages from the rewriting (default: the initial ramdisk when enabled); use it when a replacement would break a specific package.
- This is a last-resort operational tool, not a packaging mechanism; replace it with a proper rebuild as soon as feasible.
