# Nix Language Reference

Read this when writing or debugging Nix expressions: evaluation semantics, syntax traps, string context, lib functions, IFD, and what changed in Nix 2.30 through 2.36.

## Contents

- Evaluation model
- Syntax traps
- Functions and `@`-pattern defaults
- String context and dependency tracking
- `lib` functions worth knowing
- Source filtering: filesets vs `cleanSource`
- Import from derivation
- Impure builtins
- Best practices
- Experimental language features
- Lix language differences
- Nix 2.30 to 2.36 changes
- Idiom replacements

## Evaluation model

Nix is lazy: values are thunked and forced only when needed. Evaluation produces values in weak head normal form (WHNF): the outermost constructor is known, the contents may remain unevaluated.

- `builtins.seq x y` forces `x` to WHNF before returning `y`. `x` may still contain thunks inside.
- `builtins.deepSeq x y` recursively forces `x` fully before returning `y`. Use `builtins.deepSeq` only to surface errors early; it defeats laziness.
- `throw` aborts evaluation with a message; `builtins.trace msg x` prints and returns `x`. `builtins.tryEval` catches errors only to WHNF: `(builtins.tryEval { a = throw "deep"; }).success` is `true` because the attrset constructor itself evaluates fine; forcing `.a` afterwards still throws. Only errors in the outermost value are caught.

Eval time vs build time are separate worlds. Evaluation reads `.nix` files, fetches sources into the store, and produces `.drv` files. Building realizes derivations. Nothing you write in a builder script (bash, make) affects evaluation; nothing in evaluation can depend on build results except through IFD (see below).

