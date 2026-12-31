# Test the Odoo interface

Load the `agent-browser` skill and follow its `references/testing.md` for the loop: plan the flows, act as the user, check, heal, fix, and rerun. This file adds what differs in Odoo. The active profile's rules override it.

## Set up

1. Use a local work replica. NEVER run a flow against production or a seed replica.
2. For the internal interface of an Enterprise replica, first read its subscription date: `db-query "SELECT value FROM ir_config_parameter WHERE key = 'database.expiration_date'" --db <work-db>`. If it has passed, Odoo covers the screens with a notice. Go straight to a [disposable lab](disposable-lab.md).
3. Run `dev <workflow>`, then `health --wait 60`. Run `health --wait 60` again after a `test` run or a server reload.
4. Run `auth-temp --db <work-db>` and sign in at the URL it prints. The default user has ID 2, which is usually an administrator. To test permissions, pass `--login <login>` for a user who has the role.
5. Before a flow that sends email, WhatsApp messages, or webhooks, confirm that the replica [cannot reach the outside](runtime-discovery.md#block-pod-egress). Neutralization alone does not prove it.

At the end, also after a failure, close the browser session. Run `auth-restore` once for each user you changed, with the same `--login`. Then stop the server you started.

## Act in Odoo

- Find controls by the label on the screen. Labels, including accessible names such as "Save manually", follow the user's language.
- In a many2one field, use `type`, wait for the suggestion, and click it. Text left in the field does not select a record.
- The status bar of a form folds the stages that do not fit into `...` menus, which can appear at both ends. Open the visible ones to reach a stage.
- Create the starting data with `shell` or the interface. Perform the steps under test only in the interface. An ORM call skips onchanges, view attributes, and client validation.

## Check in Odoo

- **Save before you reload.** Odoo saves a changed form when the user leaves or reloads the page. A reload can therefore save the record and hide a broken Save button. Click Save, wait until the save and discard buttons disappear, then reload.
- **Read error dialogs on the screen.** Odoo answers a failed JSON-RPC call with HTTP 200 and puts the error in the body. A request list without failed statuses does not prove success. Take a snapshot after each action and look for an error dialog or a notification.
- **Catch notifications early.** Most close after 4 seconds. Use `wait --text "<message>"` right after the action.
- **Confirm stored values when the screen is not enough.** Use a read-only `db-query` for computed, hidden, or related values.

## Cover other browsers

`agent-browser` covers Chrome and Firefox. For WebKit, simulated phones, or real mouse and keyboard input, run Playwright from its official container image, so that the host needs no browsers. Use a versioned `mcr.microsoft.com/playwright/python` tag and install the matching `playwright` package in it.

- Run the container with `--init`, because a browser under `xvfb-run` can hang without it, and with `--pod <pod>`, so that `127.0.0.1` reaches Odoo. Mount the script and a folder for screenshots.
- For phones, use Playwright's device descriptors, such as `iPhone 14` on WebKit and `Pixel 7` on Chromium. Check that the page has no horizontal overflow, and use taps and long presses.
- Synthetic events and headless mode give false failures for clipboard, native lists, and native calendars. Before you report one as a bug, repeat it with real input: copy [real-input.py.txt](../assets/real-input.py.txt) to `<temp-dir>/real_input.py`, replace its `flow`, and run it with a window manager in a virtual screen:

```text
podman run --rm --init --pod <pod> -v <temp-dir>:/work:ro -v <shots-dir>:/shots <image> xvfb-run -a -s "-screen 0 1400x1000x24" bash -c "openbox & sleep 1; python3 /work/real_input.py <url> <engine>"
```

- Build `<image>` from the Playwright image plus the packages `xdotool`, `openbox`, `imagemagick`, and `xvfb`. Remove it when you finish.
- Playwright's WebKit can lose the Odoo session in the middle of a flow, with the message "Your Odoo session expired" or a return to the login page. It requests `/web/manifest.webmanifest` without the session cookie, and the new `session_id` in the response replaces the user's. `page.route` does not intercept that request. Sign in with `context.request.post("/web/login")` and the form's `csrf_token`, then route the `/odoo` documents through a handler that removes `<link rel="manifest">` from the HTML. Observed with Playwright 1.66.1 and Odoo 19. Mention the change in the report, because the flow did not run on the unmodified page.
- State the limits in the report: WebKit on Linux is not Safari, and a simulated phone is not a physical one.
- Finish browser runs before you edit Python files. A running `dev` server reloads on each edit and breaks the flow.

## Keep the flow

Turn a flow worth repeating into an Odoo tour started from an `HttpCase`. See [Testing](gotchas.md#testing) for its tags and for browser tests that are skipped without a failure. For server logic without interface behavior, a `TransactionCase` is enough.
