# tern maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when Tern updates to a new version, when the probe reports drift, or when an agent reports that Tern behaved unlike this skill.

## Rule: verify, never carry forward

Tern is closed source, updates itself, and its manual can disagree with its behavior. Verified against `tern 0.9.58 (c20453c)` on macOS with bash and the installed manual. Re-verify each fact from a live probe or the installed `tern docs` before changing the skill. Do not assume a fact carries over to a new build.

## Facts to re-verify

| Fact | Where the skill depends on it | How to verify |
| --- | --- | --- |
| Manual search misses return `[]` with status 0, unknown pages exit 2, and `--pane` can launch Tern | Preconditions, `hosts-and-config.md` Manual map | `tern docs search xxxnohits999 --json`, `tern docs xxxnohits999`, and `tern docs reference/cli` for window behavior |
| Offscreen output names, skipped commands, and implicit control targets | `hosts-and-config.md` Developer tooling | Run the `smoke.txt` example in a fresh directory. Compare both files with `tern help dev` and check `tern docs scripts/index` for skips and endpoint selection. |
| `new session` from the command line is hidden (`shown: false`) | Rules, Run and collect | `cli.py probe`: `new_session_hidden` |
| Hidden panes run at 80x24 | Run and collect, `panes.md` | `cli.py probe`: `hidden_pane_size` |
| `wait --until exit` returns the program's status | Rules, Run and collect | `cli.py probe`: `wait_exit_status` |
| `capture` reads an exited kept-open block | Run and collect | `cli.py probe`: `capture_text` |
| `send keys ctrl+c` interrupts, and `C-c` is rejected | Drive an interactive program | `cli.py probe`: `send_ctrl_c`, then check that `tern send BLOCK keys C-c` exits 1 |
| `wait --until prompt` detects OSC 133;A and 133;B both on one line and across a newline | Rules, `panes.md` Wait | `cli.py probe`: `wait_prompt_osc133_one_line`, `wait_prompt_osc133_two_line`. `wait_prompt_shell` shows the user's own prompt and has no expectation |
| Prompt readiness does not imply command success | Rules, `panes.md` Wait | In a disposable bash pane, `tern run S/ID false`, then `tern wait S/ID --until prompt --timeout 5` returns 0. Run `echo "last=$?"` in that pane and capture `last=1`. |
| A block that exits 0 without `--keep-open` closes, and `wait` on it fails with status 1 | Run and collect, `panes.md` Create blocks | `tern new tab S --json -- sh -c 'exit 0'`, then `tern wait S/ID --until exit` |
| The command after `--` runs without a shell | Run and collect, `panes.md` Create blocks | `tern new tab S --keep-open --json -- echo a '|' cat` prints the literal arguments |
| `new tab` without `--cwd` starts in the caller's directory | Run and collect | Create a tab from another directory and read `cwd` in `tern ls --json` |
| `tern events` carries no command start or finish events | Rules, `panes.md` Event stream | `timeout 6 tern events` while a probe block runs a command, then list the `event` kinds |
| `browser open` needs a numeric `owner`, `eval` takes `function`, and `events` pages with `after` | `browser.md` | Parked page (`"show": false`) on a disposable session, then send each op |
| Settings can override the browser store when `profile` is absent | `browser.md` | `tern docs reference/api-window`, section "Browser cx", and `tern docs guide/blocks` for profiles and extensions |
| The ACP hook catches `command claude`, and `tern plain claude` escapes | `agents.md` | In a disposable session, type each and read `tern process BLOCK --json` `foreground.argv` |
| ACP chats get `CLAUDE_CODE_EXECUTABLE` and `CODEX_PATH` set to the typed command on `PATH` | `agents.md` | Put disposable `claude` and `codex` stubs first on the pane's `PATH`. Have each record its own path and only the named variable. Check `type -P` before testing the hook. |
| Claude ACP adapter minimum Claude Code version | `agents.md` | `claude-cli.d.ts` in the bundled `claude-agent-acp` package under Tern's `agents/claude` directory |
| `remote host-key` is read-only and reports legacy keys during the rotation, and old keys are refused from 2027-01-07 | `hosts-and-config.md` Remote hosts | `tern docs guide/remote`, sections "Serving this machine" and the host key rotation after it |
| Tern's source is unpublished, `stencil-hq/tern-sdk` is the only public repository, and app issues go to its tracker under `[app]` titles | `hosts-and-config.md` Sources and issues | `gh api orgs/stencil-hq/repos -q '.[].full_name'`, `gh issue list -R stencil-hq/tern-sdk --limit 20`, and `tern docs index`, section "The SDK". If an app source repository or a different tracker appears, rewrite that section |
| Tern and omp reports cross trackers | `hosts-and-config.md` Sources and issues | `gh issue list -R can1357/oh-my-pi --state all --search tern` and `gh issue list -R stencil-hq/tern-sdk --state all --search omp` both return the other product's issues |
| `?` lines and `tern ask QUESTION` go to omp | Rules, `agents.md` | `tern docs guides/shell`, section "Asking omp with `?`", without sending a question |

