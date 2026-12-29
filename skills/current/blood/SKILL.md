---
name: blood
description: "Use when writing, running, testing, or porting Blood code: .blood files, package.blood, Blood scripts, compiler errors, or version upgrades."
license: AGPL-3.0-or-later
---

# Blood

Blood is a compiled language with effects, typed errors, and refined types. It is pre-1.0 and changes often, so do not write its syntax from memory or from another language. Read the documentation bundled with the installed compiler, then start from a recipe that `verify` has run.

## Public entrypoint

```text
uv run --script <skill-dir>/scripts/cli.py <command> [args]
```

| Command | Use |
| --- | --- |
| `doctor [--online]` | Show the compiler version, the path of its bundled docs, Clang, and which version the recipes were verified with. `--online` also checks for a newer release |
| `check-script FILE...` | Check and lint every definition in single-file scripts, run their tests, and build `main` |
| `verify` | Run every recipe and anti-pattern on the installed compiler. The first run downloads packages |

## Workflow

1. Run `doctor` in the project directory. If Blood or Clang is missing, report it. Do not install a toolchain unless the user asked for one.
2. Read upstream's `SKILL.md` in the docs directory that `doctor` prints. Follow its version of the language. For idioms, open `examples/idioms.blood` there. For a diagnostic, check its `references/errors.md` and `references/traps.md`. If the docs are missing, use `blood guide list` to find the matching topic. If that fails too, read `skills/blood/` and `docs/guide/` in `https://github.com/anomalyco/blood` at the tag `vX.Y.Z` of the installed version.
3. Pick a recipe from this skill's `cookbook/`. If `doctor` reports a version mismatch, run `verify` before copying a recipe.
   - A task that needs only `std` is a single-file script. Start from `cookbook/scripts/`.
   - A task that needs a Blood package such as `toml` or `yaml`, several files, or property tests is a package. Start from `cookbook/<recipe>/`.
4. Before implementing a helper, check `blood guide packages` and the compiler's `references/packages.md` if present. Look up signatures in the docs directory's `std.sig` or `pkg.sig` with a targeted search such as `rg '^fn std\.sys\.Fs\.' <docs-dir>/std.sig`. In a project, use `blood map --sig 'std.sys.Fs.*'` or `blood show --docs NAME`.
5. Write the code with the rules in this skill's `references/patterns.md`.
6. Run the finish gate, then run the program once with real input:
   - Script: `check-script FILE`.
   - Package: `blood check`, `blood lint`, `blood test`, and `blood build <entry> -o <temp-dir>/<name>` for each program. Blood refuses some programs only when it builds them, so the first three can pass on code that cannot run.
   - Run these commands one at a time in a checkout. A second `blood` command can stop the first with `source was superseded by a newer owner`. That is not a fault in the code: run the stopped command again.

Running a script is not a check. `blood FILE.blood` compiles only the code that `main` reaches and ignores errors in the rest.

## Limits

- Blood's TLS and crypto packages are unaudited, and its release notes say not to use them in production. Write HTTPS clients in another language unless the user accepts that risk.
- Pin the compiler with `toolchain: "X.Y.Z"` in `workspace.blood`, or in `package.blood` when there is no workspace. A single-file script has no pin and uses whichever compiler runs it.
- Do not upgrade the compiler to fix an error. Upgrade only when asked, with `references/upgrading.md`.
- Never commit built binaries or `.blood/` directories. Blood caches compiled scripts outside the project.

## When this skill is wrong

If a recipe fails, or a rule here disagrees with the compiler, trust the compiler and finish the user's task. Then repair the skill's source with `MAINTENANCE.md`, or report the exact mismatch when you cannot edit the source.

## Required follow-up reads

| Need | Read | When |
| --- | --- | --- |
| Patterns, anti-patterns, and traps | `references/patterns.md` | Before writing or reviewing Blood code |
| Script that reads input and reports errors | `cookbook/scripts/totals.blood` | Writing a single-file script |
| Script that runs other programs | `cookbook/scripts/run_command.blood` | Calling an external command |
| Decoding untrusted JSON, with tests | `cookbook/report/main.blood` | Reading JSON written by people, tools, or models |
| In-memory and property tests | `cookbook/report/main_tests.blood` | Writing tests |
| Shared state file, contracts, and a file lock | `cookbook/state/main.blood` | Several processes write one file |
| Model checking a protocol | `cookbook/state/main_tests.blood` | Proving a lock, queue, or retry design |
| Parallel work with a deadline | `cookbook/scan/main.blood` | Walking trees or doing CPU-heavy work |
| Using a Blood package | `cookbook/config/main.blood` and `cookbook/config/package.blood` | Adding a dependency |
| Changing compiler versions | `references/upgrading.md` | Upgrading Blood or fixing breakage after an upgrade |
| Repairing or refreshing this skill | `MAINTENANCE.md` | `verify` fails, or `doctor` shows a compiler newer than the recipes |
