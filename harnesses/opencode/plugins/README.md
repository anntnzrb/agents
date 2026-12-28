# OpenCode plugin constraints

OpenCode discovers directories under `plugins/`. Configure a plugin explicitly when it needs options. A configured file path is ignored.

- Rewrite standalone periods only in model context. Rewriting all eligible turns consistently keeps the replayed prefix stable without changing history.
- T3 Code delegates can lack a parent session. Keep the delegate exclusion in the skill reminder itself.
- Headless clients do not load CLI plugins, so automatic backgrounding applies only in the terminal.
- Provider configuration runs after plugin setup. The gateway plugin needs its endpoint in the plugin options because the configured provider is still absent during setup. Keep network calls out of transform replay.
- If reasoning levels are missing, check the gateway configuration first. The gateway rejects or clamps unsupported levels.

Run the isolated checks from the repository root.

```sh
uv run --script .github/scripts/ci.py harness opencode
```
