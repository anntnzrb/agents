# Database access

Read when code talks to SQLite, PostgreSQL, MySQL, or MariaDB, or the diff touches `diesel`, `diesel-async`, `diesel_migrations`, `sqlx`, `rusqlite`, `sea-orm`, `sea-query`, `postgres`, or SQL text. [self-check]

## Section index

- [Default](#default)
- [Schema and models](#schema-and-models)
- [Queries](#queries)
- [Migrations](#migrations)
- [Connections and transactions](#connections-and-transactions)
- [Tests](#tests)

## Default

| Need | Crate |
| --- | --- |
| Sync relational access, including embedded SQLite | `diesel` |
| Async relational access | `diesel` plus `diesel-async`. SQLite goes through its `SyncConnectionWrapper` |
| Query shape decided at runtime, such as user-built filters | `diesel` boxed queries first, then `sea-query` when they cannot express it |
| Schema migrations | `diesel_migrations` with `embed_migrations!` |

- MUST use Diesel for new relational database code. Queries are Rust expressions checked against a `table!` schema at compile time, so a wrong column, type, or join fails the build. [cargo check; self-check]
- MUST NOT add `sqlx`, `rusqlite`, `sea-orm`, or a hand-rolled driver to a project for new query code. Report a project that already uses one, and migrate only on the user's request. Keep its existing code consistent with this file's query and transaction rules meanwhile. [self-check]
- MUST pin `diesel`, `diesel_derives`, `diesel_migrations`, and `diesel-async` to compatible minor versions. They release together from one repository. [cargo check]
- MUST enable only the backend feature in use (`sqlite`, `postgres`, `mysql`, or `mariadb`). With `default-features = false`, also enable `32-column-tables` or a larger column-count feature when a table has more than 16 columns, and `std`. [cargo check; self-check]
- MUST bundle native libraries through the `-sys` crate's `bundled` feature unless the project already links a system library. [cargo-deny; self-check]
- MUST keep one `libsqlite3-sys` version in the graph. Before upgrading `rusqlite` or `diesel` while both are present, check the `libsqlite3-sys` range each one accepts. [cargo tree; cargo-deny]

## Schema and models

- MUST generate `schema.rs` with `diesel print-schema` from a migrated database and NEVER hand-edit it. Configure the file in `diesel.toml` under `[print_schema]`; express local changes through `patch_file` or `import_types`. [diesel-cli; self-check]
- MUST run Diesel CLI with `--locked-schema` in CI so a migration that changes `schema.rs` without committing it fails. [diesel-cli; CI]
- MUST keep `schema.rs` in its own module and report lint findings in the generated `table!` expansion to a human instead of adding `allow` attributes. [governance-check; self-check]
- MUST derive `Queryable` with `Selectable`, select through `Model::as_select()`, and add `#[diesel(check_for_backend(<Backend>))]`, which checks field types against the schema and shortens type errors. [cargo check]
- MUST derive `Insertable` and `AsChangeset` on dedicated write structs. Map columns to domain newtypes through `ToSql`, `FromSql`, and `AsExpression`, or `#[derive(diesel::Enum)]` for enums, and parse stored values fallibly at the boundary. [cargo check; self-check]

## Queries

- MUST build queries with the query DSL: `filter`, `select`, `inner_join`, `left_join` with `.nullable()`, `group_by`, `order`, `limit`, `insert_into`, `update`, `delete`, and `on_conflict` for upserts. [cargo check]
- MUST declare a missing SQL function with `#[declare_sql_function]` instead of writing it inline as text. [cargo check; self-check]
- MUST treat `sql_query`, `dsl::sql`, and `batch_execute` as escape hatches. Use them only when the DSL cannot express the statement, bind every value with `.bind::<SqlType, _>()`, and give each use a comment naming what the DSL lacks. Constant `PRAGMA` statements in connection setup are exempt. NEVER interpolate values or identifiers with `format!`, `concat!`, or string addition. [self-check]
- MUST use `.optional()` for lookups that may return no row and match `DatabaseErrorKind` for constraint violations such as `UniqueViolation` and `ForeignKeyViolation`, mapping them to domain errors. [cargo check; self-check]

## Migrations

- MUST write schema changes as `diesel migration generate <name>` folders with `up.sql` and a `down.sql` that reverts them, and run `diesel migration redo` before committing. [diesel-cli]
- MUST embed migrations with `embed_migrations!` and run `run_pending_migrations` once at startup, before serving. Each migration runs in its own transaction by default; set `run_in_transaction = false` in `metadata.toml` only for statements the backend refuses inside one. [diesel_migrations]
- NEVER edit a migration that has shipped. Add a new one. [self-check]
- MUST port an existing project's hand-written migration history only as a separate, user-approved change that records the current version, so existing databases do not rerun old steps. [self-check]

## Connections and transactions

- MUST wrap multi-statement writes in `conn.transaction(|conn| ...)`, which rolls back when the closure returns an error. On SQLite, use `immediate_transaction` for read-then-write sequences to take the write lock up front. [cargo check; self-check]
- MUST NOT execute `BEGIN`, `COMMIT`, or `ROLLBACK` as SQL text. Diesel's transaction manager does not track them, and pools treat such connections as broken. [self-check]
- MUST configure each SQLite connection right after `establish`: call `set_foreign_keys_enabled(true)`, then set `PRAGMA busy_timeout` and `PRAGMA journal_mode = WAL` through `batch_execute`, as Diesel's `SqliteConnection` docs do. Call `set_recommended_security_limits` and `set_defensive(true)` when the database file or SQL can come from outside the program. [self-check]
- MUST run sync Diesel calls from async code inside `spawn_blocking` or through `diesel-async`, never directly on a runtime worker thread. [self-check]
- MUST use the backend's pool, such as `r2d2` with sync Diesel or `bb8` or `deadpool` with `diesel-async`, when several tasks need connections at once, instead of sharing one connection behind a lock across tasks. [self-check]

## Tests

- MUST test queries against the real backend. Use an in-memory SQLite database or a fresh, uniquely named PostgreSQL or MySQL database per test, migrated with the embedded migrations. NEVER mock the connection. [cargo test]
- MAY use `begin_test_transaction` to roll back each test's writes on a shared database. [cargo test]
