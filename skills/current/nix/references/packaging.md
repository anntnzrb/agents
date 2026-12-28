# Packaging with stdenv and build helpers

Read this when writing a nixpkgs package expression: `mkDerivation` structure, dependency attributes, phases, structured attributes, fetchers, patching, wrappers, prebuilt binaries, hooks, trivial builders, `meta` and `passthru`.

## Contents

- mkDerivation and finalAttrs
- callPackage and by-name
- Dependency attributes
- Phases and phase control
- `__structuredAttrs`
- Build-system flags
- Multiple outputs
- Fetchers and hashes
- Patching and substitution
- Wrappers
- Prebuilt binaries
- Common hooks
- Trivial builders
- meta, passthru, extendMkDerivation

## mkDerivation and finalAttrs

Modern template. `mkDerivation` takes a function receiving `finalAttrs`, the attributes of the final derivation after all `overrideAttrs` reinvocations; `finalAttrs.finalPackage` is the derivation itself ([nixpkgs manual](https://nixos.org/manual/nixpkgs/stable/#mkderivation-recursive-attributes)):

```nix
{ lib, stdenv, fetchFromGitHub, cmake, zlib }:

stdenv.mkDerivation (finalAttrs: {
  pname = "libfoo";
  version = "1.2.3";

  src = fetchFromGitHub {
    owner = "example";
    repo = "libfoo";
    tag = "v${finalAttrs.version}";
    hash = lib.fakeHash;
  };

  nativeBuildInputs = [ cmake ];
  buildInputs = [ zlib ];

  cmakeFlags = [
    (lib.cmakeBool "BUILD_SHARED_LIBS" true)
  ];

  meta = {
    description = "Example command-line tool";
    license = lib.licenses.mit;
    platforms = lib.platforms.linux;
    mainProgram = "libfoo";
  };
})
```

- Prefer `pname`+`version` over `name`; `name` becomes `"${pname}-${version}"` automatically ([RFC 35](https://github.com/NixOS/rfcs/pull/35)).
- NEVER use `rec` to self-reference attributes; use `finalAttrs.x` instead. `rec` is syntax-level and breaks under overriding ([manual](https://nixos.org/manual/nixpkgs/stable/#mkderivation-recursive-attributes)).
- Reference `finalAttrs.version` inside `src` so version bumps and overrides stay consistent.

## callPackage and by-name

Nixpkgs packages live in `pkgs/by-name/<aa>/<name>/package.nix`, where `<aa>` is the lowercase two-letter prefix of the attribute name, as plain functions whose arguments are auto-filled from the package set by `callPackage`. They are picked up automatically, with no `all-packages.nix` entry. `package.nix` must not reference files outside its own directory ([RFC 140](https://github.com/NixOS/rfcs/pull/140), [by-name README](https://github.com/NixOS/nixpkgs/blob/master/pkgs/by-name/README.md)). Functions elsewhere in `pkgs/` are exposed with `callPackage path { }`; the empty attrset is explicit overrides.

Follow RFC 169 naming for configurability: feature flags are `enable<Feature>` arguments, dependency toggles are `with<Dependency>` arguments.

## Dependency attributes

Decision rule ([manual](https://nixos.org/manual/nixpkgs/stable/#ssec-stdenv-dependencies)):

- Executed during the build (tools, codegen, setup hooks like `makeWrapper`): `nativeBuildInputs`.
- Linked into or needed at runtime (libraries, interpreters for installed scripts): `buildInputs`.
- Needed both ways (e.g. `wayland`: lib at runtime, `wayland-scanner` at build time): in BOTH.

Cross-compilation offset table ([manual](https://nixos.org/manual/nixpkgs/stable/#ssec-stdenv-dependencies-reference)); "host/target" means the platforms of the dependency relative to this derivation:

| attribute | offset (host,target) | purpose |
|---|---|---|
| `depsBuildBuild` | -1,-1 | compilers for build helpers (`buildPackages.stdenv.cc`) |
| `nativeBuildInputs` | -1,0 | build tools, compilers, setup hooks |
| `depsBuildTarget` | -1,1 | tools building the stdlib/runtime a compiler injects; avoid unless packaging a compiler |
| `depsHostHost` | 0,0 | compiler runtime or metaprogramming tools (rare) |
| `buildInputs` | 0,1 | libraries |
| `depsTargetTarget` | 1,1 | stdlibs running on target; avoid |

Each attribute has a `propagated` counterpart (`propagatedBuildInputs`, `propagatedNativeBuildInputs`, ...) that is injected into every reverse dependency's inputs. Propagation is required for interpreted languages where the environment is merged (Python), but obscures real inputs and triggers setup hooks downstream; use only when semantically needed ([manual](https://nixos.org/manual/nixpkgs/stable/#ssec-stdenv-dependencies-propagated)).

Test-only inputs: `nativeCheckInputs` (executed during build, e.g. `pytestCheckHook`) and `checkInputs` (linked into test binaries). Only present when `doCheck = true` ([manual](https://nixos.org/manual/nixpkgs/stable/#ssec-stdenv-dependencies-overview)).

NEVER nest lists inside input attributes (`buildInputs = [ [ a b ] ]`); nested lists are deprecated since 26.05, trigger an eval warning, and support will be removed. Flatten with `++` instead.

`strictDeps = true` enforces that host-platform dependencies are NOT found by the native compiler/linker and that `nativeBuildInputs` are not used as libraries. It defaults to true only when cross compiling (`hostPlatform != buildPlatform`) or when `config.strictDepsByDefault` is set ([pkgs/stdenv/generic/make-derivation.nix line 355](https://github.com/NixOS/nixpkgs/blob/master/pkgs/stdenv/generic/make-derivation.nix)). Do not paper over failures with `strictDeps = false` in new packages; fix the input lists.

## Phases and phase control

Default order ([manual](https://nixos.org/manual/nixpkgs/stable/#ssec-controlling-phases)):

`$prePhases unpackPhase patchPhase $preConfigurePhases configurePhase $preBuildPhases buildPhase checkPhase $preInstallPhases installPhase fixupPhase installCheckPhase $preDistPhases distPhase $postPhases`

Rules:

- Prefer adding commands with `preX`/`postX` hooks (e.g. `postPatch`, `preInstall`) over replacing whole phases.
- When you DO replace a phase (a Nix string attribute `installPhase` or a shell function of that name), start with `runHook preInstall` and end with `runHook postInstall`, or downstream `preInstall`/`postInstall` hooks silently stop running.
- NEVER override `phases` itself unless necessary: you lose `fixupPhase` (shebang patching, stripping, output moving). Insert custom phases via `preConfigurePhases`, `preBuildPhases`, `preInstallPhases`, `preDistPhases`, `prePhases`, `postPhases` (lists if set as Nix attrs; no spaces in names).
- Common control flags: `dontUnpack`, `dontPatch`, `dontConfigure`, `dontBuild`, `dontInstall`, `dontFixup`; plus `doCheck`, `doInstallCheck`; `buildFlags`, `makeFlags`, `installTargets`, `checkTarget`, `configureFlags`; `enableParallelBuilding` (cmake/meson/qmake setup hooks set it true by default).
- In an interactive `nix-shell`, run everything with `genericBuild` ([manual](https://nixos.org/manual/nixpkgs/stable/#sec-stdenv-phases)).

## `__structuredAttrs`

When enabled, attributes are passed to the builder as shell variables from `$NIX_ATTRS_SH_FILE` and JSON in `$NIX_ATTRS_JSON_FILE` instead of flat environment strings ([manual](https://nixos.org/manual/nixpkgs/stable/#var-stdenv-__structuredAttrs)). Consequences:

- Lists become real bash arrays: iterate with `for flag in "''${cmakeFlags[@]}"`, not over a space-split string.
- `passAsFile` is disabled; read `$NIX_ATTRS_JSON_FILE` instead.
- Attributes meant to be exported as environment variables must be set in the nested `env` attrset; attributes outside `env` become local shell variables in the build script.
- Nixpkgs can require it for new packages. Check the current rule in `doc/stdenv/stdenv.chapter.md` on `master`.

Defaults as of 26.11 (verified in [rl-2611](https://github.com/NixOS/nixpkgs/blob/nixos-26.11/doc/release-notes/rl-2611.section.md)):

| builder | default |
|---|---|
| `stdenv.mkDerivation` | off unless `config.structuredAttrsByDefault` (26.11) |
| `buildEnv` | on (26.05, [rl-2605](https://github.com/NixOS/nixpkgs/blob/nixos-26.11/doc/release-notes/rl-2605.section.md)) |
| `buildPythonPackage`/`buildPythonApplication` | on (26.11) |
| `buildGoModule` `goModules` output | on + `strictDeps` (27.05pre only; master's 26.11 notes list it, but the 26.11 branch does not have it) |
| `bundlerApp` | on (26.11) |
| `tcl.mkTclDerivation` | on + `strictDeps` (26.11) |
| `replaceVars`/`replaceVarsWith` | on + `strictDeps` (26.11); passing those attrs to them is now an error |
| `writeTextFile` | on, `passAsFile` no longer supported (26.11) |
| `buildDartApplication`/`buildFlutterApplication` | on + `strictDeps` (master/27.05pre only, not 26.11) |

Overriding to `__structuredAttrs = false` remains an escape hatch for broken packages.

## Build-system flags

- cmake: add `cmake` to `nativeBuildInputs`; pass flags in `cmakeFlags` list. Helpers: `lib.cmakeBool "WITH_X" true` yields `-DWITH_X:BOOL=TRUE`, plus `lib.cmakeFeature` variants ([lib/strings.nix](https://github.com/NixOS/nixpkgs/blob/master/lib/strings.nix)). Control: `cmakeBuildType` (the hook always passes `-DCMAKE_BUILD_TYPE`, default `Release`), `cmakeBuildDir`, `dontUseCmakeConfigure`. Tests run through the `test` make/ninja target by default; for direct ctest invocation use `ctestCheckHook` in `nativeCheckInputs`, tunable with `disabledTests` and `ctestFlags` ([cmake hook](https://nixos.org/manual/nixpkgs/stable/#cmake)).
- meson: `meson` + `ninja` in `nativeBuildInputs`; pass `mesonFlags` with `lib.mesonBool`/`lib.mesonOption`/`lib.mesonEnable`.
- Both set `enableParallelBuilding = true` by default.

## Multiple outputs

`outputs = [ "out" "dev" "lib" "doc" "man" ... ];` gives `$dev`, `$lib` etc. ([manual](https://nixos.org/manual/nixpkgs/stable/#chap-multiple-output)):

- "Binaries first" convention: executables go in the FIRST output, so downstream packages can reference them uniformly with `lib.getExe`; glibc is the deliberate exception.
- Reference other outputs inside the build with `${placeholder "dev"}` or `$dev`.
- `outputDev`, `outputBin`, etc. are variables deciding which file-type group goes to which output; when a multi-output derivation is a build input, the `dev` output is added if it exists, otherwise the first output.
- Splitting reduces closure size; typical split: `out` (binaries+runtime), `dev` (headers, pkg-config, cmake files), `lib` (shared libs), `man`/`doc`/`info`.

## Fetchers and hashes

### Core fetchers

| fetcher | use | notes |
|---|---|---|
| `fetchurl` | tarballs, single files | fixed-output; `hash` SRI; `recursiveHash = true` for unpacked hash. 26.11: always `strictDeps` |
| `fetchzip` | archives needing unpack normalization | same inputs as `fetchurl` plus `stripRoot` (default true) |
| `fetchFromGitHub` | GitHub owner/repo/tag-or-rev | exactly one of `tag` or `rev` required, never both; error otherwise ([fetchgithub/default.nix](https://github.com/NixOS/nixpkgs/blob/master/pkgs/build-support/fetchgithub/default.nix)) |
| `fetchgit` | git clones needing submodules or non-forge repos | `rev`+`hash`, `fetchSubmodules`, `leaveDotGit`, `deepClone` |
| `fetchpatch`/`fetchpatch2` | remote patches | normalizes patches (strips unstable metadata) so the hash is stable but differs from the raw file hash; `fetchpatch2` is the same implementation with newer `patchutils` 0.4.2 and different normalization output |
| siblings | `fetchFromGitLab`, `fetchFromGitea`, `fetchFromForgejo`, `fetchFromCodeberg`, `fetchFromSourcehut`, `fetchFromBitbucket` | same calling convention as `fetchFromGitHub` |
| other forge fetchers | `fetchFromRepoOrCz` (`repo`+`rev`), `fetchFromHuggingFace` (`repoId`+`tag` or `rev`) | different arguments; read the source before use |

### Hash discipline ([manual](https://nixos.org/manual/nixpkgs/stable/#sec-pkgs-fetchers-updating-source-hashes))

- Always SRI format: `hash = "sha256-AAAA..."`. Convert legacy hashes with `nix hash convert --hash-algo sha256 --to sri <hash>`.
- For an unknown hash write `hash = lib.fakeHash;` and build: the error prints the real hash. NEVER reuse another package's hash or keep a stale placeholder; fixed-output hashes mean that a new URL with an old hash can silently reuse the old content.
- Compute without a build failure: `nix store prefetch-file <url>` prints the hash of the raw file (matches `fetchurl`); `nix-prefetch-url --unpack` ships with Nix itself, `nix-prefetch-git` is a nixpkgs script, and `nurl <url>` does fetcher-aware prefetching (nurl is in nixpkgs; not part of the manual).
- Fetchers that unpack or normalize (`fetchzip`, `fetchpatch`, `fetchFromGitHub` archive mode) hash the result tree recursively (NAR hash), so `nix store prefetch-file` on the raw download does NOT match. For those, the fakeHash round-trip or `nurl` is the reliable path.
- Fixed-output hashes are platform-independent.

## Patching and substitution

- `patches = [ ./fix.patch (fetchpatch { url = ...; hash = ...; }) ];` applied in `patchPhase`; `patchFlags` is a single global list defaulting to `-p1` for every patch.
- `substituteInPlace <files> <substitutions>` ([manual](https://nixos.org/manual/nixpkgs/stable/#fun-substituteInPlace)):
  - `--replace-fail <s1> <s2>`: error unless the pattern exists. This is the correct default; silent no-op substitution is a bug factory.
  - `--replace-warn`, `--replace-quiet`: warn or silent when absent.
  - `--subst-var <varName>`: replace `@varName@` with the value of shell var; `--subst-var-by <varName> <s>`: with literal string.
- `replaceVars <src> { var = value; }`: copy `src` replacing `@var@` placeholders; typically used to inject store paths into patches: `patches = [ (replaceVars ./fix.patch { gtk4 = gtk4; }) ];` ([manual](https://nixos.org/manual/nixpkgs/stable/#pkgs-replacevars)). 26.11: enables `strictDeps` and `__structuredAttrs` internally.
- `patchShebangs` runs automatically in `fixupPhase` over every executable file in each output (dev output scripts get build-platform interpreters, the rest host-platform). Manual invocation: `patchShebangs --build <files>` resolves interpreters from build-time inputs (`nativeBuildInputs`), `patchShebangs --host` from host inputs (`buildInputs`) for installed scripts; without a flag it picks host for store paths under `strictDeps` and build otherwise ([manual](https://nixos.org/manual/nixpkgs/stable/#patch-shebangs.sh)).

## Wrappers

`wrapProgram` / `makeWrapper` are provided by two interchangeable hooks ([manual](https://nixos.org/manual/nixpkgs/stable/#fun-makeWrapper)):

- `makeWrapper` (bash implementation, classic).
- `makeBinaryWrapper` (compiles a tiny binary launcher): preferred, and required on Darwin where a shebang cannot point at a script. `makeBinaryWrapper` rejects `--prefix`/`--suffix` values producing empty segments (empty means "current directory" in PATH-like vars, a security footgun); use `--prefix-unchecked`/`--suffix-unchecked` for variables where empty segments are meaningful, like `LUA_PATH`.
- The `wrapGAppsHook` family uses the binary wrapper: `wrapGAppsNoGuiHook` is instantiated with `makeWrapper = makeBinaryWrapper`, and the other variants inherit it.

Usage:

```nix
nativeBuildInputs = [ makeBinaryWrapper ];
postInstall = ''
  wrapProgram $out/bin/foo \
    --prefix PATH : ${lib.makeBinPath [ coreutils jq ]} \
    --set-default MYVAR value \
    --suffix LD_LIBRARY_PATH : ${lib.makeLibraryPath [ openssl ]}
'';
```

Flags: `--prefix VAR sep val` (prepend), `--suffix VAR sep val`, `--set VAR val`, `--set-default`, `--unset VAR`, `--run cmd`, `--argv0 name`, `--inherit-argv0` (binary wrapper only), `--add-flags`, `--append-flags`. `wrapProgram` renames the original to `.<name>-wrapped` behind the scenes; `wrapProgram` does not accept `--inherit-argv0` or `--argv0`, it always passes `--inherit-argv0` itself.

`symlinkJoin` can merge the wrapper with other files; for adding a wrapper around a binary package, use `symlinkJoin` with `paths` plus a `postBuild` that calls `wrapProgram` instead of copying binaries.

## Prebuilt binaries

- `autoPatchelfHook` in `nativeBuildInputs` rewrites ELF interpreter and `RPATH` for vendored binaries; runtime libs go in `buildInputs`. Missing deps fail the build by default; set `autoPatchelfIgnoreMissingDeps` to a list of library names (or `[ "*" ]`) to tolerate them, and `runtimeDependencies` for libs loaded with `dlopen` ([manual](https://nixos.org/manual/nixpkgs/stable/#setup-hook-autopatchelfhook)).
- `dontStrip = true` when stripping breaks self-extracting or signed binaries.
- `buildFHSEnv` builds a bubblewrap FHS sandbox for software impossible to patch: games, self-updaters ([manual](https://nixos.org/manual/nixpkgs/stable/#sec-fhs-environments)). Result is a wrapped command, not a patched binary. Since 26.11 it supports the `finalAttrs` pattern; `buildFHSEnvChroot` was removed in 26.11.
- `appimageTools.wrapType2` wraps AppImages (`wrapType1` is deprecated and aliases wrapType2); `appimageTools.extract` extracts for repackaging. Since 26.11 `wrapAppImage` prefers the extracted contents passed as `contents` over `src`. API documented as unstable ([manual](https://nixos.org/manual/nixpkgs/stable/#sec-pkgs-appimageTools)).

## Common hooks

All used via `nativeBuildInputs` (or `nativeInstallCheckInputs` for installCheck-time ones):

- `installShellFiles`: `installManPage`, `installShellCompletion` (`--bash`/`--zsh`/`--fish`), `installBin` ([manual](https://nixos.org/manual/nixpkgs/stable/#installshellfiles)).
- `copyDesktopItems` + `desktopItems = [ (makeDesktopItem { ... }) ]` for `.desktop` files.
- `writableTmpDirAsHomeHook`: sets `$HOME` to a writable temp dir for tests that write dotfiles.
- `versionCheckHook` in `nativeInstallCheckInputs` with `doInstallCheck = true`: runs the binary with `--version` (falling back to `--help`) and asserts `${version}` appears in the output. Tune with `versionCheckProgram` (must use `${placeholder "out"}`, not `$out`, because the hook does not expand variables) and `versionCheckProgramArg` ([manual](https://nixos.org/manual/nixpkgs/stable/#versioncheckhook)). Since 25.11 it prefers `meta.mainProgram` over `pname` for locating the binary.
- `udevCheckHook` for install-checking udev rules.
- `validatePkgConfig` checks `.pc` files; `pkgConfigCheckHook` checks that pkg-config modules resolve. More hooks live in `doc/hooks/` in nixpkgs.
- Write your own hooks with `makeSetupHook { name; substitutions = { ... }; } ./script.sh` ([manual](https://nixos.org/manual/nixpkgs/stable/#sec-pkgs.makeSetupHook)). Since 26.11 it uses structured attributes and substitutes ONLY keys of the `substitutions` argument; `@attr@` references to other derivation attributes no longer expand.

## Trivial builders

- `runCommand name env script` / `runCommandCC` / `runCommandLocal`: build anything in a bash script; `runCommandWith` for custom `stdenv`/derivation overrides ([manual](https://nixos.org/manual/nixpkgs/stable/#trivial-builder-runCommand)).
- `writeTextFile { name; text; executable?; destination?; checkPhase?; }`: since 26.11 it uses structured attrs and `passAsFile` is not supported. Convenience wrappers: `writeText`, `writeTextDir`, `writeScript`, `writeScriptBin`, `writeShellScript`, `writeShellScriptBin`.
- `writeShellApplication { name; text; runtimeInputs; }`: shellchecked script in `bin/` with `runtimeInputs` prepended to PATH at runtime; use this instead of `writeShellScriptBin` whenever the script calls external programs ([manual](https://nixos.org/manual/nixpkgs/stable/#trivial-builder-writeShellApplication)).
- `symlinkJoin { name; paths; postBuild?; }`: merge package trees via symlinks; supports `nativeBuildInputs` so you can `wrapProgram` in `postBuild`.
- `linkFarm`: symlink tree from an attrset of path pairs.
- `writers.makeDataWriter` was removed in 26.11 (use `writeTextFile`).

## meta, passthru, extendMkDerivation

`meta` essentials ([manual](https://nixos.org/manual/nixpkgs/stable/#chap-meta)):

- `description` (short, no trailing period, no "A package for"), `longDescription`, `homepage`, `changelog`, `license` (`lib.licenses.*`), `maintainers`/`teams`, `platforms` (default upstream-dependent; `lib.platforms.linux` etc.).
- `mainProgram`: binary used by `lib.getExe` and `nix run`. In 26.11, `lib.getExe` warns and falls back to `pname` when `mainProgram` is unset; on master (27.05pre) that fallback is removed and `mainProgram` is required, use `lib.getExe' pkg "name"` for packages without it ([rl-2705](https://github.com/NixOS/nixpkgs/blob/master/doc/release-notes/rl-2705.section.md)). Set `mainProgram` on every package with a binary.
- `meta.identifiers`: since 26.11, `fetchgit`/`fetchpypi`/`fetchFromGitHub` expose `src.meta.identifiers.v1.purl` (package URL) and `mkDerivation` reuses it; extend with `meta.identifiers.v1.purls` or set `meta.identifiers.purlParts` when using `fetchurl` ([rl-2611](https://github.com/NixOS/nixpkgs/blob/nixos-26.11/doc/release-notes/rl-2611.section.md)).
- `sourceProvenance`: list of `lib.sourceTypes` (`binaryNativeCode`, `binaryBytecode`, `binaryFirmware`, `fromSource`) marking redistribution of prebuilt blobs.
- Prefer `platforms = lib.platforms.all` plus `badPlatforms` for exceptions over a positive list when the package is portable.
- `broken`, `insecure`, `unfree` (via license) trigger config gates; see `overrides.md`.

`passthru` ([manual](https://nixos.org/manual/nixpkgs/stable/#chap-passthru)):

- `passthru.tests`: package tests that `nixpkgs-review --tests` builds, e.g. `passthru.tests.version = testers.testVersion { package = finalAttrs.finalPackage; };` or NixOS VM tests via `nixosTests.foo`.
- `passthru.updateScript`: consumed by `nix-shell maintainers/scripts/update.nix` and `nix-update`; commonly `passthru.updateScript = nix-update-script { };` or `gitUpdater`/`unstableGitUpdater` variants ([manual](https://nixos.org/manual/nixpkgs/stable/#var-passthru-updateScript)).
- `requireFile`-based derivations default to `meta.license = lib.licenses.unfree` since 26.11, so they need unfree allowance to evaluate.
- Changing `passthru` does not rebuild the package, because it is not part of the derivation.

`lib.extendMkDerivation` builds a custom build helper (like a mini `buildXxxPackage`) on top of `mkDerivation` with fixed-point argument support, `transformDrv` for postprocessing and `excludeDrvArgNames` for consuming arguments without passing them down ([manual](https://nixos.org/manual/nixpkgs/stable/#sec-build-helper-extendMkDerivation)). `extendDrvArgs` is an overlay `finalAttrs: previousArgs: { ... }` receiving the input attributes as its second argument:

```nix
lib.extendMkDerivation {
  constructDrv = stdenv.mkDerivation;
  extendDrvArgs =
    finalAttrs:
    { greeting ? "hello", ... }:
    {
      inherit greeting;
    };
}
```