Flake sources and `builtins.fetchTarball` results are copied to the store lazily since Nix 2.35: Nix hashes the input without copying first, and skips the store copy entirely when the source never ends up in a derivation attribute. Flakes still evaluate as if copied, and reading files through `self.outPath` works without counting as IFD (per [release notes](https://nix.dev/manual/nix/2.35/release-notes/rl-2.35.html)).

## Syntax traps

Function application binds tighter than every operator except attribute selection, and list elements are whitespace-separated. `f x - 1` is `(f x) - 1`, and `[ f x ]` is a two-element list `[ f, x ]`, not `[ (f x) ]`. Parenthesize applications in lists and operators.

Full precedence table (1 = tightest): selection `.` and `or` (1, no associativity), application (2, left), unary `-` (3), `?` (4), `++` (5, right), `*` `/` (6, left), `+` `-` and string/path concat (7, left), `!` (8), `//` (9, right), comparisons (10), `==` `!=` (11), `&&` (12), `||` (13), `->` implication (14, right), experimental pipes `|>` left `<|` right (15) ([operators reference](https://nix.dev/manual/nix/latest/language/operators.html)).

- `//` is shallow: it replaces top-level attributes of the left set wholesale. `{ a.b = 1; } // { a.c = 2; }` is `{ a.c = 2; }`. For deep merging use `lib.recursiveUpdate`.
- `rec` scoping: `let a = 1; in rec { a = a; }` is infinite recursion because `rec` bindings shadow outer names and refer to themselves. Prefer `let` over `rec` ([nix.dev best practices](https://nix.dev/guides/best-practices.html#rec-expression)).
- `with` is not a module import. `with scope; expr` only adds attributes as a fallback for unbound variables, and any lexical binding (`let`, lambda parameter, `@`-pattern) shadows it, even one outside the `with`. Between two nested `with` scopes, the inner one wins. For example, `let x = 1; in with { x = 2; }; x` is `1`, not `2`. Whether a name resolves to the `with` scope therefore depends on every enclosing binder, so a `let` added later silently hijacks it. Avoid `with` except in the narrowest scopes (`meta`, `buildInputs`) and prefer explicit `inherit` ([nix.dev](https://nix.dev/guides/best-practices.html#with-scopes)).
- Indented strings (`''...''`) strip from each line a number of spaces equal to the minimal indentation of the string as a whole, disregarding empty lines; whitespace after the opening `''` on the first line is ignored if the line has no other text. Prefixed tab characters are never stripped. Escape rules differ from double-quoted strings: `''${` escapes a dollar-curly (whereas in `"..."` it is `\${`), `''` inside is written `'''`, a literal `$` is `''$`, and `''\n`, `''\r`, `''\t` are newline, CR, tab ([string literals](https://nix.dev/manual/nix/latest/language/string-literals.html)).
- A path literal like `./foo` or `<nixpkgs>` is a first-class *path* value, not a string. Interpolation and derivation attributes copy it into the store (recursively) and yield the store path. `builtins.toString ./foo` does not copy; it yields the absolute source path without context, which a sandboxed build cannot read. `/foo` + `/bar` concatenates paths; `"/foo" + ./bar` and `./foo + "/bar"` also work with mixed types.
- Interpolating a path into a string (`"${./src}"`) copies it to the store and attaches string context. You cannot interpolate a path whose store copy would fail (e.g. unreadable). Referencing the derivation output via `${pkgs.hello}` yields its output path and registers the dependency.
- `<nixpkgs>` lookup paths read `$NIX_PATH`, an external, per-machine impurity. NEVER use them in pinned or flake code; the equivalent inside flakes is a flake input. Under pure evaluation `builtins.nixPath` is empty and lookup paths do not resolve; use `builtins.nixPath` with `--impure` to inspect the effective entries ([lookup paths](https://nix.dev/guides/best-practices.html#search-path)).
- Bare URL literals (`https://example.com` without quotes) are deprecated per [RFC 45](https://github.com/NixOS/rfcs/pull/45) but still evaluate to a plain string in Nix 2.34 through 2.36. Nix 2.34 stabilized the `no-url-literals` experimental feature as lint settings `lint-url-literals`, `lint-short-path-literals`, and `lint-absolute-path-literals` (values like `warn` or `fatal`); migrate `warn-short-path-literals = true` to `lint-short-path-literals = warn` ([2.34 release notes](https://nix.dev/manual/nix/2.34/release-notes/rl-2.34.html)).

## Functions and `@`-pattern defaults

```nix
{ a, b ? 2, ... }@args:
args.a + b
```

- `args` is exactly the set that the caller passed. It NEVER contains defaults: `({ b ? 2, ... }@args: args) { a = 1; }` is `{ a = 1; }`. Use `b`, not `args.b`.
- `{a}: a` applied to a set missing `a` is an error unless `a` has a `?` default.
- `builtins.functionArgs f` maps each expected argument name to whether it has a default; it returns `{}` for functions without a set pattern. Nixpkgs `callPackage` uses this for automatic dependency injection.
- A function defined with an attrset pattern is not curried over individual attributes; missing keys with no defaults fail immediately.

## String context and dependency tracking

Every Nix string carries an invisible *string context*: the set of store paths and derivation outputs referenced in it. Context is attached by interpolation of paths and derivations and merged by concatenation. When a string with context is used in a derivation attribute, Nix records the referenced paths as build inputs; this is the entire dependency-tracking mechanism ([string context](https://nix.dev/manual/nix/latest/language/string-context.html)).

- `builtins.getContext s` inspects it; `builtins.appendContext s ctx` adds it; `builtins.unsafeDiscardStringContext` strips it (dangerous: references silently break).
- `builtins.unsafeDiscardOutputDependency drv.drvPath` keeps a reference to the `.drv` file without requiring its outputs to be built.
- Coercing a derivation to a string produces its output path with the output context, so `"${drv}"` in a builder script is a dependency.

## `lib` functions worth knowing

From the nixpkgs standard library ([functions library](https://nixos.org/manual/nixpkgs/stable/#sec-functions-library)):

Attrsets: `mapAttrs`, `mapAttrs'`, `filterAttrs`, `attrsToList`, `zipAttrs`, `recursiveUpdate` (deep merge), `mergeAttrsList`, `genAttrs`, `optionalAttrs` (gated attrs: `lib.optionalAttrs cond { x = 1; }`), `updateManyAttrsByPath`, `setAttrByPath`, `getAttrFromPath`, `concatMapAttrs`. `mapAttrsToList` is `attrValues`/`mapAttrs` composition helper for iteration.

Lists: `concatMap`, `flatten` (deep), `foldl'`, `imap0`/`imap1`, `filter`, `any`, `all`, `findFirst`, `optional`/`optionals` (`optional cond x` = `[x]` or `[]`; splice with `++`), `sort`, `unique` (order-preserving dedup: `lib.unique [ 3 1 2 1 ]` is `[ 3 1 2 ]`), `sublist`, `take`/`drop`, `last`/`init`, `head`/`tail` (fail on empty), `groupBy`, `zipListsWith`.

Strings: `concatStringsSep`, `concatMapStringsSep`, `splitString`, `escapeShellArg`, `escapeShellArgs`, `hasPrefix`/`removePrefix`, `stringToCharacters`, `toUpper`/`toLower`, `replaceStrings` (parallel replacement, not sequential), `versionAtLeast`, `versions.splitVersion`.

`lib.fileset`: typed source-tree combinators that never copy more than needed. Functions in nixpkgs 26.11: `toSource { root; fileset; }`, `union`/`unions`, `intersection`, `difference`, `fileFilter` (predicates like `file.name`, `file.hasExt`, `file.type`), `gitTracked`/`gitTrackedWith`, `fromSource` (reuse a store path as fileset), `maybeMissing` (tolerate absent paths), `toList`, `isFileset`, `empty`, and `trace`/`traceVal` for debugging. `toSource` errors when the fileset includes files outside `root` ([fileset library](https://nixos.org/manual/nixpkgs/stable/#sec-functions-library-fileset)).

`lib.getExe drv` resolves to `"${drv}/bin/${meta.mainProgram}"`. In nixpkgs 26.11, when `meta.mainProgram` is missing it falls back to the derivation name with a deprecation warning ("We'll assume that the main program has the same name for now"); in unstable (27.05pre) missing `meta.mainProgram` is a hard error telling you to use `lib.getExe'` instead. `lib.getExe' drv "name"` picks a specific binary without any fallback ([lib.meta](https://nixos.org/manual/nixpkgs/stable/#function-library-lib.meta.getExe)). Prefer these over `"${drv}/bin/name"` strings in modules and scripts.

`lib.cli`: in nixpkgs 26.11 the names are `toCommandLine`, `toCommandLineGNU` (lists of arguments) and `toCommandLineShell`, `toCommandLineShellGNU` (shell-escaped strings), converting attrsets to GNU-style CLI args. `toGNUCommandLine` and `toGNUCommandLineShell` remain as deprecated aliases; they warn since nixpkgs 25.11 ([cli.nix](https://github.com/NixOS/nixpkgs/blob/master/lib/cli.nix)).

`lib.fix f` is a fixpoint combinator: `lib.fix (self: { a = 1; b = self.a + 1; })`. `lib.makeExtensible` builds an extensible fixpoint attrset supporting overlays: `lib.makeExtensible (self: { ... })` yields a set with `.extend (self: super: { ... })`. This is the overlay mechanism behind nixpkgs package sets.

`lib.pipe x [ f g h ]` applies functions left to right: `h (g (f x))`. The replacement for chains of nested application, independent of the experimental operator.

`lib.generators`: `toINI`, `toJSON`, `toYAML`, `toKeyValue` produce config file text. `lib.generators.mkLuaInline` marks raw Lua for `toLua`. `lib.literalExpression` is only for option documentation.

## Source filtering: filesets vs `cleanSource`

- `builtins.path { path; filter?; name?; }` copies a path applying `filter` (a function `path -> type -> bool`). `builtins.filterSource` is the legacy standalone form.
- `lib.cleanSource` removes editor/VC cruft; `lib.cleanSourceWith { src; filter; }` composes. `lib.sourceFilesBySuffices`, `lib.sourceByRegex` filter by suffix or regex.
- Prefer `lib.fileset` for new code: composable, lazily evaluated, errors are local, and `toSource` guarantees the result contains only the selected files. `cleanSource` compositions are stringly and error-prone.
- Common trap: filtering removes a directory the build system expects (e.g. `.git` needed by a version script). Debug with `lib.fileset.trace`.

## Import from derivation

IFD is any read of the filesystem through a store path during evaluation: `import`, `builtins.readFile`, `readDir`, `readFileType`, `pathExists`, `filterSource`, `builtins.path`, `hashFile`, or `scopedImport` applied to a derivation output ([IFD documentation](https://nix.dev/manual/nix/latest/language/import-from-derivation.html)). Evaluation pauses, builds the derivation, resumes. Costs:

- The single-threaded evaluator serializes builds that would otherwise be parallel.
- Evaluation cannot finish before building starts, so no full build plan or up-front cache lookups.
- In flakes, IFD still works but breaks pure caching patterns; some CI setups forbid it.

Mitigate: keep the read small and early, or restructure so the generated content is consumed at build time (write it with `writeText`+ substitution instead of `readFile`). Detect IFD in CI with the `trace-import-from-derivation` setting (added in Nix 2.30) or ban it with `allow-import-from-derivation = false` ([2.30 notes](https://nix.dev/manual/nix/2.30/release-notes/rl-2.30.html)).

## Impure builtins

These read ambient state and behave differently or fail under pure evaluation (flake default). Probed behavior in pure mode: `builtins.currentSystem` and `builtins.currentTime` error as "attribute missing", `builtins.getEnv` returns `""` instead of reading the environment, `builtins.nixPath` is `[]`, `builtins.storePath` fails, `<nixpkgs>` lookups do not resolve, and `builtins.fetchTarball`/`fetchGit` without a hash or locked rev fail. Pass the system explicitly or read `pkgs.stdenv.hostPlatform.system`. In pure evaluation mode `builtins.fetchurl` requires a `sha256` argument; impure unhashed `fetchurl` fetches live and caches by `tarball-ttl`. Prefer flake inputs or `pkgs.fetch*` fetchers, which produce fixed-output derivations and are pure.

## Best practices

From [nix.dev best practices](https://nix.dev/guides/best-practices.html):

- Always quote URLs.
- Avoid `rec`; use `let` or explicit self-reference via a named attrset.
- Avoid `with` at file top level; use `let inherit (pkgs) a b; in`.
- Never rely on `<nixpkgs>` in real code; pin inputs with flakes or `npins`.
- When importing nixpkgs for reproducibility, pass explicit `config` and `overlays` because the top-level impurely reads `~/.config/nixpkgs`: `import <nixpkgs> { config = {}; overlays = []; }` for pinned demos only.

## Experimental language features

Pipe operators: `value |> f` (left pipe, left-assoc) and `f <| value` (right pipe, right-assoc), both precedence 15. `a |> b` is `b a` and `a <| b` is `a b`. The experimental feature flag differs by implementation: CppNix uses `pipe-operators` (plural) in `extra-experimental-features` ([operators](https://nix.dev/manual/nix/latest/language/operators.html#pipe-operators)), while Lix uses `pipe-operator` (singular), per the [Lix manual](https://docs.lix.systems/manual/lix/stable/language/operators.html). Do not depend on them in nixpkgs code; use `lib.pipe` instead.

Other experimental features in Nix 2.36 include `external-builders`, `blake3-hashes`, `verified-fetches`, `ca-derivations`, `dynamic-derivations` and more. The former `no-url-literals` experiment is stabilized as lint settings in 2.34. Dynamic derivations (`builtins.outputOf`) remain behind `dynamic-derivations` + `ca-derivations` ([experimental features](https://nix.dev/manual/nix/latest/development/experimental-features.html)).

## Lix language differences

Expressions that evaluate on CppNix can fail or mean something else on Lix, because Lix turns legacy syntax anti-features into deprecations or errors with a `--extra-deprecated-features` escape hatch that CppNix does not have ([Lix 2.92 through 2.96 release notes](https://docs.lix.systems/manual/lix/stable/release-notes/release-notes.html)):

- Parser errors on Lix: `ancient-let` (the `let { body = ...; }` form), `rec-set-overrides` (`__overrides`), mixed-rec attrset merges, dynamic attributes in `rec` sets, floats without a leading zero (`.123` must be `0.123`), and token concatenation without whitespace like `foo"1"2` or `0a`. `or` as an identifier is deprecated in favor of making `or` a proper keyword.
- CR or CRLF line endings and NUL bytes in strings are rejected since Lix 2.93; files must use `\n` exclusively.
- Broken indented-string indentation and unknown string escapes (e.g. `\f`) produce warnings.
- Lix removed the `recursive-nix`, `impure-derivations`, `dynamic-derivations`, and `fetch-closure` experimental features: `__impure` derivations and `builtins.fetchClosure` hard-fail. Do not use them in anything that might evaluate on a Lix machine.
- `builtins.warn` exists in CppNix since 2.23 and in Lix since 2.95; CppNix 2.36 added support for unindented multi-line messages.

Portable advice: write plain modern syntax (quote URLs, leading zeros, whitespace between tokens, no `rec` tricks) and everything evaluates on both implementations.

## Nix 2.30 to 2.36 changes

| Change | Since |
|---|---|
| `__json` hack for structured attrs deprecated; use `__structuredAttrs = true` with `builtins.derivation` | [2.30](https://nix.dev/manual/nix/2.30/release-notes/rl-2.30.html) |
| Stack-sampling eval profiler: `--eval-profiler flamegraph --eval-profile-file` | 2.30 |
| `builtins.sort` switched to PeekSort; the previous implementation was unreliable if the comparator is not a strict weak ordering | 2.30 |
| Value representation shrank; evaluation uses about 20% less memory | 2.30 |
| `build-cores = 0` auto-detects cores and passes real count via `NIX_BUILD_CORES` | [2.31](https://nix.dev/manual/nix/2.31/release-notes/rl-2.31.html) |
| `warn-short-path-literals` warns on `foo/bar` path literals; write `./foo/bar` | 2.31 |
| Parallel GC marking speeds up evaluation substantially | 2.31 |
| `builtins.stringLength` constant time | [2.33](https://nix.dev/manual/nix/2.33/release-notes/rl-2.33.html) |
| `nix repl` supports `inherit`, nested attr paths like `foo.bar.baz = 1;`, and multiple bindings per line | [2.34](https://nix.dev/manual/nix/2.34/release-notes/rl-2.34.html) |
| `lint-url-literals` / `lint-short-path-literals` / `lint-absolute-path-literals` settings replace the `no-url-literals` experiment | 2.34 |
| Sources copied to the store lazily | [2.35](https://nix.dev/manual/nix/2.35/release-notes/rl-2.35.html) |
| `builtins.getFlake` accepts path values | 2.35 |
| `revCount` of git fetchers computed lazily; pass explicit `revCount` or `shallow = true` to skip | 2.35 |
| Primop docs now carry time complexity info | 2.35 |
| Start of infinite recursion shown in error messages | [2.36](https://nix.dev/manual/nix/2.36/release-notes/rl-2.36.html) |
| `builtins.warn` supports unindented multi-line messages | 2.36 |
| `builtins.pathExists` no longer swallows access errors | 2.36 |
| Error traces show attribute selection and definition sites, and list derivations being instantiated | 2.36 |

## Idiom replacements

| Anti-pattern | Prefer |
|---|---|
| `with pkgs; [ curl jq ]` in wide scopes | `builtins.attrValues { inherit (pkgs) curl jq; }` or explicit references |
| `rec { a = 1; b = a + 2; }` | `let a = 1; in { inherit a; b = a + 2; }` |
| `<nixpkgs>` | flake input or pinned `fetchTarball` |
| `import <nixpkgs> {}` for pinned builds | `import <pin> { config = {}; overlays = []; }` |
| Nested `?` checks before a deep access | `x.y.z or <default>`, or `lib.attrByPath <path> <default> x` when the path is a value |
| `lib.fold` (throws since 26.11) | `lib.foldr`, or `lib.foldl'` for a strict left fold |
| `{ a.b = 1; } // { a.c = 2; }` expecting deep merge | `lib.recursiveUpdate` |
| `src = builtins.toString ./src` | `src = ./src` or a fileset. The `toString` form names a host path that the sandbox cannot read |
| `filterSource` chains | `lib.fileset` combinators |
| `"${pkgs.hello}/bin/hello"` in module options | `lib.getExe pkgs.hello` |
| `f (g (h x))` chains | `lib.pipe x [ h g f ]` |
| `builtins.seq` to surface errors | `builtins.deepSeq` (or `lib.deepSeq`) when contents must be forced |
| `stdenv.lib` | `lib` (removed; always use the top-level `lib`) |
| `lib.cli.toGNUCommandLineShell` | `lib.cli.toCommandLineShell` |
