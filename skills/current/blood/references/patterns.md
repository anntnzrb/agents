# Blood patterns and anti-patterns

The bundled docs own the syntax. This file holds the choices they leave open and the mistakes that agents made while porting real scripts.

## Contents

- [Design](#design)
- [Data from outside](#data-from-outside)
- [Errors and exit codes](#errors-and-exit-codes)
- [Effects](#effects)
- [Files and processes](#files-and-processes)
- [Tests and proofs](#tests-and-proofs)
- [Refused by the compiler](#refused-by-the-compiler)
- [Accepted but wrong](#accepted-but-wrong)
- [Porting a script](#porting-a-script)

## Design

- Mark every item and field `pub` or `priv`. An unmarked item is public.
- Make wrong states impossible to build. Use an `enum` instead of several `bool` fields, and a refined type such as `type Port = u64 where self >= 1 && self <= 65_535` instead of a comment.
- Use `Option` for a missing value. Never use 0, -1, or an empty string to mean "unknown".
- Put a rule that links several fields or states in one function, with `requires` and `ensures` when callers can break it.
- Keep decisions in pure functions. Let a thin outer function do the reading, the clock, and the writing.

Contracts and refined types are checked while the program runs. They stop bad data but do not prove that it cannot occur. Use the tools in [Tests and proofs](#tests-and-proofs) for that.

## Data from outside

- Decode JSON straight into a `@derive(std.Json)` struct whose fields have refined types. The decoder refuses missing fields, wrong types, and values out of range.
- Give a field a default only when "missing" has a real meaning. A default of 0 hides damage.
- After decoding, check rules that span fields, such as a rate that must match its counts. No single field type can catch those.
- An optional refined value needs an `@std.Json(transparent)` wrapper struct. See `Seconds` in `cookbook/report/main.blood`.
- Report a bad value with `bad.format_in(text)`. It names the field and what was expected.
- To build a refined value from untrusted input, use `Port.check(n)`, which returns an `Option`. `Port(n)` stops the program on a bad value, so use it only for values you already know are valid.

## Errors and exit codes

- Name a package's error type `Error`, make it an `enum`, and give it one `describe` function for people.
- Turn each outside failure into one of your errors once, where it happens. After that, pass it on with `?`.
- `main` returns `u8`: 0 for success, 1 for failure. Print errors to stderr with `std.sys.Stdio.eprintln`.
- Name every error in the `catch` of `main`. An uncaught failure prints only the error's type, not its fields.
- Parse arguments with `@derive(cli.Command)` and `cli.parse`, and end the `catch` with `usage => cli.report(usage)`. It handles `--help` and usage errors.
- Do not end a `catch` with an arm that ignores the error. If one bad input may be skipped, count it and name it on stderr.

## Effects

- Give each function the exact services it uses in `needs`. Never list one "to be safe": the list tells a reader what the function can touch.
- Let `main` declare `needs`. Host layers are then connected automatically.
- Use `provide` for host layers only in `main` and in tests.
- Set `caps` in each workspace member. Omitting it allows all host capabilities. Give a parser dependency `caps: []`. A function can still use services its caller supplies through `needs`.
- Review any transitive `Grant` that `blood pkg add` requests before adding it to `workspace.blood` or a standalone `package.blood`. A direct dependency's `caps` alone cannot grant that access.

## Files and processes

- Replace a file with `std.sys.Fs.write_atomic` or `std.sys.Fs.write`. Both rename a finished copy into place, so a reader never sees half of it.
- Use `write` for power-loss durability. On POSIX it preserves an existing regular file's permission bits and creates new files with mode `0600`. `write_atomic` skips `fsync` and replaces even a private file with mode `0644`. The process umask restricts both creation modes.
- Lock shared state with `std.sys.Fs.lock_path_within`, then `defer std.sys.Fs.Lock.release(move held)` on the next line. The kernel frees the lock if the process dies.
- Never build a lock from "create a file, and delete it when it looks old". Two processes can both delete it and both enter. `cookbook/state/main_tests.blood` demonstrates this failure.
- `lock_path_within` locks a hidden file beside the path, such as `.counter.json.lock`, so replacing the data file does not drop the lock. The lock file stays on disk. Never delete it.
- When reading saved state, treat a missing file as empty. Treat a damaged file as an error unless the state can be rebuilt: `cookbook/state` starts over because its limit is only a cache, but the same choice would reset a counter to 0. Always report other read errors, because writing after one can erase good state.
- Run programs with `std.sys.command` and a list of arguments, and set `timeout_ns`. Do not build shell strings.
- `std.os.args()[0]` is the first argument, not the program name.
- `blood FILE.blood ARGS` passes every argument to the script, including a leading `--`. `blood run FILE.blood -- ARGS` removes that `--`.

## Tests and proofs

- Put tests for a package in `*_tests.blood`. A single-file script keeps its tests at the end of the file, where `check-script` runs them.
- Test programs with in-memory layers: `std.sys.MemFs`, `std.sys.Stdio.Capture`, `std.sys.Clock.Test`, and `std.tasks.Tasks.Deterministic`. They need no temporary files and no real waiting.
- Test the failure paths too. `std.sys.Stdio.Full` simulates a full disk or closed pipe.
- Use `verify.property` for a rule that must hold for any input. It samples inputs, so it finds bugs but proves nothing.
- Use a `verify.Model` when processes can interleave. It explores every reachable state of the model and can prove a design. The proof covers the model, not the code or the kernel.

## Refused by the compiler

Each file in `cookbook/refused/` holds one habit from another language that does not compile. The first line names the diagnostic, and the comment gives the fix.

| Habit | Diagnostic | File |
| --- | --- | --- |
| `let mut` | `old_syntax` | `let_mut.blood` |
| `x as u64` | `syntax_error` | `as_cast.blood` |
| `"a" + b` on text | `invalid_operator` | `string_plus.blood` |
| Failing without `fails` | `unhandled_failure` | `undeclared_failure.blood` |
| Printing without `needs` | `service_wiring` | `undeclared_effect.blood` |
| A helper that provides `std.sys.Host` | `service_wiring` | `host_in_helper.blood` |
| Skipping an enum case in `match` | `non_exhaustive_match` | `missing_case.blood` |
| Using a value after `move` | `use_after_move` | `use_after_move.blood` |
| Changing a borrowed parameter | `cannot_mutate_immutable_borrow` | `write_to_borrow.blood` |
| Forgetting to release a lock | `linear_not_consumed` | `unreleased_lock.blood` |
| Storing a closure that captures | `unsupported closure` | `stored_closure.blood` |
| `Option` of a refined type in JSON | `derive_attr` | `optional_refined_json.blood` |

Three more frequent refusals:

- `non_exhaustive_match` in a `catch`: matching one `kind` of `std.sys.IoError` leaves the others uncovered. End with `_ => ?` to pass them on.
- `untyped_literal`: a counter such as `let n = 0` has no type yet. Write `let n: u64 = 0`.
- `syntax_error` for a `///` comment that documents nothing: use `//` for the comment at the top of a script.

A refusal can also be a compiler bug. When code follows the bundled docs and is still refused, often with `unsupported ownership` and a rule such as `UseUninit` or `LenderKilled`, search `https://github.com/anomalyco/blood/issues` for the rule before you redesign the program. Open issues often name a small rewrite that works, such as `names[i]` instead of a loop variable, or a loop body moved into its own function.

## Accepted but wrong

The compiler allows these:

- Running a script does not check code that `main` never reaches. Use `check-script`.
- Checks do not cover everything that building does, and a build covers only the code that `main` reaches. Test each function that `main` does not reach yet.
- A program that uses a function from a `*_tests.blood` file passes `check`, `lint`, and `test`, but does not build. Keep shared helpers out of test files.
- Integer conversions wrap instead of failing: `(-4).to_u64()` is a huge number. Reject or clamp first.
- `+`, `-`, and `*` stop the program on overflow. Use `checked_add` and similar when the input can be large.
- `v[i]` stops the program when `i` is out of range. Use `get_view` or `get_cloned`, which return an `Option`.
- `Map.get` and `Vec.get` copy the value. Use `get_view` to borrow it.
- `Map` and `Set` are open to slow-down attacks through chosen keys. Use `std.SecureMap` for keys from untrusted input.
- A refined type has no text form. Copy it into its base type to print it: `let n: u64 = port`.

## Porting a script

1. Keep the original runnable. Collect its real inputs, and write down which behavior is a contract and which is a bug.
2. Port the pure rules first, with tests.
3. Compare both versions on real inputs, then on generated and damaged ones. Compare output, stderr, and exit code.
4. Explain every difference: a bug in the port, a bug in the original, or a deliberate change. Fix the first, and report the others to the user instead of copying a bug silently.

Differences that real ports hit:

- Python's `sum` corrects rounding error, and a plain loop does not. The last digit can differ.
- Python's `strip` removes Unicode whitespace, so check non-ASCII input.
- Text may use CRLF line endings.
- PyYAML follows YAML 1.1, and Blood's `yaml` follows YAML 1.2. An unquoted `08`, `1e3`, or date can change type.