## Probe implementation

`scripts/cli.py` resolves Tern from `TERN_CLI` (a shell-quoted command line, used by the tests), then `TERN_EXE` (set by Tern in its panes), then `tern` on `PATH`. The documented expectations are constants in that file: `EXIT_CODE`, `HIDDEN_SIZE`, and `OSC_PROMPTS`. The default shell's prompt wait depends on the user's prompt, so it is reported without an expectation. `prompt_wait_usable` reports that observation because agents act on it.

`surface` runs only read-only help commands. It prints `tern help`, each scripting command's `--help` without the shared boilerplate, the `tern help dev` usage lines, the manual page list, and a hash of every manual page. It creates no session. Add a new command to `SURFACE_COMMANDS` when you document it.

The tests replace Tern with `tests/fakes/fake_tern.py`, which needs no running Tern.

## Update procedure

A request such as "Tern updated" is enough to start this procedure. Run it to completion without further prompts. Stop only for a step that needs the user, such as one the `SKILL.md` Rules reserve for them. Run all commands from the agents repository checkout.

1. Run `tern --version`. If it matches the build in [Rule](#rule-verify-never-carry-forward) and the snapshot, report "already current" and stop.
2. Run `uv run --script skills/current/tern/scripts/cli.py surface > /tmp/tern-surface.md`. Compare it with `diff -u skills/current/tern/references/surface-snapshot-*.md /tmp/tern-surface.md`. Every changed help line, new or removed command, flag, or manual page, and changed page hash is a lead.
3. Run `uv run --script skills/current/tern/scripts/cli.py probe`. Each drifted check is a lead.
4. Resolve each lead. Read the changed `tern docs` pages and help text. Confirm any behavior an agent would act on in a disposable `tern new session` that you kill afterwards. Then edit the files that state it:
   - New capability an agent needs: add it to the routed reference. Add it to `SKILL.md` only when it changes a rule or the core recipe.
   - Changed behavior: rewrite the statement and its row in the fact table.
   - Removed command, flag, or page, or a stale claim: delete it from the skill, the manual map, and the fact table.
   - Probe drift: update the constant in `scripts/cli.py`, the fake in `tests/fakes/` when real output changed shape, and the prose together.
5. Re-verify every fact in the table that the probe does not cover, including the rows that point to GitHub. Do not carry a fact forward because its page did not change.
6. Search the trackers for the new build. Run `gh issue list -R stencil-hq/tern-sdk --state all --search "VERSION"` with the version from `tern --version`. A reported regression in a documented behavior is a lead.
7. Save the new snapshot as `skills/current/tern/references/surface-snapshot-YYYY-MM-DD.md` and delete the previous one. Update the verified build in [Rule](#rule-verify-never-carry-forward). Mention a version in agent instructions only when it changes what to do.
8. Run the checks below, then the probe again. Both must pass. Report each lead and how you resolved it: added, rewritten, deleted, or verified unchanged.

## Checks

Run from the agents repository checkout after changing the skill:

```text
uv run --script skills/current/skill-creator/scripts/cli.py gates skills/current/tern --tests
uv run --script skills/current/skill-creator/scripts/cli.py quick-validate skills/current/tern
uv run --script skills/current/skill-creator/scripts/cli.py lint skills/current/tern
```
