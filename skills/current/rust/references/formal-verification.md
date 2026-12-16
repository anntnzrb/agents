# Formal verification

Read when the task asks for proofs, or the repository contains `cfg(kani)`, `kani::`, `verus!`, `#[verus_spec]`, a `vstd` dependency, or `[package.metadata.kani]` or `[package.metadata.verus]`. [self-check]

## Section index

- [Choose the tool](#choose-the-tool)
- [Adoption boundary](#adoption-boundary)
- [Specifications](#specifications)
- [Kani](#kani)
- [Verus](#verus)
- [Report](#report)

## Choose the tool

| Need | Tool |
| --- | --- |
| Panic freedom, overflow, bounds, and pointer validity of small functions over all inputs up to a bound | Kani |
| Unsafe code paths that need a symbolic check across all inputs | Kani, plus Miri for aliasing |
| Concrete counterexamples to turn into regression tests | Kani |
| Properties for unbounded inputs, loop and type invariants, state machines, and optimized versus reference equivalence | Verus |
| Data races and interleavings | loom; neither prover |

- MUST default to Kani for bounded checks and escalate to Verus only when a bound cannot carry the claim. The tools are complementary; a project may use both. [self-check]
- MUST keep Kani harnesses and Verus proofs on separate functions or modules unless a fixture in the project shows both tools accept the same item. [self-check]
- MUST keep conventional tests, proptest, Miri, and mutation testing. A proof covers its stated property under its assumptions, not the remaining behavior. [self-check]

## Adoption boundary

- MUST obtain a project decision before adding Kani or Verus to a repository that lacks them. Without one, report candidate targets and the property each would prove, and stop. [self-check]
- MUST have a human declare `cfg(kani)` or `cfg(verus_only)` in the human-owned `unexpected_cfgs` check-cfg list and add any proof CI job. Report the needed change instead of editing lint tables. [unexpected_cfgs; governance-check]
- MUST keep the prover toolchains out of `rust-toolchain.toml`. Kani installs its own pinned nightly; Verus requires the Rust version its release pins. [self-check]
- MUST pin exact prover versions: `cargo install --locked kani-verifier --version <X>` then `cargo kani setup`, and a Verus release whose `vstd` version matches exactly. [Kani; cargo-verus]

## Specifications

- MUST state complete properties. Pair every success postcondition with what success means, and prove that valid inputs succeed and invalid inputs fail. A function that returns `None` everywhere satisfies a spec that only constrains `Some`. [self-check]
- MUST compute reference results independently of the implementation, for example in a wider integer type, Verus `int`, or a naive reference function. [self-check]
- NEVER weaken a specification, add an assumption, reduce a bound, disable a check, or edit executable code to make a proof pass. Report the counterexample or the blocked proof instead. [self-check]
- MUST seed a deliberate defect into the function under proof at least once and observe the proof fail before claiming the proof detects that defect. Revert the defect. [self-check]

## Kani

- MUST put harnesses under `#[cfg(kani)]`, for example `#[cfg(kani)] mod verification`, including harnesses under `tests/`. Use `cargo kani --tests` when harnesses need dev-dependencies. [Kani; cargo check]
- MUST give each harness that reaches a loop an explicit `#[kani::unwind(N)]`. N is the maximum iteration count plus one. NEVER pass `--no-unwinding-checks`; a result holds only when every unwinding assertion passes. [Kani]
- MUST state each bound in the harness name or doc comment and report it as a limit of the claim. Check more than one bound when the code branches on size. [self-check]
- MUST guard every `kani::assume`, `kani::any_where`, and bounded input with a `kani::cover!` that is `SATISFIED`. Treat `UNREACHABLE` assertions and unsatisfied covers as vacuous until explained. Use `cargo kani --coverage -Z source-coverage` to find over-constrained harnesses. [Kani]
- NEVER use `#[kani::should_panic]`; the zero-panic policy applies to proof harnesses. [governance-check]
- NEVER pass `--no-default-checks`, `--no-memory-safety-checks`, `--no-overflow-checks`, `--no-undefined-function-checks`, `--prove-safety-only`, or `-Z restrict-vtable` in proof runs. They narrow the checked property or are unsound. [Kani; self-check]
- MUST treat `-Z` features (function and loop contracts, stubbing, quantifiers, concrete playback, autoharness) as unstable. Use them only when the project already enables them, and treat every `#[kani::stub]` as an assumption to report. Run quantifiers with symbolic bounds under `#[kani::solver(z3)]`. [Kani]
- MUST convert each failing counterexample into an ordinary deterministic regression test with the concrete values. `-Z concrete-playback --concrete-playback=print` prints them. [Kani; cargo test]
- MUST keep Miri for unsafe code. Kani does not check aliasing rules, data races, or unwinding, and analyzes concurrent code as sequential. [Kani; Miri]

## Verus

- MUST know that Verus verifies only code inside `verus!` or annotated with `#[verus_spec]` or `#[verus_verify]`; everything else is unchecked. Prefer `#[verus_spec]` on existing executable functions to keep native Rust syntax, and `verus!` for spec and proof functions. [Verus]
- MUST run proofs with `--no-cheating` forwarded to the selected crates only: `cargo verus verify --fwd-verus-args-to roots -- --no-cheating`. It rejects `assume`, `admit`, `external_body`, and `assume_specification` outside `#[verus::trusted]` code and rejects flags that skip checks. The default forwards Verus arguments to every verified crate, including dependencies such as `vstd`. [Verus]
- MUST run the full `cargo verus verify` before reporting; `cargo verus focus` skips re-verifying dependencies. [Verus]
- MUST confine trusted assumptions to small modules marked `#[verus::trusted]` and list each one in the report. NEVER add `#[verus::trusted]`, `external_body`, or `assume_specification` to make a proof pass. [Verus; self-check]
- MUST guard only `use` statements and configuration attributes with `cfg(verus_only)`. Conditional executable code lets verified and compiled behavior diverge. [Verus; self-check]
- MUST NOT enable the `vstd` `allow_panic` feature. `vstd` then requires every panic to be provably unreachable, matching the zero-panic policy. [Verus]
- MUST run with `-V check-api-safety` when public APIs that unverified callers use carry `requires` clauses. Prefer `ensures P ==> Q` or a checked wrapper over preconditions on public items. [Verus]
- MUST keep verification fast: split proofs, use `assert ... by`, and fix triggers before raising `--rlimit`. NEVER set `--rlimit` high or infinite to force a slow proof through. [Verus; self-check]
- MUST check feature support before choosing Verus: async, I/O, user `Drop`, `Debug`, function pointers, `Pin`, and standard-library locks are unsupported, and `vstd` specs target the Verus-pinned Rust version. [Verus]

## Report

- MUST report the exact proof command, tool version, each harness or proof with its result, every bound, assumption, stub, and trusted item, and which properties remain unproven. Report proofs as unrun when the tool is missing. [self-check]
