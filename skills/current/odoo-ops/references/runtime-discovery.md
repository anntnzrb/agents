# Runtime Discovery

Read before local development or database operations. Discovery identifies paths and configuration; it does not replace inspecting database contents.

## Local Paths

- Profile: `--profile` selects `profiles/<profile>.json`, which declares `odoo_version` and a `runtime` object (path, image, pod, containers, ports, test container prefix). Each profile runs its own pod, so two Odoo versions can run side by side. `ODOO_HTTP_PORT`, `ODOO_TEST_HTTP_PORT`, and `POSTGRES_PORT` override the profile ports. The web port is published on `127.0.0.1`; set `ODOO_HTTP_BIND` before the pod is created to publish it on another address.
- Runtime: existing `ODOO_RUNTIME_PATH`, then the profile `runtime.path`, then `/opt/odoo<version>`, then `~/.local/share/odoo<version>`.
- Custom addons: existing `ODOO_ADDONS_PATH`, then `./addons`, then the current working directory. Run the CLI from the repository root.
- Config: `<runtime>/config/odoo.conf`.
- Source addons: matching directories under `<runtime>/source` (resolved via `addons_paths`).

Use absolute environment paths when configuring overrides. The CLI does not provide `--root` or `--runtime-dir` command-line flags.

## Environment Inspection

```text
uv run --script <skill-dir>/scripts/cli.py env --json
```

`env --json` reports `runtime_path` (local runtime directory containing the core source), `addons_paths` (all active addon directories), the custom addons directory, the config path, and the effective database with its source. [Output contracts](output-contracts.md#environment) lists the fields and database precedence.

Always check `runtime_path` and `addons_paths` before designing new models or methods. Inspecting the installed source ensures your code builds upon the native conventions and primitives of the installed Odoo version.

## Database Selection

Pass `--db <database_name>` to override the default. `dev` and `test` prefer the selected workflow's database when configured. Other workspace commands use the database resolved by `env` (`effective_database`).

If the default database is missing, run `env --json` or `db-list` to locate available working replicas. Do not resort to raw psql or ad-hoc shell commands to guess database names.

## Container Health, Shell, and Lifecycle Management

Use the CLI subcommands to inspect and manage container state:

- `health [--port PORT] [--wait SECONDS]`: probes HTTP endpoint on `127.0.0.1` (never use `localhost` due to IPv6 binding conflicts). Use this command instead of invoking `curl` directly.
- `logs [-c web|db|test] [-f] [-n LINES]`: displays or tails logs from specific containers in the pod.
- `shell [script|-] [--file PATH] [--db DB] [--rollback]`: runs Python ORM code against the local replica (accepts only work replicas). Requires `dev` to be running. Commits on exit unless `--rollback` is passed.
- `prune`: removes every test container for the active profile, including running ones.
- `stop [--web]`: stops the pod or gracefully stops only the web container.

## Block Pod Egress

The profile's pod starts with internet access. To cut it, remove the default route inside the pod's network namespace. The web, test, and database containers share that namespace, and the ports published on `127.0.0.1` keep working. Start the database first, for example with `db-list`, because it creates the pod:

```bash
pid=$(podman inspect <db_container> --format '{{.State.Pid}}'); ip=$(readlink -f "$(command -v ip)")
podman unshare nsenter -t "$pid" -n "$ip" route del default
podman unshare nsenter -t "$pid" -n "$ip" -6 route del default 2>/dev/null
podman exec <db_container> bash -c 'timeout 5 bash -c "</dev/tcp/1.1.1.1/443"' 2>/dev/null && echo "EGRESS OPEN: stop" || echo "egress blocked"
```

`stop` removes the pod and the block with it. Repeat the block and the check each time the pod is created, before you run `dev` or `test`. The local network stays reachable.

## Session Lifecycle

`dev` removes the profile's web container on exit, and `test` removes its test container. Both leave the profile's DB container and pod running so repeated tests and other agents reuse the warm database.

When a development session ends, run `stop` to release the database. It waits for every running test and for pod creation, so it never interrupts either; it does not detect a `dev` server or `shell` run by another agent, so check with them first. PostgreSQL receives a fast shutdown and writes a clean checkpoint before its container is removed. Container removal never deletes the bind-mounted data directory (`<runtime>/data/db`) or filestores; the next `dev` or `test` recreates the pod against the same data.

## Isolation and Multi-Agent Concurrency

The CLI serializes pod creation with a global file lock (`odoo-ops.lock`) and test runs with a per-database lock (`odoo-ops-test-<db>.lock`). Test runs on the same database run one after another; `db-clone`, `db-drop`, and `db-restore` wait for runs on the databases they touch. `db-summary`, `db-tables`, `db-query`, `auth-temp`, `auth-restore`, and `dev` wait for a run on their database before they start; `db-list` waits for every run. External `flock` wrappers are unnecessary. Runs on different databases still share other resources; see [Parallel work](parallel-work.md).

The test runner executes inside its own transient container within the profile's pod. It leaves the pod and web container running. Its effect on a running `dev` server and the `git stash` restriction are under "Flags that trip agents" in `SKILL.md`.
