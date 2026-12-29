# Blood skill maintenance

Maintainer procedure, not loaded by SKILL.md. Run it when `verify` fails, when `doctor` shows a compiler newer than the recipes, or when the `upstream` workflow opens a drift issue for this skill.

Work on the skill's source, never on a copy that sync installed. In this file `<skill-dir>` is the source directory. Follow `docs/skills.md` in the source repository.

## What keeps the skill current

| Part | Kept current by |
| --- | --- |
| Syntax, `std`, packages, and diagnostics | The compiler. `doctor` finds the docs bundled with the installed version, so the skill holds no copy |
| Recipes in `cookbook/` | `verify` checks, lints, tests, and builds them |
| Anti-patterns in `cookbook/refused/` | `verify` fails when one compiles or is refused for another reason |
| Prose in `SKILL.md` and `references/` | A person or agent, with the review below |
| Release tracking | `UPSTREAM.json`, compared daily by the `upstream` workflow |

`release` in `UPSTREAM.json` is the version that the recipes were last verified with. `doctor` reads it. Do not copy that version anywhere else in the skill.

## Refresh for a new release

1. Install the new compiler without changing the user's default, for example with `blood toolchain install X.Y.Z`, or unpack the release archive into `<temp-dir>` after checking its SHA-256 sum. Put it first on `PATH`.
2. Run `uv run --script <skill-dir>/scripts/cli.py verify`.
3. Repair each failure with the bundled docs of that version:
   - A recipe is refused: read its diagnostic, then `UPGRADE.md` and `api-diff.txt`. Use the new idiom, not the smallest edit that compiles. Do not delete a test to pass.
   - An anti-pattern now compiles: the language changed. Delete the file and its row in `references/patterns.md`, and simplify recipes that worked around it.
   - An anti-pattern is refused with another code: update its first line and its row.
4. Read the upstream diff of `docs/guide` and `skills/blood` between the pinned and the new release. Update prose only where it contradicts the new version. Delete a rule once the bundled docs state it.
5. Recheck [Facts that verify cannot see](#facts-that-verify-cannot-see).
6. Set `release`, `commit`, and both tree hashes in `UPSTREAM.json`. Do this only after `verify` passes on that release.
7. Run the skill gates and the final authoring review.

## Add a lesson

Add a recipe, trap, or anti-pattern only after it cost someone time in real code.

1. Reproduce it with the installed compiler.
2. If the compiler refuses it, add a small file to `cookbook/refused/` with `// expect: CODE` on the first line, and a row in `references/patterns.md`.
3. If the compiler accepts it, add one line under "Accepted but wrong", with the fix.
4. If the bundled docs already explain it clearly, change nothing.

## Facts that verify cannot see

| Fact | Used in | How to check |
| --- | --- | --- |
| Running a script ignores errors in code that `main` does not reach | `SKILL.md`, `references/patterns.md` | Run a script with an unused function `priv fn f() -> u64 { "x" }`. It exits 0 |
| `check`, `lint`, and `test` can pass on a program that does not build | `SKILL.md`, `references/patterns.md`, `scripts/cli.py` | Call a function from `main_tests.blood` in `main`. Only `blood build` refuses it |
| A second command in one checkout can stop the first | `SKILL.md` | Run `blood test` and `blood check` together in a package. One can exit 2 with `superseded by a newer owner` |
| The TLS and crypto packages are unaudited | `SKILL.md` | The warning at the top of `UPGRADE.md` |
| Contracts are checked at run time | `references/patterns.md` | Build a function whose `ensures` fails for one input. Only a call with that input stops |
| `write_atomic` skips `fsync`, and `write` uses it and creates files with mode 0600 | `references/patterns.md` | `blood show --docs std.sys.Fs.write_atomic std.sys.Fs.write` |
| Bundled docs are in `share/skill` beside the compiler, or in `share/blood/skill` in the Windows archive | `scripts/cli.py` | `doctor` prints the path. List the Windows archive's files |
| `blood guide` reads `share/guide/`, so it fails when `share/` is missing | `SKILL.md` | Copy a toolchain without `share/` and run its `blood guide list`. It reports `no installed guide directory found` |
| `blood test` without any test prints `refused : no matching tests` and a summary with `picked=0` | `scripts/cli.py` | Run `check-script` on a script without tests. It exits 0 |
| `blood FILE.blood -- ARGS` passes the `--` to the script | `references/patterns.md`, `cookbook/scripts/run_command.blood` | Run `run_command.blood` with and without the `--` |
