# n8n Reference

Bundled REST route only. Optional MCP route → `references/mcporter.md`; MCP credentials, transport, and live schemas independent of REST API.

## Bundled REST CLI

REST endpoint: `<N8N_BASE_URL>/api/v1`; auth header: `X-N8N-API-KEY`.
REST API commands require `N8N_BASE_URL`, `N8N_API_KEY`. `validate` is offline and does not require them.
The CLI reads `N8N_BASE_URL` and `N8N_API_KEY` from the process environment. Explicit `--base-url` and `--api-key` flags take precedence. Missing required variables are reported before any request.

MUST use bundled CLI, not raw HTTP:

```text
uv run --script <skill-dir>/scripts/cli.py list --limit 5
uv run --script <skill-dir>/scripts/cli.py get <WORKFLOW_ID>
uv run --script <skill-dir>/scripts/cli.py export <WORKFLOW_ID> <OUT.json>
uv run --script <skill-dir>/scripts/cli.py validate <WORKFLOW.json>
```

MUST NOT infer MCP availability from REST success; routes have independent URLs, credentials, transports, and discovery.
