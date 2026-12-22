# Coding agents in Tern

Read this before starting, scripting, or reading a coding agent inside Tern, when a typed `claude` or `codex` behaves unlike its CLI, or before reporting agent status to Tern.

## Contents

- [Agent blocks and ACP chats](#agent-blocks-and-acp-chats)
- [Which binary an ACP chat runs](#which-binary-an-acp-chat-runs)
- [Start an agent from a script](#start-an-agent-from-a-script)
- [Read an agent's state](#read-an-agents-state)
- [Report status to Tern](#report-status-to-tern)
- [Ask omp from a shell](#ask-omp-from-a-shell)

## Agent blocks and ACP chats

- An agent block runs a coding agent as a native chat. Tern's default agent is omp. The user's Settings › Agents › Default can name another.
- omp has its own repository and issue tracker. A bug in an omp chat can belong to either product. See `references/hosts-and-config.md`, section "Source and issues".
- With Settings › Agents › ACP chats › Open agent commands as ACP chats on, a line typed in a new Tern shell that runs `claude`, `codex`, `copilot`, or `agy` interactively opens that agent as an ACP chat instead of its own terminal interface. Its flags still apply: a session to resume, a first prompt, model, effort, mode, permission flags, and extra directories.
- The shell hook rewrites the line at Enter. It catches aliases, `VAR=value` and `env` prefixes, simple wrapper functions, absolute paths, and `command claude` (observed). `command` does not bypass ACP.
- Non-interactive forms run the agent's own CLI: `claude -p`, `codex exec`, `--help`, `--version`.
- To run the agent's own interface: `tern plain claude` (observed to run the real CLI through the PATH wrapper), or `TERN_TSP=0 claude` in zsh, bash, fish, and nushell.
- `tern run BLOCK 'claude'` types a line like a user, so the hook applies to it too.
- In Claude Code, Codex, and local Antigravity chats, use `/agents` to read a subagent transcript. Esc returns to the parent without stopping it.
- With Settings › Agents › Hibernate idle panes on, an idle ACP or omp chat can sleep and resumes on input. Run `tern keep-awake BLOCK on` on a chat you drive. See `references/panes.md`, section "Sleeping panes".
- ACP chats get Tern's chat rendering, edit review, "needs you" cards for approvals and questions, notifications (including a paired phone), and reopening after a restart. Settings › Agents › MCP servers adds MCP servers to chats. That list is Tern's, separate from each agent's own configuration.

## Which binary an ACP chat runs

Tern starts `tern acp --typed=NAME`. It resolves the typed command on `PATH`, then either runs it in its own ACP mode or hands it to an npm adapter that Tern installs at the version the ACP registry names:

| Agent | ACP through | Variable Tern sets | Runs |
| --- | --- | --- | --- |
| `claude` | `@agentclientprotocol/claude-agent-acp` | `CLAUDE_CODE_EXECUTABLE` | the `claude` found on `PATH` |
| `codex` | `@agentclientprotocol/codex-acp` | `CODEX_PATH` | the `codex` found on `PATH` |
| `copilot` | `copilot --acp` | none | the `copilot` found on `PATH` |
| `agy` | `agy acp` | none | the `agy` found on `PATH` |

So a wrapper script on `PATH` still runs under ACP. Without the variable, an adapter falls back to the agent version bundled with it. The adapters need node or bun on `PATH`. An adapter can need a newer agent CLI than the user has installed and then fails the session at startup with an outdated-CLI error. Update the CLI rather than changing Tern's settings. Settings › Agents › Custom agents adds any other command that speaks ACP over stdio.

## Start an agent from a script

- For one-shot, scriptable work, run the non-interactive form as the block's command and wait for its exit.

  ```text
  tern new tab SESSION --keep-open --json -- claude -p "PROMPT"
  tern wait SESSION/ID --until exit --timeout SECONDS
  tern capture SESSION/ID --scrollback
  ```

- A long-lived agent the user will watch: `tern new tab SESSION --keep-open --json -- claude` opens it as a chat when ACP chats are on. Read it with `tern capture SESSION/ID --surfaces`, which returns the chat surface's text instead of the terminal grid.
- For a terminal agent you drive with keys, start `tern plain claude` in a shell block, then `send` and `capture`. Terminal interfaces redraw, so read the captured screen rather than expecting a log.
- Starting an agent spends the user's model quota. Start one only when the task calls for it.

## Read an agent's state

- `tern inspect --json` reports `working` and `quiet_ms` for every pane, agent or not.
- Agent states (`working`, `waiting_input`, `idle`, `exited`) are exposed to plugins as the `agent_state` window event and `cx.agents:list()`. `tern docs reference/events` documents them. The `tern events` command line stream and `tern wait` do not carry them.
- An agent waiting on the user shows as a card at the window's top right and in the notification center. Answer such prompts only when the user delegated that decision.

## Report status to Tern

To alert the user from a pane, such as when a long task ends, print a desktop notification. It shows as a toast and in the inbox:

```sh
printf '\033]9;%s\007' 'Build finished'
printf '\033]777;notify;%s;%s\007' 'Build' 'finished in 4m'
```

`OSC 9;4;STATE;PERCENT` is a progress report, not a notification. Settings › Terminal › Security › Program notifications can turn alerts off.

A program reports its own state with OSC 7501 (Program Status Protocol 0.4): `idle`, `working`, `blocked`, `done`, `error`, with hierarchical ids and `permission`, `question`, and `auth` kinds. Working and blocked percentages show in the pane's progress bar. Out of sight, `blocked`, `done`, and `error` enter the inbox and notifications.

```text
ESC ] 7501 ; state=working:app=NAME:progress=40 BEL
ESC ] 7501 ; state=blocked:id=deploy:kind=permission:title=BASE64:msg=BASE64 BEL
```

`title` and `msg` are base64. A new shell prompt drops `working` and `blocked` records. `done` and `error` records survive. Programs that report this way do not also get their OSC 9, 99, or 777 alerts shown. Full rules: `tern docs scripts/terminal`, section "Program status reports".

## Ask omp from a shell

- In zsh, bash 4.4+, fish, PowerShell, and xonsh, a line starting with `?` is a question for omp, not a command. `tern run BLOCK '? ...'` therefore asks omp. Never start a scripted command with `?`.
- `tern ask QUESTION` asks the same way from any shell and prints a proposed command instead of placing it on the prompt. It runs omp with the `@smol` model and low thinking. `TERN_ASK_MODEL` and `TERN_ASK_THINKING` change them. Do not pass `--help` as a question. Read `tern docs guides/shell` instead.
