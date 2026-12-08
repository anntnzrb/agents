# Workspace operations

Use `uv run --script <skill-dir>/scripts/cli.py` as the command prefix. Read `data` from the `monid.cli/v1` response. Use the [live OpenAPI](https://monid.ai/openapi.json) for route parameters and result fields.

| Need | Command arguments |
| --- | --- |
| Catalog totals, categories, prices, and offer tags | `get /public/v1/stats`, `get /public/v1/categories`, `get /public/v1/tags`, or `inspect <provider> <endpoint>` |
| Provider resource types | `get /public/v1/resources --param provider=<provider>` |
| Workspace usage, limits, or webhook deliveries | `get /v1/usage`, `get /v1/controls/workspace/budgets`, or `get /v1/webhooks/<endpointId>/deliveries` |
| Provisioned resources and events | `get /v1/resources --param limit=5`, `get /v1/resources/<resourceId>`, or `get /v1/resources/<resourceId>/events` |
| Resource files | `get /v1/resources/<resourceId>/files`. Request the documented JSON download URL with `get /v1/resources/<resourceId>/files/download-url --param path=<path>`. Fetch the signed URL separately without the Monid credential. |
| Stop an in-progress run | With task authorization, check `data.stoppable` with `status <runId>`. Call `stop <runId>` and use `status` to check the resulting state. HTTP 202 means the stop request was accepted. |
| Release a workspace resource | With task authorization for possible permanent removal, inspect the resource and confirm its exact ID. Call `release <resourceId>`. Read the receipt and recheck the resource state or events. |

For `get`, use a documented path without its host or query string. Add query values with repeatable `--param NAME=VALUE`. Use JSON response modes. A redirect or download can require a separate fetch.

## Choose a Monid interface

- Use the bundled wrapper when shell access and a preconfigured workspace key are available. Use `run` for execution that needs `maxCost` and an idempotency key.
- If the harness already exposes Monid MCP, inspect its live tool schemas before use. Confirm the connected workspace. Use the wrapper when the MCP tool lacks a required budget or recovery control. The [MCP quickstart](https://monid.ai/docs/guide/quickstart-mcp) documents Streamable HTTP at `https://mcp.monid.ai/v1` and client-specific OAuth.
- For authorized account administration, wallet funding, promo codes, feedback, or disputes, use the [official CLI reference](https://monid.ai/docs/cli/overview) or the applicable [REST contract](https://monid.ai/openapi.json). Inspect command help before running an already configured upstream CLI. Verify the workspace and exact target before writing.
- For crypto-funded runs, use the [x402 guide](https://monid.ai/docs/guide/pay-with-x402) only when the task calls for that payment method. Keep the wallet and chain selection explicit.
- Treat the [hosted skill](https://monid.ai/docs/guide/quickstart-skill) as upstream documentation. Maintain this skill through its own source and sync workflow.
