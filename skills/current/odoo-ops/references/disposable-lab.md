# Disposable lab

A lab is an empty Odoo database with fictitious data, on its own network, that you delete when you finish. Use one when a work replica cannot answer the question:

- An expired Enterprise subscription blocks the internal interface of the replica. Do not change the expiration date, hide the notice, or register the copy to get past it. A new database starts its own trial period.
- You must prove that modules install from scratch, or in what combinations.
- The flow needs a clean state or data that is safe to show.

A lab does not replace the replica. Real data, module upgrades, and the full test suite still belong there. Say in the report which result came from which database.

## Build it

The CLI has no lab command, so use `podman` directly. Take the paths and the image from `env --json`. Keep the lab out of the profile's pod, and give each object a name that you can later delete without a pattern.

```bash
LAB=<temp-dir>/lab; SRC=<odoo-source-dir>; CONF=<config-dir>; IMAGE=<odoo_image>
mkdir -p "$LAB/shots" && cp -r <addons-checkout> "$LAB/addons"
podman network create --internal labnet
podman run -d --name labdb --network labnet -v labdata:/var/lib/postgresql/data -e POSTGRES_USER=odoo -e POSTGRES_PASSWORD=odoo <postgres-image>
cat > "$LAB/odoo.sh" <<EOF
#!/usr/bin/env bash
# Usage: odoo.sh <container> [shell] <odoo options>
name=\$1; shift; sub=(); [ "\$1" = shell ] && { sub=(shell); shift; }
exec podman run --rm --init -i --name "\$name" --network labnet -e PYTHONPATH=/mnt/odoo-src \\
  -v "$SRC:/mnt/odoo-src:ro" -v "$LAB/addons:/mnt/custom-addons:ro" -v "$CONF:/etc/odoo:ro" -v labfiles:/var/lib/odoo \\
  "$IMAGE" python3 -m odoo "\${sub[@]}" -c /etc/odoo/odoo.conf -d lab --db_host labdb --db_port 5432 --db_user odoo --db_password odoo "\$@"
EOF
chmod +x "$LAB/odoo.sh"
until podman exec labdb pg_isready -U odoo -q; do sleep 1; done
podman exec labdb createdb -U odoo lab
podman exec labdb bash -c 'timeout 5 bash -c "</dev/tcp/1.1.1.1/443"' 2>/dev/null && echo "EGRESS OPEN: stop" || echo "egress blocked"
"$LAB/odoo.sh" labinst --stop-after-init --without-demo=all -i <modules> > "$LAB/install.log" 2>&1; echo "exit $?"
```

`<odoo-source-dir>` is the directory that contains the `odoo` package. The addons are a copy, so a workaround never reaches the checkout.

## Install

- Check the exit code, search the log for `ERROR`, `CRITICAL`, and `Exception: Module loading`, and confirm the state in `ir_module_module`.
- An installation failure is a finding about the module. Record the cause before you work around it, and report it apart from the change under test.
- Work around it only in the copied addons or the lab database. If a catalog file holds only external IDs, fill in its labels from a read-only query on the seed. Invent people, companies, and contact details.
- If the code depends on fixed record IDs, load those records with the same IDs and external IDs before you install the module. Otherwise its rules do not run as they do in production.

## Create the data

Send a script to `"$LAB/odoo.sh" labshell shell --no-http < <script>` and end it with `env.cr.commit()`.

- Create a user with the groups of the affected role, and compare them with the module's own groups. An administrator hides access errors.
- Give each browser its own records and its own identifiers. Public forms often match an existing contact or lead by ID number, phone, or email, so a shared value lets one flow change the record that another flow checks.
- Include a record that the feature must leave out, not only the ones that it must show.
- Create the data before you start the server. Restart the server after a later script that changes groups, record rules, or parameters; see [Gotchas](gotchas.md#models-orm-and-fields).

## Run the flow

Start the server with `"$LAB/odoo.sh" labweb --http-port 8069 > "$LAB/web.log" 2>&1` in the background. Publish no port. Follow [UI testing](ui-testing.md), but start the browser container with `--network container:labweb` instead of `--pod`, so that `127.0.0.1:8069` reaches Odoo.

To use `agent-browser` from the host instead, run a small TCP relay in a second container that joins both `labnet` and the default `podman` network, publishes its port on `127.0.0.1` only, and forwards to `labweb:8069`. Odoo stays on the internal network. Delete the relay with the lab.

When a flow fails, find the cause before you call it a product bug or a data problem. Read the screenshot, then `web.log`: `Access Denied by record rules` names the user, the model, and the record IDs. Change one thing and rerun only the flows that failed.

The lab has no internet, so pages that load files from a CDN show their fallback. Report that difference.

## Destroy it

Copy the evidence out first. Delete only the names that you created, also after a failure:

```bash
podman rm -f -v labweb labdb
podman volume rm labdata labfiles
podman network rm labnet
podman unshare rm -rf "$LAB"
```

- Remove the browser images only if you pulled or built them for this lab.
- Stop the profile's pod if you started it to read the seed, and confirm with `db-list` that only the earlier databases remain.
- NEVER run `podman volume prune` or `podman system prune`. Other projects on the host keep data in volumes that no container uses at the moment. Before you delete an unnamed volume, list its files and confirm who created it.
- `podman rm` without `-v` leaves the container's anonymous volumes behind.
