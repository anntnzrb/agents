# Claude Code configuration traps

- Claude appends `/v1/messages` to the gateway origin. The gateway holds the login. Leave the token placeholder in place and do not run `/login`.
- Check the gateway's `/models` before naming a subagent model. Keep `omitClaudeMd` on the Explore override to preserve the built-in's instruction isolation.
- Tool search requires the gateway to pass through `tool_reference`. Check this if MCP calls fail.
- Foreground commands starting with `sleep` time out instead of moving to the background. A `Monitor` command must exit on its own or T3 Code can stay in Working.
- On Linux, `pgrep -f` can match the shell running a wait loop, so the loop never exits. The guard denies those loops on every platform, because the command may run over SSH. It allows bracket patterns and `pgrep -A`, which macOS lacks.
- Match T3 Code hooks on `CLAUDE_CODE_ENTRYPOINT`. Setting it in `env` masks the host's value. Unrelated processes also inherit `T3CODE_HOME`.
- Skip `resume` in `SessionStart`. T3 Code resumes after idle release, and the transcript already contains the skill.
- Keep credentials, runtime state, and `~/.claude.json` outside this directory.

## Deliberately unset

- `permissions.deny` for `WebSearch` or `WebFetch`: it removes the tools outright; the hooks only point to the stronger skills.
- `DISABLE_AUTOUPDATER`: `env.DISABLE_UPDATES` also blocks `claude update` and `claude install`, so only sync replaces the install.
- `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`: it stops the main agent from passing a stronger `model` on an Agent call.
- `DISABLE_TELEMETRY`, `DO_NOT_TRACK`, `DISABLE_GROWTHBOOK`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`: each stops feature-flag fetching, which turns off reading project `AGENTS.md`, Remote Control, and the advisor tool.
- `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`: strips credentials from Bash, which breaks skills that read API keys from the environment.
- `allowedMcpServers` and `--strict-mcp-config`: either blocks the server a host such as T3 Code passes with `--mcp-config`, with only a startup warning, so the host's tools silently disappear.
