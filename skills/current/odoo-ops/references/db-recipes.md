# Database Recipes


## Section index

- [Database Inventory and Inspection](#database-inventory-and-inspection)
- [SQL Queries](#sql-queries)
- [ORM Shell Execution](#orm-shell-execution)
- [Container Health, Logs, and Lifecycle](#container-health-logs-and-lifecycle)
- [Restore Seed Replica](#restore-seed-replica)
- [Clone a Working Copy](#clone-a-working-copy)
- [Seed Without a Production Dump](#seed-without-a-production-dump)
- [Drop Database](#drop-database)
- [Upgrade Rehearsal](#upgrade-rehearsal)
- [One-Time Backfill During Upgrade](#one-time-backfill-during-upgrade)
- [Tests That Need Committed Data](#tests-that-need-committed-data)

Use these commands exclusively for local replica databases. [Runtime discovery](runtime-discovery.md) explains paths and configuration; [Safety model](safety-model.md) owns permission boundaries.

Use `<prodDB>_seed_<YYYYMMDD>` for a baseline and `<prodDB>_work_<YYYYMMDD>` for a working copy. For delegated work, add `_<slug>` to the work name, using lowercase letters and digits in the slug. PostgreSQL identifiers here allow lowercase letters, digits, and underscores. `dev`, `test`, `shell`, `auth-temp`, and `auth-restore` accept only work replicas. `db-restore` and `db-clone` accept seed or work targets. Reset a work replica from its seed for a clean run.

Pass `--db <database_name>` to target a specific replica. See [database selection](runtime-discovery.md#database-selection) for command defaults.

## Database Inventory and Inspection

```text
# List local PostgreSQL databases
uv run --script <skill-dir>/scripts/cli.py db-list

# Inspect database vitals, size, and module count
uv run --script <skill-dir>/scripts/cli.py db-summary --db <prodDB>_work_<YYYYMMDD> --json

# List largest database tables by disk usage
uv run --script <skill-dir>/scripts/cli.py db-tables --db <prodDB>_work_<YYYYMMDD> --limit 20 --json
```

## SQL Queries

Execute queries through `db-query`. Default executions run in a read-only transaction; use `--unsafe` for intentional local mutations.

```text
# Inline query (defaults to profile database)
uv run --script <skill-dir>/scripts/cli.py db-query 'SELECT current_database()'

# Targeted query on a specific replica
uv run --script <skill-dir>/scripts/cli.py db-query 'SELECT count(*) FROM res_partner' --db <prodDB>_work_<YYYYMMDD>

# Long SQL query via file (write to <temp-dir> first)
uv run --script <skill-dir>/scripts/cli.py db-query --file <temp-dir>/audit.sql --db <prodDB>_work_<YYYYMMDD> --json
```

For large queries or data fixes, write the SQL into `<temp-dir>/query.sql` and pass `--file`. You do not need to delete temporary files.

## ORM Shell Execution

The `shell` command executes Python code using the full Odoo ORM environment on a local replica. It requires the `dev` server to be running:

```text
# Run ORM script from file (commits changes on clean exit by default)
uv run --script <skill-dir>/scripts/cli.py shell --file <temp-dir>/script.py --db <prodDB>_work_<YYYYMMDD>

# Run ORM script with rollback to test without altering data
uv run --script <skill-dir>/scripts/cli.py shell --file <temp-dir>/script.py --db <prodDB>_work_<YYYYMMDD> --rollback
```

The `shell` command runs against local replicas only; it accepts only work replicas.

## Container Health, Logs, and Lifecycle

Manage local container infrastructure through dedicated CLI subcommands rather than raw container tools or curl:

```text
# Verify HTTP service availability on 127.0.0.1 (replaces curl)
uv run --script <skill-dir>/scripts/cli.py health --wait 30

# Tail container logs by target container
uv run --script <skill-dir>/scripts/cli.py logs -c web -f
uv run --script <skill-dir>/scripts/cli.py logs -c db -n 100
uv run --script <skill-dir>/scripts/cli.py logs -c test

# End a session (keeps data) or stop only the web container
uv run --script <skill-dir>/scripts/cli.py stop
uv run --script <skill-dir>/scripts/cli.py stop --web

# Remove every odoo-test-* container, including running ones
uv run --script <skill-dir>/scripts/cli.py prune
```

## Restore Seed Replica

```text
uv run --script <skill-dir>/scripts/cli.py db-restore <dump-path>.sql.gz <prodDB>_seed_<YYYYMMDD> --force
```

Restores a plain or gzip-compressed SQL dump into a pristine seed database and removes the copied `database.uuid` so Odoo issues a fresh one upon startup. SQL dumps omit the filestore; missing binary attachments or spreadsheet dashboards are expected and do not constitute bugs. Use `--force` only when explicitly replacing an existing target. Keep the seed unchanged between replacements.

For an Odoo upgrade ZIP, verify the archive and extract `dump.sql` to a private directory outside the repository. Pass that file to `db-restore`. Before cloning, match any included filestore members against `ir_attachment.store_fname` in the restored database. Copy the matching files to the seed's filestore directory under the active runtime, preserving relative paths and using the runtime's Odoo file ownership. Count missing references to establish attachment coverage. See [Runtime discovery](runtime-discovery.md#local-paths) for the active runtime path.

## Clone a Working Copy

```text
uv run --script <skill-dir>/scripts/cli.py db-clone <prodDB>_seed_<YYYYMMDD> <prodDB>_work_<YYYYMMDD> --force
```

Clones the database at the engine level using PostgreSQL `TEMPLATE` cloning, copies the local filestore directory if present, and clears the copied `database.uuid`. The operation terminates active sessions on source and target databases before cloning. If the working copy is broken by experiments or corrupted data, drop it and clone again from seed.

## Seed Without a Production Dump

A runtime whose version has no production dump yet (a new Odoo version before the migrated database exists) starts from a clean install instead. Create the work replica from an empty addons path, so no custom module installs, then freeze it as the seed:

```text
ODOO_ADDONS_PATH=<empty-dir> uv run --script <skill-dir>/scripts/cli.py --profile <profile> dev base --db <prodDB>_work_<YYYYMMDD>
uv run --script <skill-dir>/scripts/cli.py --profile <profile> stop --web
uv run --script <skill-dir>/scripts/cli.py --profile <profile> db-clone <prodDB>_work_<YYYYMMDD> <prodDB>_seed_<YYYYMMDD> --force
```

When the migrated dump arrives, restore it as the seed with the dump date, clone the work replica from it, update the profile `database`, and drop the clean-install pair.

## Drop Database

```text
# Drop a disposable working copy
uv run --script <skill-dir>/scripts/cli.py db-drop <prodDB>_work_<YYYYMMDD> --force

# Dropping a seed database requires explicit confirmation flag
uv run --script <skill-dir>/scripts/cli.py db-drop <prodDB>_seed_<YYYYMMDD> --force --allow-seed
```

## Upgrade Rehearsal

Rehearse a module upgrade on a fresh working copy before it ships. Never touch the seed.

There is no update-only command. `dev` is the upgrade path: every start runs Odoo with `-u` for all modules of the profile workflow, as a deploy does, plus `-i` only for workflow modules the database has not installed. `test` also runs `-u`, but with `--test-enable`, so it is not a rehearsal. `dev` runs in the foreground until stopped; an unattended agent starts it as a background process. `dev` accepts only work replicas; pass the working copy with `--db`, because without it `dev` uses the workflow database from the profile.

```text
# 1. Fresh working copy from the seed
uv run --script <skill-dir>/scripts/cli.py db-clone <prodDB>_seed_<YYYYMMDD> <prodDB>_work_<YYYYMMDD> --force

# 2. Upgrade: start dev on the working copy (background process)
uv run --script <skill-dir>/scripts/cli.py dev <workflow> --db <prodDB>_work_<YYYYMMDD>

# 3. Wait for the update to finish, then check for errors
uv run --script <skill-dir>/scripts/cli.py logs -c web -n 200
uv run --script <skill-dir>/scripts/cli.py health --wait 60

# 4. Verify results and data
uv run --script <skill-dir>/scripts/cli.py db-query --file <temp-dir>/check.sql --db <prodDB>_work_<YYYYMMDD> --json

# 5. Second -u: restart dev, wait as in step 3, rerun the check; the output must match step 4
uv run --script <skill-dir>/scripts/cli.py stop --web
uv run --script <skill-dir>/scripts/cli.py dev <workflow> --db <prodDB>_work_<YYYYMMDD>
uv run --script <skill-dir>/scripts/cli.py db-query --file <temp-dir>/check.sql --db <prodDB>_work_<YYYYMMDD> --json

# 6. Stop the server
uv run --script <skill-dir>/scripts/cli.py stop --web
```

The update has finished when the web log shows `Registry loaded in`. `health` alone does not prove it: without workers, Odoo starts its HTTP server before it loads and updates the registry (`odoo/service/server.py`, `ThreadedServer.run`). Treat `ERROR`, `CRITICAL`, or a traceback in the log during the update as a failed rehearsal. If any step fails, drop the working copy and clone it again from the seed:

```text
uv run --script <skill-dir>/scripts/cli.py db-drop <prodDB>_work_<YYYYMMDD> --force
uv run --script <skill-dir>/scripts/cli.py db-clone <prodDB>_seed_<YYYYMMDD> <prodDB>_work_<YYYYMMDD> --force
```

## One-Time Backfill During Upgrade

`noupdate="1"` data cannot carry an upgrade-time backfill: its `<function>` tags run only at install (see [Gotchas](gotchas.md)). Use a regular data file instead:

1. Add a data file without `noupdate` as the last entry of `data` in `__manifest__.py`, so it loads after every record it depends on.
2. In it, call a private model method: `<function model="res.partner" name="_backfill_example"/>`.
3. The method returns at once when an `ir.config_parameter` marker, such as `<module>.backfill_example_done`, is set. Otherwise it fixes the existing records, then sets the marker as its last step.

The data file runs on every upgrade, but the marker makes later upgrades skip the work and leaves records created after the backfill alone. Verify it with the [upgrade rehearsal](#upgrade-rehearsal): the second `-u` must change nothing.

## Tests That Need Committed Data

In a `TransactionCase`, `self.registry.cursor()` opens a new database cursor that sees only committed data, never the test's own records. `HttpCase` puts the registry in test mode, where `registry.cursor()` wraps the test cursor instead (`odoo/modules/registry.py`, `cursor`; `odoo/tests/common.py`, `HttpCase`). When a test reads through a second cursor and depends on data that must already exist in the database, call `self.skipTest("<reason>")` when that data is missing instead of failing on the environment.
