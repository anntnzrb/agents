# Sources

## Section index

- [Guidelines and agent evidence](#guidelines-and-agent-evidence)
- [Compiler and Cargo](#compiler-and-cargo)
- [Safety and performance](#safety-and-performance)
- [Gate tools](#gate-tools)
- [Books and essays](#books-and-essays)
- [Reference repositories](#reference-repositories)

Read when checking provenance, refreshing the skill, or resolving conflicting advice. [self-check]

This log consolidates the full-reading evidence supplied for the skill on 2026-10-16. Each entry records the resource, read date, status, and the decisions it shaped. The book's EPUB reading supersedes the initial access failure in the essay log. Configuration-value URLs for a fixture repository and the crates.io registry are not reading resources.

## Guidelines and agent evidence

### Microsoft Pragmatic Rust Guidelines

URL: https://microsoft.github.io/rust-guidelines/
Read date: 2026-10-16. Status: read in full.

- Standard Rust types, documented APIs, and compiler checks constrain agent mistakes.
- Flat workspaces, sans-I/O domain crates, and thin adapters define ownership boundaries.
- Deliberate override: M-PANIC-ON-BUG does not apply. Non-test code retains zero panics because agents can game invariant claims.
- Deliberate override: M-ERRORS-CANONICAL-STRUCTS yields to per-operation `#[non_exhaustive]` thiserror enums. A crate-wide struct with `kind()` is acceptable only when a public library would otherwise repeat many near-identical enums.
- Boxed immutable strings save descriptor space, not 33% of string data. The 24-to-16-byte handle change matters for many small strings.

### Microsoft single-file agent guide

URL: https://microsoft.github.io/rust-guidelines/agents/all.txt
Read date: 2026-10-16. Status: read in full.

- The concatenated guide supplies the M-* identifiers used to route API, macro, async, and documentation checks.
- Reasoned `#[expect]`, structured tracing, canonical public paths, and public docs improve maintainability.
- Yield points, buffer reuse, and measured allocation changes shape the async and performance checks.
- Deliberate overrides match the Microsoft guidelines above. Zero panics wins over M-PANIC-ON-BUG. Modular operation enums win over canonical crate-wide error structs except for the narrow public-library repetition case.

### Rust API Guidelines

URL: https://rust-lang.github.io/api-guidelines/checklist.html
Read date: 2026-10-16. Status: read in full.

- Standard conversion, constructor, getter, and iterator names make APIs predictable.
- Newtypes hide representation, while trait bounds belong on operations that require them.
- Destructors never panic; blocking or fallible teardown needs an explicit alternative.
- Collection traits, sealed traits, common derives, and non-empty `Debug` are concrete API checks.
- Examples propagate with `?`, and documentation records failure and safety obligations.

### Cloudflare foundations agent guidance

URL: https://github.com/cloudflare/foundations/blob/main/AGENTS.md
Read date: 2026-10-16. Status: read in full.

- Fatal Clippy checks, Nextest, feature combinations, and OpenSSL avoidance support strict gates.
- Bounded feature-depth checks are useful subsets when the project accepts their limited scope.
- Deliberate override: boxed runtime errors and anyhow-based library runtime APIs are rejected. Libraries retain concrete typed errors.
- Deliberate override: new crates use edition 2024 rather than the guide's Rust 2021 target.

### BeautifulRust

URL: https://github.com/morganlinton/BeautifulRust. The baseline commit is pinned in `UPSTREAM.json`.
Read date: 2026-10-30. Status: read in full (skills, lints, benchmark).

- The porting skill supplies the port-tests-first procedure, construct mapping, proportionality limits, and porting notes in porting.md.
- Characterization tests before refactoring and quirk preservation shape the refactor rules.
- `max-fn-params-bools = 0` and `string_add` turn single bool switches and `+` string building into lint failures.
- Deliberate override: its `expect_used = "allow"`, panic-on-bug policy, and local `#[expect]` suppressions are rejected; zero panics and escape-hatch-only expectations remain.
- Its cross-agent benchmark shows the largest gains on review and porting tasks, and one regression caused by an ambiguous reference example.

### RustEvo

URL: https://github.com/SYSUSELab/RustEvo
Read date: 2026-10-16. Status: read in full.

- API-evolution tasks demonstrate that model memory is insufficient for current crate usage.
- Behavioral changes can preserve compilation while breaking correctness, motivating behavior tests as well as `cargo check`.
- Version-specific retrieved documentation improves results, supporting the locked-version documentation requirement.

## Compiler and Cargo

### Clippy lint index

URL: https://rust-lang.github.io/rust-clippy/master/index.html
Read date: 2026-10-16. Status: read in full.

- The source redirects to the canonical Clippy master index at https://clippy.rust-lang.org/master/index.html.
- Deny groups require curated restriction additions; enabling all restriction lints introduces contradictory requirements.
- `cfg_not_test`, `non_zero_suggestions`, and `ignore_without_reason` reinforce anti-gaming and domain-type policy after pinned-toolchain validation.
- Master documentation can describe unreleased lints. The installed 1.100.1 lint inventory wins over the research log.
- Broad public-enum and union-representation restriction additions are deliberately excluded; policy checks cover the required error and FFI cases.

### Clippy configuration

URL: https://doc.rust-lang.org/clippy/lint_configuration.html
Read date: 2026-10-16. Status: read in full.

- Test exemption keys confine permitted test panics and indexing without allowing debug leftovers.
- `avoid-breaking-exported-api = false` keeps public APIs subject to configured checks.
- Method restrictions can enforce project-specific clock and unbounded-channel rules, while generic policy remains a self-check until configured by a human.
- Compiler MSRV comes from `Cargo.toml`; duplicating it in Clippy config creates drift.

### rustc lints

URL: https://doc.rust-lang.org/rustc/lints/index.html
Read date: 2026-10-16. Status: read in full.

- Lint levels distinguish deny from forbid; pure crates use forbid for unsafe code.
- `unfulfilled_lint_expectations` catches obsolete expectations after a defect disappears.
- `unsafe_op_in_unsafe_fn` keeps unsafe operations explicit even inside unsafe functions.
- `unused_crate_dependencies`, `unused_results`, and `single_use_lifetimes` have costs unsuitable for the baseline; cargo-machete handles unused dependencies.

### Cargo manifest lint tables

URL: https://doc.rust-lang.org/cargo/reference/manifest.html#the-lints-section
Read date: 2026-10-16. Status: read in full.

- Tool-specific lint tables distinguish rustc from Clippy settings.
- Lower-priority groups permit curated individual overrides, so deny groups use priority -1.
- Cargo caps dependency lints separately from the local package, supporting command-local fatal workspace checks.

### Cargo workspace lint inheritance

URL: https://doc.rust-lang.org/cargo/reference/workspaces.html#the-lints-table
Read date: 2026-10-16. Status: read in full.

- Root workspace lint declarations need explicit member inheritance.
- A member with `[lints] workspace = true` cannot combine it with local manifest lint overrides.
- Crate attributes can tighten pure-crate unsafe policy while justified exceptions remain restricted to approved paths.

### Edition 2024 guide

URL: https://doc.rust-lang.org/edition-guide/rust-2024/index.html
Read date: 2026-10-16. Status: read in full.

- Unsafe extern blocks and unsafe export attributes make foreign obligations explicit.
- References to mutable statics are rejected; safe synchronization or justified raw access replaces them.
- Environment mutation is unsafe because process-wide thread synchronization cannot be assumed.
- Resolver 3, formatting style, temporary scopes, and lifetime capture require version-specific migration checks.
- `Future` and `IntoFuture` belong to the edition's prelude.

### Rust releases

URL: https://github.com/rust-lang/rust/blob/master/RELEASES.md
Read date: 2026-12-16. Status: read in full through 1.100.1.

- Release coverage in the reading log spans the relevant stable history through 1.100.1.
- Rust 1.100.1's release date is 2026-11-27. The 2026-11-25 commit or manifest date is not its release date.
- Rust 1.100 stabilized the never type, custom allocators, `str::trim_prefix` and `trim_suffix`, and `core::mem::DropGuard`, made `Infallible` an alias of `!`, and changed Cargo's intermediate build directory layout; tools locate artifacts through Cargo's JSON messages.
- Language and library features from 1.80 to 1.100 that replace crates or manual code feed the modern idioms table in `types-and-apis.md`: let chains (1.88), `if let` guards and `cfg_select!` (1.95), `assert_matches!` (1.96), async closures (1.85), precise capturing (1.82), trait upcasting (1.86), `File::lock` (1.89), `io::pipe` (1.87), `strict_*` integers and `Duration::from_mins` (1.91), and `DropGuard` with the never type (1.100).
- The crates.io `rust-lang/std-replacement-data` dataset, which cargo-deny's `[bans.std-replacements]` consumes, maps crates such as `cfg-if`, `scopeguard`, `fs2`, `fd-lock`, `os_pipe`, `home`, `num_cpus`, `matches`, `lazy_static`, and `once_cell` to their standard-library replacements. Read on 2026-12-16.
- Clippy's modernization lints, including `manual_let_else`, `uninlined_format_args`, `manual_div_ceil`, `manual_midpoint`, `manual_abs_diff`, `manual_is_multiple_of`, `io_other_error`, `non_std_lazy_statics`, `legacy_numeric_constants`, and `manual_pop_if`, sit in the denied pedantic, style, and complexity groups. Checked against rust-clippy at commit 5693171 on 2026-12-16.
- Cargo 1.100 added `[lints.cargo]` with a warn-by-default `cargo::unused_dependencies`. It skips `[dev-dependencies]` and reports only selected packages, so cargo-machete stays the unused-dependency gate.
- Return-type notation is not stable in the pinned toolchain.
- Stabilized `LazyLock`, `core::error::Error`, reasoned expectations, and raw-reference syntax replace older dependencies and unsafe idioms.

## Safety and performance

### ANSSI Secure Rust Guidelines

URL: https://anssi-fr.github.io/rust-guide/
Read date: 2026-10-16. Status: read in full.

- Checked arithmetic and preserved build profiles prevent release-only overflow behavior.
- Unsafe modules require lifecycle, aliasing, and raw-ownership arguments beyond local syntax checks.
- FFI uses portable C types, raw input pointers, checked integer conversions, and paired allocation ownership.
- Destructors cannot guarantee security-critical completion, and they never panic.
- Direct and transitive dependency vetting remains necessary even when application code is safe Rust.

### The Rustonomicon

URL: https://doc.rust-lang.org/nomicon/
Read date: 2026-10-16. Status: read in full.

- Unsafe soundness depends on all code that can affect private module invariants.
- Safe leaks mean memory safety must not rely on a destructor running.
- References require validity immediately; uninitialized storage belongs in `MaybeUninit` with raw field access.
- Unsafe collections preserve initialized-prefix and allocation invariants during unwinding, including panicking user callbacks.
- Zero-sized types, variance, and pointer provenance require explicit treatment in custom owners.

### Rust Atomics and Locks

URL: https://marabos.nl/atomics/
Read date: 2026-10-16. Status: read in full.
Read via the site's redirect to https://mara.nl/atomics/.

- Acquire/Release publication establishes the required happens-before relationship; Relaxed does not publish other data.
- Independent counters and non-publishing flags can use Relaxed with a documented argument.
- Standard locks and channels precede custom synchronization, whose interleavings require loom tests.
- Condition variables need predicate loops, and compare-exchange loops must tolerate spurious failure.
- SeqCst is not a substitute for understanding the protocol, overriding the handoff's original default-ordering advice.

### The Rust Performance Book

URL: https://nnethercote.github.io/perf-book/
Read date: 2026-10-16. Status: read in full.

- Representative release benchmarks and profiles precede optimization.
- Buffer reuse, pre-sizing, safe iteration, and measured layout changes often remove allocation and bounds costs.
- `BufWriter` needs explicit checked flushes because its destructor discards flush errors.
- Batch output should lock once, and expensive logging arguments should be avoided when disabled.
- The boxed-string saving is 8 bytes of handle on 64-bit targets, not a general data-memory percentage or universal size threshold.

## Gate tools

### cargo-deny

URL: https://embarkstudios.github.io/cargo-deny/
Read date: 2026-10-16. Status: read in full.

- Advisories, bans, licenses, and sources are separate failure domains, all required by the gate.
- Version 0.20 configuration uses current keys, excluding removed advisory and license options.
- `[bans.std-replacements]` with documented `scope` and `level` checks crates superseded by the standard library.
- Duplicate versions remain warnings that need review, while source exceptions and advisory ignores remain human-owned.
- Optional workspace and build-script policy can strengthen the graph without agents broadening trust to pass a check.

### cargo-mutants

URL: https://mutants.rs
Read date: 2026-10-16. Status: read in full.

- `--in-diff` reads a unified diff file, correcting the handoff's abbreviated command.
- Missed mutations indicate missing behavioral checks; baseline failures, timeouts, and unviable changes are different outcomes.
- Nextest integration does not execute doctests, so doctests need a separate gate and ordinary tests must catch relevant mutations.
- Skips, regex filters, baseline overrides, and synthetic-mutation lint configuration need protected governance, not agent discretion.
- In-place mutation runs belong only in disposable environments because they modify source files during execution.

### cargo-nextest

URL: https://nexte.st
Read date: 2026-10-16. Status: read in full.

- Process-isolated unit and integration execution supports fast workspace checks.
- Doctests are excluded, requiring separate `cargo test --doc` execution with all features and a locked dependency graph. The gate selects library packages so binary-only workspaces remain applicable.
- Repository profiles live under `.config/nextest.toml`, which belongs to the protected configuration boundary.
- Fail-fast behavior, partitions, and reporting are project configuration choices rather than reasons to skip tests.

### Kani

URL: https://github.com/model-checking/kani at commit 43434091158fb9abbcd9ab218bd9b048098b5996 (release 0.68.0)
Read date: 2026-12-16. Status: user documentation under `docs/src`, `CHANGELOG.md`, `AGENTS.md`, and the driver argument and unstable-feature definitions read.

- Bounded proof harnesses complement tests for small critical logic. Results hold only when every unwinding assertion passes (`docs/src/soundness.md`).
- `#[cfg(kani)]` separates proofs from normal builds, including harnesses under `tests/`, and `cfg(kani)` needs a check-cfg declaration (`docs/src/usage.md`).
- `SUCCESS` can be vacuous; `UNREACHABLE` checks and unsatisfiable or unreachable `kani::cover` results expose over-constrained harnesses, and source coverage finds them (`docs/src/verification-results.md`, `docs/src/faq.md`).
- Kani does not check aliasing, data races, or invalid values by default, analyzes concurrent code as sequential, and treats `--restrict-vtable` as a known soundness issue, so Miri and loom remain required.
- Contracts, loop contracts, stubbing, quantifiers, concrete playback, and autoharness are `-Z` unstable features (`kani_metadata/src/unstable.rs`). Symbolic-bound quantifiers need an SMT solver such as Z3.
- `cargo install --locked kani-verifier` then `cargo kani setup` installs a pinned nightly under `~/.kani`, separate from the project toolchain. `#[kani::should_panic]` exists but conflicts with the zero-panic policy, and governance already rejects it.

### Diesel

URL: https://github.com/diesel-rs/diesel at commit 07ae7f46c14180bf90a840b236cf43c9c70b4afc (`diesel` 2.4.1, `diesel-async` 0.10.1)
Read date: 2026-12-16. Status: README, `CHANGELOG.md` through 2.4.0, crate docs and feature flags in `diesel/src/lib.rs`, `sql_query` and `dsl::sql` docs, SQLite connection configuration and transactions, `diesel_migrations`, `diesel-async` README and `SyncConnectionWrapper`, Diesel CLI arguments and default `diesel.toml`, and print-schema snapshots read.

- The `table!` schema lets the query DSL reject wrong columns, types, joins, and backend-specific SQL at compile time; `print-schema` generates it, and `--locked-schema` fails CI when a migration would change it.
- `#[derive(Selectable)]` with `check_for_backend` checks model fields against the schema and shortens type errors (`diesel/src/lib.rs`).
- `sql_query` and `dsl::sql` accept arbitrary SQL text; values stay safe only through `.bind::<SqlType, _>()`.
- `diesel-async` moved into the Diesel repository and serves SQLite through `SyncConnectionWrapper`. Executing `BEGIN` as SQL text marks a connection broken for pools.
- `embed_migrations!` ships migrations in the binary, and each migration runs in its own transaction unless `metadata.toml` sets `run_in_transaction = false`.
- SQLite connections expose `immediate_transaction`, `set_foreign_keys_enabled`, `set_recommended_security_limits`, `set_defensive`, and WAL and busy-timeout configuration; `libsqlite3-sys` support extends to 0.41 in the unreleased changelog.
- The `table!` expansion carries its own `allow` attributes for generated items, so the generated module may trip strict workspace lints.

### Verus

URL: https://github.com/verus-lang/verus at commit 6e62e815b857ca4f1749e0bdad1b3af997f6ce33 (release 0.2026.12.13.c2ee748, `vstd` 0.0.0-2026-12-13-1030)
Read date: 2026-12-16. Status: README, INSTALL, CONTRIBUTING, the guide chapters on guarantees, trusted code, project setup, erasure, attribute syntax, feature support, integers, overflow, debugging, and LLM use, plus `rust_verify` configuration and `cargo-verus` sources read.

- Verus checks only code inside `verus!` or under `#[verus_spec]` and `#[verus_verify]`, and the guarantee is only as strong as the specification (`verus-guarantees.md`).
- `--no-cheating` rejects `assume`, `admit`, `external_body`, and `assume_specification` outside `#[verus::trusted]` code, and rejects flags that skip checks (`tcb.md`, `rust_verify/src/config.rs`).
- `cfg(verus_only)` may guard only imports and configuration attributes; conditional executable code verifies one behavior and compiles another (`erasure.md`).
- `vstd` requires panics to be provably unreachable unless the `allow_panic` feature is enabled (`vstd/pervasive.rs`).
- `cargo verus` forwards arguments after `--` to all verified crates by default and to roots with `--fwd-verus-args-to roots`; `focus` skips dependency re-verification (`cargo_verus.md`, `cargo-verus/src/cli.rs`).
- Verus pins its own Rust release, `vstd` versions must match the Verus release exactly, and async, I/O, user `Drop`, `Debug`, function pointers, `Pin`, and standard-library locks are unsupported (`features.md`).
- Verus' own LLM guidance requires a cheat checker because agents add assumptions, change specifications, or raise resource limits to force proofs (`llmforverusproof.md`).

## Books and essays

### Effective Rust

URL: https://effective-rust.com/
Read date: 2026-10-16. Status: read in full.

- Newtypes and `From` or `TryFrom` encode distinctions and conversions.
- Public dependency types need deliberate API exposure and compatibility management.
- Default trait methods reduce required primitives, and equality and hashing laws need coordinated implementations.
- Additive features, minimal visibility, deterministic tests, and dependency review keep workspaces composable.
- No-panic destructors and allocator-matched FFI cleanup reinforce explicit ownership rules.

### Rust Design Patterns

URL: https://rust-unofficial.github.io/patterns/
Read date: 2026-10-16. Status: read in full.

- Split structs and use `mem::take` or `mem::replace` to solve borrow conflicts instead of cloning.
- Return consumed inputs on recoverable errors and freeze initialization-only mutation afterward.
- `Deref` is for pointer semantics, and unsafe belongs behind narrow module boundaries.
- Deliberate override: the global `RUSTFLAGS="-D warnings"` recipe is rejected. Clippy receives `-- -D warnings` only for its invocation.

### Rust for Rustaceans

URL: https://rust-for-rustaceans.com/
Read date: 2026-10-16. Status: provided by user (EPUB, read in full).

- Separate ownership and lifetimes rather than apply accidental `'static` bounds or clone around borrow errors.
- Auto-traits leak through private fields and opaque returns, so public promises need compile-time assertions.
- Non-generic inner functions reduce repeated monomorphization, and index-based graphs avoid shared-owner cycles.
- Explicit fallible close methods and named drop guards preserve resource lifecycles.
- `MaybeUninit`, raw references, and state publication after initialized writes preserve unsafe validity during unwinding.
- The supplied errata correct pointer and opaque-type assumptions: `Option<*mut T>` has no nullable-pointer niche guarantee, and `c_void` is not zero-sized.

### How to Test

URL: https://matklad.github.io/2021/05/31/how-to-test.html
Read date: 2026-10-16. Status: read in full.

- Black-box behavior, data-driven cases, and sans-I/O cores decouple tests from implementation.
- Shared `#[track_caller]` check helpers centralize useful failure reports.
- Unjoined background tasks destroy deterministic test lifecycles.
- Deliberate override: plain assertions without messages are rejected. `missing_assert_message` remains required.

### Large Rust Workspaces

URL: https://matklad.github.io/2021/08/22/large-rust-workspaces.html
Read date: 2026-10-16. Status: read in full.

- Virtual workspace roots and flat `crates/*` layouts expose crate boundaries.
- Crate and directory names match, preserving conventional `src/lib.rs` structure.
- Internal unpublished crates use version `0.0.0`, and repeated automation can live in an `xtask`.

### Parse, don't validate

URL: https://lexi-lambda.github.io/blog/2019/11/05/parse-don-t-validate/
Read date: 2026-10-16. Status: read in full.

- Parsing returns evidence in a refined value, while unit-returning validation discards that evidence.
- Strong parameter types make core operations total and remove repeated partial checks.
- Boundary parsing precedes core execution, preventing scattered validation of raw primitives.

### Modular Errors in Rust

URL: https://sabrina.jewson.net/blog/errors/
Read date: 2026-10-16. Status: read in full.
The original host failed DNS resolution. Read the live replacement at https://sabrinajewson.org/blog/errors and cross-checked the official source mirror at https://raw.githubusercontent.com/SabrinaJewson/sabrinajewson.github.io/main/src/blog/errors.md.

- Error types belong near each unit of fallibility rather than in a monolithic crate-wide enum.
- Cause chains, caller inspection, encapsulation, and non-exhaustive evolution need to coexist.
- `From` is appropriate only for unambiguous conversions that do not erase operation-specific meaning.
- Concise `Display` messages and boxed large concrete payloads keep errors useful and compact.
- This modular design deliberately takes precedence over Microsoft's default canonical error struct, with the narrow public-library repetition exception documented above.

### Using unwrap() in Rust is Okay

URL: https://blog.burntsushi.net/unwrap/
Read date: 2026-10-16. Status: read in full.
Read the canonical live mirror reached by redirect at https://burntsushi.net/unwrap/.

- Caller preconditions and internal invariants are distinct failure categories.
- Panics lack operational context suitable for callers and end users.
- An unwrap-only ban invites substitutions such as empty `expect` messages or indexing, motivating companion checks.
- Deliberate override: even proven-invariant `unwrap` remains forbidden in non-test code. Encode the invariant in types or return a concrete error to resist agent gate gaming.

### Async Rust

URL: https://oreil.ly/async-rust
Read date: 2026-10-17. Status: provided by user (EPUB, read in full).

- Concurrency and race-hazard unit tests must run under multi-threaded runtime flavors, as single-threaded cooperative executors mask data races and interleaving defects.
- Dedicated signal handling tasks isolated from blocking worker queues ensure graceful shutdowns complete reliably under saturation.
- Custom future poll implementations accessing shared state must use nonblocking `try_lock()` and register wakers to avoid stalling runtime worker threads.
- Deliberate overrides: the book's tolerance for mutex lock-unwrapping, detached background tasks, runtime environment variable mutation, and global mutable channel handles is rejected in favor of zero panics, structured lifecycles, and dependency injection.

### Zero To Production in Rust

URL: https://www.zero2prod.com/
Read date: 2026-10-17. Status: provided by user (EPUB, read in full).

- Log errors only when handled; never emit duplicate error logs at propagation sites when bubbling errors upstream with `?`.
- Bind integration test network services to port 0 and isolate database tests using freshly migrated, unique logical databases per test run.
- Propagate tracing span context into worker threadpools explicitly when offloading CPU-intensive tasks with `spawn_blocking`.
- Treat persistent database storage as an external boundary across time, using fallible parsing for domain types instead of panicking on historical records.
- Prevent authentication timing attacks by running constant-time dummy password hashing when an account identity does not exist.

## Reference repositories

### Architecture and testing examples

Choose an example by the failure it prevents. Follow each link to the reviewed revision.

| Source | Decision |
| --- | --- |
| [openai/codex](https://github.com/openai/codex/blob/128bc1f0bc7dbcade45d3452e3373738ee01598b/codex-rs/app-server-protocol/src/schema_fixtures_tests.rs#L18-L45) | Compare generated JSON and TypeScript against checked-in fixtures. Use a value comparison for a JSON-only client. |
| [rust-lang/cargo](https://github.com/rust-lang/cargo/blob/e88a5e96b787cac3682aab2eebcaeecf5859d8e6/crates/cargo-test-support/src/compare.rs#L179-L193) | Replace temporary roots with named placeholders. Keep meaningful path components and diagnostics visible. |
| [astral-sh/ruff](https://github.com/astral-sh/ruff/blob/91da9cefa4ea5c9582a03ee75846139db9425e34/crates/ruff_python_formatter/tests/fixtures.rs#L378-L403) | Format a complete file twice and check stability. A partial range can move after an edit. |
| [rust-lang/rust-analyzer](https://github.com/rust-lang/rust-analyzer/blob/271bcc0ad9d89541511fbd9288e8a613b53bafc5/crates/ide/src/lib.rs#L193-L206) | `AnalysisHost` applies changes and issues query snapshots. Decide whether a later change invalidates an earlier read. |
| [astral-sh/uv](https://github.com/astral-sh/uv/blob/4beab086383cda16c11141168a697f9ef11197db/crates/uv-normalize/src/package_name.rs#L79-L105) | Deserialize package names through the same parser that normalizes text input. |
| [BurntSushi/ripgrep](https://github.com/BurntSushi/ripgrep/blob/3e85c6c148fdce38a99ceeb9d2780dc7b03b4a4f/crates/searcher/src/sink.rs#L110-L129) | A sink can stop a search successfully. Only a failure skips the finish callback. Define both outcomes before extracting a callback. |
| [tokio-rs/tokio](https://github.com/tokio-rs/tokio/blob/33148bdf2273618f39f051b86594318b86b8965d/tokio/src/task/join_set.rs#L378-L396) | `JoinSet::shutdown` discards task outcomes. Drain with `join_next` when errors matter. Check the locked version before use. |
| [rustls/rustls](https://github.com/rustls/rustls/blob/96b105bced9febea2b8cf08c729e3c2fb0e019d9/rustls/src/builder.rs#L118-L161) | `ConfigBuilder` carries the required configuration step in its type. Use this for caller obligations known at compile time. |

### rust-lang/rust-analyzer

URL: https://github.com/rust-lang/rust-analyzer
Inspected: 2026-12-16 at commit db130ae0da07ba15026514812b6110f71eeb2b2b. `xtask/src/tidy.rs` unchanged since 2026-10-17.

- Never add `#[should_panic]` tests; non-test code does not panic, so tests assert `Result` and `Option` values.
- Add check-mode tests for generated code that fail when generated output is stale.
- Set an explicit working directory for subprocesses.

### astral-sh/uv

URL: https://github.com/astral-sh/uv
Inspected: 2026-12-16 at commit bd7d9e230dc8ebb521262766f2d1ed43cdf8d476. Lint tables and `.cargo/deny.toml` unchanged; `clippy.toml` added project identifiers only.

- Include the path in file-system errors through `fs-err` or explicit context.
- Redact credentials in URLs and secrets in `Debug`, `Display`, and logs.
- Inside private modules, mark crate-internal items `pub(crate)` to satisfy `unreachable_pub`.

### astral-sh/ruff

URL: https://github.com/astral-sh/ruff
Inspected: 2026-12-16 at commit c5c13cf103163f2a53aaa161e23717678a09f10b. Added `[workspace.lints.cargo]` allowing `redundant_homepage` for PyPI metadata; `clippy.toml` and `.cargo/deny.toml` changed project-specific entries only.

- Include the path in file-system errors through `fs-err` or explicit context.
- Redact credentials in URLs and secrets in `Debug`, `Display`, and logs.
- Inside private modules, mark crate-internal items `pub(crate)` to avoid tripping `unreachable_pub`.

### tokio-rs/tokio

URL: https://github.com/tokio-rs/tokio
Inspected: 2026-12-16 at commit c0187b1b035d88c25f42d1fc3e60011791ad8196. Miri flags unchanged since 2026-10-17.

- Run Miri with `-Zmiri-disable-isolation -Zmiri-strict-provenance` and exclude tests calling foreign code with `#[cfg_attr(miri, ignore = "<reason>")]`.
- Assert intended `!Send` or `!Sync` contracts at compile time, for example with static assertions.
- Report to a human when loom tests need `cfg(loom)` declared in the workspace `unexpected_cfgs` check-cfg list.

### rustls/rustls

URL: https://github.com/rustls/rustls
Inspected: 2026-12-16 at commit 8f38b3d3af9c68af3edef58678f1d9086b597594. The `danger` APIs remain explicitly named.

- Put options and constructors that weaken verification behind an explicitly named `dangerous` API.
- Require callers to opt into verification bypasses explicitly at each call site rather than providing silent fallbacks.

### BurntSushi/ripgrep

URL: https://github.com/BurntSushi/ripgrep
Inspected: 2026-12-16 at commit 3e85c6c148fdce38a99ceeb9d2780dc7b03b4a4f. `crates/core/main.rs` still treats `BrokenPipe` as success.

- Treat `io::ErrorKind::BrokenPipe` on standard output as success in command-line binaries.
- Confine `anyhow` error handling to application entrypoints, keeping library APIs strictly on concrete typed errors.
