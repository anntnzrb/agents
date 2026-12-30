# Test the Odoo interface

Load the `agent-browser` skill and follow its `references/testing.md` for the loop: plan the flows, act as the user, check, heal, fix, and rerun. This file adds what differs in Odoo. The active profile's rules override it.

## Set up

1. Use a local work replica. NEVER run a flow against production or a seed replica.
2. Run `dev <workflow>`, then `health --wait 60`. Run `health --wait 60` again after a `test` run or a server reload.
3. Run `auth-temp --db <work-db>` and sign in at the URL it prints. The default user has ID 2, which is usually an administrator. To test permissions, pass `--login <login>` for a user who has the role.
4. Before a flow that sends email, WhatsApp messages, or webhooks, confirm that the replica cannot reach the outside. Neutralization alone does not prove it.

At the end, also after a failure, close the browser session. Run `auth-restore` once for each user you changed, with the same `--login`. Then stop the server you started.

## Act in Odoo

- Find controls by the label on the screen. Labels, including accessible names such as "Save manually", follow the user's language.
- In a many2one field, use `type`, wait for the suggestion, and click it. Text left in the field does not select a record.
- Create the starting data with `shell` or the interface. Perform the steps under test only in the interface. An ORM call skips onchanges, view attributes, and client validation.

## Check in Odoo

- **Save before you reload.** Odoo saves a changed form when the user leaves or reloads the page. A reload can therefore save the record and hide a broken Save button. Click Save, wait until the save and discard buttons disappear, then reload.
- **Read error dialogs on the screen.** Odoo answers a failed JSON-RPC call with HTTP 200 and puts the error in the body. A request list without failed statuses does not prove success. Take a snapshot after each action and look for an error dialog or a notification.
- **Catch notifications early.** Most close after 4 seconds. Use `wait --text "<message>"` right after the action.
- **Confirm stored values when the screen is not enough.** Use a read-only `db-query` for computed, hidden, or related values.

## Keep the flow

Turn a flow worth repeating into an Odoo tour started from an `HttpCase`. See [Testing](gotchas.md#testing) for its tags and for browser tests that are skipped without a failure. For server logic without interface behavior, a `TransactionCase` is enough.
