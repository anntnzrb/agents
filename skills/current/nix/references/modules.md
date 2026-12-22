# Nix Module System

Read when writing or debugging NixOS, home-manager, nix-darwin, or standalone `lib.evalModules` configurations: option declarations, merging, priorities, assertions, deprecation, modular services.

## Contents

- Module anatomy and argument passing
- Declaring options (`mkOption`, types table)
- Merging, priorities, `mkIf` vs `if`
- RFC 42 settings pattern with `freeformType` and `pkgs.formats`
- Assertions, warnings, deprecation helpers
- Full service module template with hardened systemd unit
- Modular services (`system.services`)
- Standalone `lib.evalModules`, submodule arguments, infinite recursion
- Inspecting evaluated config

## Module anatomy

A module is an attrset or a function returning an attrset. Function form:

```nix
{ config, lib, pkgs, modulesPath, options, ... }:
{
  imports = [ ./other-module.nix ];
  options = {
    services.example.enable = lib.mkEnableOption "the example service";
  };
  config = {
    environment.systemPackages = [ pkgs.hello ];
  };
}
```

- Top-level attribute shorthand: when a module contains none of the reserved keys (`imports`, `options`, `config`, `disabledModules`, `_file`, `freeformType`, `meta`, `_class`, `key`), the remaining attrs are treated as `config` implicitly: `{ services.nginx.enable = true; }` equals `{ config.services.nginx.enable = true; }`. Mixing the shorthand with `config` or `options` in the same attrset is an error ([lib/modules.nix](https://github.com/NixOS/nixpkgs/blob/master/lib/modules.nix)).
- `_file` (path or string) attaches a source location to all definitions in the module, improving error messages. Importing a module by path sets it automatically; only write it in inline modules.
- `_class` declares the module class (for example `"nixos"`, `"homeManager"`, `"darwin"`, `"service"`, `"nixosTest"`); evaluators that pass `class` to `evalModules` reject mismatched modules ([lib/modules.nix line 473](https://github.com/NixOS/nixpkgs/blob/master/lib/modules.nix)).

Module function arguments come from three sources:

| Argument | Source |
|---|---|
| `lib`, `config`, `options`, `pkgs` (NixOS), `modulesPath` | provided by the evaluator |
| `specialArgs` attrset of `evalModules` | every module of that evaluation, and available to `imports`. A plain `types.submodule` does NOT receive it |
| `_module.args.<name>` inside a module | per-module args passed down the `imports` tree only; submodules do NOT inherit them from their parent |

Use `specialArgs` for values that `imports` needs, such as flake `inputs`. Use `_module.args` for other shared values ([importing-modules.section.md](https://nixos.org/manual/nixos/unstable/#sec-importing-modules)).

Why `imports` cannot depend on `config`: `imports` are resolved before evaluation of `config` begins, because the imports themselves define what `config` may contain. Referencing `config` in `imports` yields infinite recursion; lib/modules.nix detects this common case and throws a hint. Conditional behavior belongs in `mkIf` inside `config`, not in conditional imports.

## Declaring options

```nix
options.services.example = {
  enable = lib.mkEnableOption "the example daemon";
  package = lib.mkPackageOption pkgs "example-daemon" { };
  port = lib.mkOption {
    type = lib.types.port;
    default = 8080;
    example = 9090;
    description = "TCP port to listen on.";
  };
};
```

- `mkEnableOption <desc>` declares `enable = mkOption { type = types.bool; default = false; }` with description "Whether to enable \<desc\>." ([lib/options.nix](https://github.com/NixOS/nixpkgs/blob/master/lib/options.nix)).
- `mkPackageOption pkgs <name-or-attrpath> { nullable?; default?; example?; extraDescription?; pkgsText?; }` declares a `types.package` option defaulting to `pkgs.<name>`; pass a list like `[ "python3Packages" "pytorch" ]` for nested attr paths. Set `nullable = true` for packages that may be absent.
- `description` strings are markdown. Keep descriptions short; use `example` instead of embedding usage in prose. Never restate the default value in the description; documentation tooling shows it. For multi-line markdown in library code, `lib.literalMD` marks a string as pre-rendered markdown.
- `defaultText = lib.literalExpression "pkgs.hello"` when the default is not printable as Nix (packages, functions).
- `internal = true` marks the option as developer-only. `visible = false` hides the option and its sub-options from the manual (`"shallow"` hides only sub-options, `"transparent"` hides the option but not sub-options); `readOnly = true` makes multiple definitions an error (merging forbidden); set `apply = f` to transform the final merged value (e.g. `lib.toLower`).

## Types table

All under `lib.types` ([lib/types.nix](https://github.com/NixOS/nixpkgs/blob/master/lib/types.nix)):

| Type | Meaning |
|---|---|
| `bool`, `int`, `ints.positive`, `ints.between <a> <b>`, `port`, `float`, `str`, `nonEmptyStr`, `path`, `package`, `enum [ ... ]` | scalars; `port` is 0-65535 |
| `lines` | string merged by concatenating with newline; right type for text fragments appended across modules |
| `separatedString sep` | string merged by joining with `sep`; `lines` is literally `separatedString "\n"` |
| `listOf t` | list merged by concatenation |
| `attrsOf t` | attrset merged keywise, values merged as `t`; values must exist during evaluation |
| `lazyAttrsOf t` | like `attrsOf` but lazy in values; use when values reference `config` heavily to avoid infinite recursion (cost: some type errors surface later) |
| `attrs` | untyped attrset, shallow-merged with `//` (a second definition of a nested key REPLACES the first, it does not deep-merge) |
| `anything` | untyped; attrset values deep-merge keywise like `attrsOf`, functions pass through; the right choice for free-form user data |
| `submodule <module>` | nested option tree; the module gets its own `config`, `options`, `lib`, and `name` arguments |
| `submoduleWith { modules; specialArgs; class?; }` | submodule with extra modules/args; needed to pass `specialArgs` into the submodule |
| `deferredModule` | a module value not yet applied; compose deferrable fragments (used for `imports`-like values inside config) |
| `either a b` | union; shallow-checked, first matching type wins for merge semantics |
| `oneOf [ ... ]` | `either` over a list |
| `nullOr t` | `null` or `t`; defining the option both `null` and non-null is an error, there is no null-identity merge |
| `pathInStore` | a path that must be inside the Nix store |
| `externalPath` | absolute path not in the store, for host paths that must not be copied into the store |
| `attrTag { tag1 = option; ... }` | tagged union: exactly one attr must be defined; enables proper discrimination where `either`/`oneOf` cannot |
| `coercedTo from f to` | accept `from`, map through `f`, then check as `to`; use for backwards-compatible shorthands like `port = 8080` coerced to `{ port = 8080; }` |
| `nonEmptyListOf t`, `attrListOf t` | list variants: non-empty list; list of single-key attrsets (`[ { name = "x"; value = 1; } ]` style) |
| `fileset` | a lib.fileset file set, merged with `fileset.unions` |
| `shellPackage` | a derivation that has a `shellPath` attribute (shells) |
| `pkgs` | the whole nixpkgs package set, for options that take a pkgs value |
| `json`, `toml` | types for format-serializable values, the same types used by `pkgs.formats.json`/`toml` |
| `functionTo t`, `raw`, `unspecified`, `singleLineStr`, `passwdEntry t` | special-purpose |

`either`/`oneOf` trap: composite types `attrsOf` and `submodule` both shallow-match all attrsets, so `either (attrsOf int) (submodule {...})` never uses the submodule branch. When you need true discrimination, use `attrTag` or split into separate options ([lib/types.nix](https://github.com/NixOS/nixpkgs/blob/master/lib/types.nix)).

## Merging and priorities

Every definition carries a priority; lower number wins. Defaults ship as constants:

| Function | Priority | Use |
|---|---|---|
| `mkOverride <n>` | arbitrary | general mechanism |
| `mkOptionDefault` | 1500 | option defaults |
| `mkDefault` | 1000 | values users should easily override |
| plain definition | 100 | normal user config |
| `mkForce` | 50 | beat other user config |
| `mkVMOverride` | 10 | `virtualisation` test/VM adjustments |

Only the definitions with the lowest priority number merge. A plain list definition therefore replaces a `mkDefault` list, and a `mkForce` list replaces all plain ones. The order modifiers `mkOrder <n>`, `mkBefore` (order 500), `mkAfter` (order 1500) control concatenation order for `lines`, `listOf`, `separatedString` ([lib/modules.nix](https://github.com/NixOS/nixpkgs/blob/master/lib/modules.nix)).

- `mkIf cond { ... }` pushes the condition down to every definition inside; definitions in the false branch do not exist. When a fragment list mixes plain fragments with conditional ones, combine them with `mkMerge`: `config = mkMerge [ { a = 1; } (mkIf cond { b = 2; }) ];`. A bare list in `config` is an error.
- `mkIf` vs `if`: an `if` at the attrset level forces evaluation of the condition before merging, and the whole attrset vanishes. Use `if` only when the condition depends on nothing under `config`; otherwise prefer `mkIf`, which evaluates lazily per-definition.
- `mkAliasOptionModule [ "old" "path" ] [ "new" "path" ]` silently forwards definitions of the old option to the new one. `mkRenamedOptionModule` additionally warns. `mkRemovedOptionModule` errors with a migration message. All live in `lib` and are placed in `imports` of the module that owns the new option ([lib/modules.nix line 2081](https://github.com/NixOS/nixpkgs/blob/master/lib/modules.nix)).
- `disabledModules = [ "services/networking/foo.nix" ]` (paths relative to `modulesPath`, or module keys) removes a NixOS module from the evaluation so you can replace it wholesale with your own import ([replace-modules.section.md](https://nixos.org/manual/nixos/unstable/#sec-replace-modules)).

## RFC 42 settings pattern

For programs whose config format is Nix-representable (JSON, YAML, TOML, INI), declare a structured `settings` option instead of string templating ([settings-options.section.md](https://nixos.org/manual/nixos/unstable/#sec-settings-options)):

```nix
{ config, lib, pkgs, ... }:
let
  cfg = config.services.example;
  format = pkgs.formats.yaml { };
in
{
  options.services.example.enable = lib.mkEnableOption "the example daemon";
  options.services.example.settings = lib.mkOption {
    type = lib.types.submodule {
      freeformType = format.type;
      options.port = lib.mkOption {
        type = lib.types.port;
        default = 8080;
        description = "TCP port.";
      };
    };
    default = { };
    description = ''
      Configuration for example-daemon, see
      the [configuration reference](https://example.com/config) for supported values.
    '';
  };

  config = lib.mkIf cfg.enable {
    environment.etc."example/config.yaml".source =
      format.generate "example-config.yaml" cfg.settings;
  };
}
```

Note: the `environment.etc` part only evaluates inside NixOS; in standalone `lib.evalModules` use `settings` declaration alone, since `environment` is not declared there.

- `freeformType = format.type` accepts arbitrary keys validated by the format's type while declared `options` inside still get docs, defaults and type checking.
- `pkgs.formats.*` includes `json`, `yaml` (1.1 default, plus `yaml_1_1`, `yaml_1_2`), `toml`, `ini`, `iniWithGlobalSection`, `keyValue`, `javaProperties`, `hocon`, `libconfig`, `xml`, `plist`, `php`, `elixirConf`, `pythonVars`, `systemd`, `nixConf`, `lua`, `gitIni`, `hcl1`, `cdn`, `configobj` ([pkgs/pkgs-lib/formats.nix](https://github.com/NixOS/nixpkgs/blob/master/pkgs/pkgs-lib/formats.nix)). Each is a function of an attrset parameter (often empty) returning `{ type, generate }`.
- `settings = { }` as default lets users pure-merge; the generated file reflects exactly `cfg.settings`. NEVER concatenate free-text `extraConfig` when a format exists; offer both only for non-representable formats.

## Assertions and warnings

```nix
config = {
  assertions = [
    {
      assertion = !(cfg.enable && cfg.port < 1024 && cfg.user == "root");
      message = "services.example: privileged ports require running as root.";
    }
  ];
  warnings = lib.optional (cfg.legacyOption != null)
    "services.example.legacyOption is deprecated; use services.example.settings instead.";
};
```

Assertions failing anywhere in the tree abort evaluation of the whole configuration; they are not per-module local. Keep messages actionable: name the option, state the conflict, show the fix.

## Full service module template

```nix
{ config, lib, pkgs, ... }:
let
  cfg = config.services.example;
  format = pkgs.formats.yaml { };
in
{
  options.services.example = {
    enable = lib.mkEnableOption "the example daemon";
    package = lib.mkPackageOption pkgs "example-daemon" { };
    settings = lib.mkOption {
      type = format.type;
      default = { };
      description = "Daemon configuration.";
    };
    extraArgs = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      description = "Extra command-line arguments.";
    };
  };

  config = lib.mkIf cfg.enable {
    systemd.services.example = {
      description = "Example daemon";
      wantedBy = [ "multi-user.target" ];
      after = [ "network.target" ];
      serviceConfig = {
        ExecStart = lib.concatStringsSep " " (
          [ "${lib.getExe cfg.package} --config ${format.generate "example.yaml" cfg.settings}" ]
          ++ cfg.extraArgs
        );
        Restart = "on-failure";
        DynamicUser = true;
        StateDirectory = "example";
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
        NoNewPrivileges = true;
        ProtectKernelTunables = true;
        ProtectControlGroups = true;
        RestrictAddressFamilies = [ "AF_INET" "AF_INET6" ];
      };
    };
  };
}
```

- `lib.getExe pkg` expands to the `meta.mainProgram` binary path; never interpolate `${pkg}/bin/<name>` when the program name is the package's `mainProgram`. On nixpkgs master (27.05pre) `getExe` throws when `meta.mainProgram` is unset; use `lib.getExe' pkg "<binary>"` for an explicit binary name, which works everywhere.
- `DynamicUser = true` allocates a transient user; combine with `StateDirectory` (maps to `/var/lib/<name>`) for writable state. Add fixed `User`/`Group` in `serviceConfig` only when the daemon cannot cope with a dynamic user.
- For secrets, prefer `LoadCredential = "name:/path/to/secret"` (or `LoadCredentialEncrypted`), which copies the file into `$CREDENTIALS_DIRECTORY` at runtime, over reading world-readable paths. See deployment-secrets.md for sops/agenix wiring.
- The unit restarts when the configuration changes, because `ExecStart` contains the store path of the generated file. When the service reads a stable path such as `/etc/example.yaml`, add the generated file to `restartTriggers`, or to `reloadTriggers` when the service supports reloading.

## Modular services (`system.services`)

Status: new in NixOS 25.11, in development, unstable API ([modular-services](https://nixos.org/manual/nixos/unstable/#modular-services)). A modular service is a `_class = "service"` module defining manager-agnostic options like `process.argv` instead of `systemd.services.*`; NixOS instantiates it through `system.services.<name>`:

```nix
# consumer side
{
  system.services.my-instance = {
    imports = [ pkgs.some-app.services.some-service-module ];
    # override service options here
  };
}
```

```nix
# portable service module
{ config, options, lib, ... }:
{
  _class = "service";
  config = {
    process.argv = [ (lib.getExe config.foo.program) ];
  }
  // lib.optionalAttrs (options ? systemd) {
    # systemd-only definitions, ignored on non-systemd managers
  };
}
```

Guard manager-specific definitions with `options ? systemd` so the module also loads in home-manager, nix-darwin, or other evaluators. The NixOS integration and a compliance suite live in `pkgs.testers.modularServiceCompliance` ([testers.chapter.md](https://nixos.org/manual/nixpkgs/unstable/#tester-modularServiceCompliance)).

## Standalone evaluation, submodule args, recursion

`lib.evalModules` evaluates modules without NixOS:

```nix
let
  eval = lib.evalModules {
    modules = [ ./my-module.nix ];
    specialArgs = { inherit pkgs; };
    class = "service"; # optional; rejects modules with mismatched _class
  };
in
{
  inherit (eval) config options;
}
```

`eval.options.<path>.definitionsWithLocations` lists every definition with file and line, invaluable for "where is this value set" debugging.

Submodule arguments: a submodule receives `name` (the attribute name under `attrsOf`) and its own `config`, but neither the outer `specialArgs` nor the outer `_module.args`. An unknown argument fails with `attribute '<name>' missing`. Pass arguments with `types.submoduleWith { modules = [ ... ]; specialArgs = { ... }; }`. A submodule can also read an outer value through its lexical scope, for example an outer `cfg`. Name the inner argument set differently, because an inner `config` argument shadows the outer one.

Common infinite recursion causes in modules:

- `config` referenced in `imports` (detected, throws a hint).
- Option default depends on the final value of the same option (`default = cfg.x` inside the option declaring `x`).
- Reading `config` through strict `builtins.attrValues`/`concatMap` over attrs fed back into the same tree.
- Comparing options via `==` where one side is derived from the other.

## Inspecting evaluated config

- In `nix repl` after `:lf .` on a flake: evaluate `nixosConfigurations.<host>.config.<path>` and `nixosConfigurations.<host>.options.<path>.definitionsWithLocations` to see values and exactly which modules set them.
- `options.<path>.files` lists only the files contributing definitions. For non-flake or standalone evaluation, write a small `evalModules` probe file and evaluate with `nix eval --file`.
