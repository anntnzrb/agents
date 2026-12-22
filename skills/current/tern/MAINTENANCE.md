# tern maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when Tern releases a new version, when the probe reports drift, or when an agent reports that Tern behaved unlike this skill.

## Rule: verify, never carry forward

Tern's source, manual, help strings, and changelog live in [`stencil-hq/tern`](https://github.com/stencil-hq/tern), tagged `vVERSION` per release. Syntax, flags, JSON keys, and manual claims are verified against the release tag; runtime behavior an agent acts on is verified with the probe or a disposable session.

- Source and manual: verified against `v1.0.2` (`2d7f51514`).
- Live probe: `tern 1.0.2` on macOS arm64 with bash and a private daemon. Parking and agent reads used a headless control window. Native browser and automatic block closure checks used `tern 1.0.1`. Windows rows were last observed on `tern 0.9.58` from WSL.

Re-verify each fact before changing the skill. Do not assume a fact carries over to a new release.

## Facts to re-verify

| Fact | Where the skill depends on it | How to verify |
| --- | --- | --- |
| Command syntax, flags, and LAUNCH options | `SKILL.md` recipes, `panes.md` | `SYNTAX` in `app/tern/src/daemon/cli.rs` and the `daemon.cli.*` strings in `app/tern/locales/daemon.toml` |
| `tern events` kinds | `panes.md` Event stream | `Events::NAMED` in `app/tern/src/daemon/wire/types.rs` |
| `ls --json` block keys, session `parked` and top-level `detached` | `panes.md` JSON shapes | `Block`, `SessionView`, `Tree` and `tree()` in `app/tern/src/daemon/script.rs` |
| Parking and focus | `panes.md` Parked blocks | `docs/src/scripts/sessions.md`. Park a disposable block and unpark with `--no-focus`. Check its new tab and unchanged focus. |
| Agent selectors, messages and wait outcomes | `agents.md` Read an agent's state | `app/tern/src/daemon/agents.rs` and `docs/src/scripts/sessions.md`. Check `agents list`, `agents get ID` and `agents transcript ID 1` on a private control endpoint. |
| Plugin scenarios and window APIs | `extend.md`, `hosts-and-config.md` | `docs/src/reference/cli.md`, `api-window.md` and `events.md`. Run `tern plugin test DIR SCENARIO --out OUT` on a reviewed package and inspect the shot. |
| Which panes hibernate and how they wake | `panes.md` Sleeping panes, `agents.md` | Module comment in `app/tern/src/daemon/server/hibernate.rs` and `docs/src/reference/actions.md` |
| ACP agents, adapters, and the variables Tern sets | `agents.md` | `BUILTINS` in `lib/acp/src/catalog.rs` |
| Typed-agent hook coverage and escapes | `agents.md` | `docs/src/guide/agents.md` and `app/tern/src/acp/typed/grammar.rs` |
| Browser op names and fields; other ops go to the `webcall` table | `browser.md` | `on_block` and the module comment in `app/tern/src/view/automation.rs`, `lib/webview/src/call.rs`, `docs/src/scripts/control.md` |
| Remote sharing, STUN and port mapping flags, host key rotation dates | `hosts-and-config.md` Remote hosts | `docs/src/guide/remote.md` |
| `tern report` flags, limits, and output | `hosts-and-config.md` Source and issues | `docs/src/reference/cli.md`, section "`tern report`" |
| Plugin install sources and the example plugin path | `hosts-and-config.md` Plugins | `docs/src/reference/cli.md` and `docs/src/index.md`, section "The SDK" |
| Windows blocks run through the Windows shell, PowerShell reports a failing status as 1, and WSL reaches Tern as `tern.exe` | `panes.md` Windows and WSL | From WSL: `tern.exe new tab S --keep-open --json -- wsl.exe -e sh -c 'exit 3'`, then `tern.exe wait S/ID --until exit` and `tern.exe ls --json` `program` |
| Lensed output captures as plain text, and `--surfaces` returns a page surface's text | `panes.md` Read output, `agents.md` | `capture` in `lib/term/src/screen/export.rs` |
| Lens matching rules, plugin develop loop, SDK packages and helpers | `extend.md` | `docs/src/guides/lenses.md`, `docs/src/guides/getting-started.md`, `docs/src/guides/debugging.md`, `docs/src/protocol/sdks.md`, `sdk/python/README.md` |
| Notification escapes and `9;4` progress | `agents.md` Report status | `lib/term/src/notify.rs`, `docs/src/guide/terminal.md` |
| Repository layout table | `hosts-and-config.md` Source and issues | `ls` of the checkout at the tag |
| Manual map pages exist | `hosts-and-config.md` Manual map | Each page under `docs/src/` |
| Manual search misses return `[]` with status 0, unknown pages exit 2, and `--pane` can launch Tern | Preconditions, Manual map | `tern docs search xxxnohits999 --json`, `tern docs xxxnohits999` |
| A new session stays hidden only with an existing session | Preconditions, Rules | `cli.py probe`: `new_session_hidden`. On an empty daemon the probe must refuse before creation. See `open_tab` and `kill_session` in `app/tern/src/daemon/script.rs`. |
| Hidden panes run at 80x24 | Run and collect, `panes.md` | `cli.py probe`: `hidden_pane_size` |
| `wait --until exit` returns the program's status | Rules, Run and collect | `cli.py probe`: `wait_exit_status` |
| `capture` reads an exited kept-open block | Run and collect | `cli.py probe`: `capture_text` |
| `send keys ctrl+c` interrupts, and `C-c` is rejected | Drive an interactive program | `cli.py probe`: `send_ctrl_c`, then check that `tern send BLOCK keys C-c` exits 1 |
| `wait --until prompt` detects OSC 133;A and 133;B on one line and across a newline | Rules, `panes.md` Wait | `cli.py probe`: `wait_prompt_osc133_one_line`, `wait_prompt_osc133_two_line`. `wait_prompt_shell` shows the user's own prompt and has no expectation |
| Prompt readiness does not imply command success | Rules, `panes.md` Wait | In a disposable bash pane, `tern run S/ID false`, then `tern wait S/ID --until prompt --timeout 5` returns 0. Run `echo "last=$?"` and capture `last=1` |
| A window can close a block after exit 0 without `--keep-open`. A daemon alone retains it. | Run and collect | `tern new tab S --json -- sh -c 'exit 0'`. After closure `tern wait S/ID --until exit` fails with status 1. Compare with a private daemon without a window. |
| Words after `--` are quoted for the login shell and reach the program literally | Run and collect, `panes.md` Create blocks | `Launch::resolve` in `app/tern/src/daemon/script.rs`; live: `tern new tab S --keep-open --json -- echo a '|' cat` prints the literal arguments |
| `new tab` without `--cwd` starts in the caller's directory | Run and collect | Create a tab from another directory and read `cwd` in `tern ls --json` |
| `browser open` needs a numeric `owner`, `eval` takes `function`, and `events` pages with `after` | `browser.md` | Parked page (`"show": false`) on a disposable session, then send each op |
| Tern and omp reports cross trackers | `hosts-and-config.md` Source and issues | `gh issue list -R can1357/oh-my-pi --state all --search tern` and `gh issue list -R stencil-hq/tern --state all --search omp` both return the other product's issues |
| `?` lines and `tern ask QUESTION` go to omp | Rules, `agents.md` | `docs/src/guides/shell.md`, section "Asking omp with `?`" |

## Probe implementation

`scripts/cli.py` resolves Tern from `TERN_CLI` (a shell-quoted command line, used by the tests), then `TERN_EXE` (set by Tern in its panes), then `tern` on `PATH`. The documented expectations are constants in that file: `EXIT_CODE`, `HIDDEN_SIZE`, and `OSC_PROMPTS`. The default shell's prompt wait depends on the user's prompt, so it is reported without an expectation. `prompt_wait_usable` reports that observation because agents act on it.

The tests replace Tern with `tests/fakes/fake_tern.py`, which needs no running Tern.

## Update procedure

A request such as "Tern updated" is enough to start this procedure. Run it to completion without further prompts. Stop only for a step that needs the user, such as one the `SKILL.md` Rules reserve for them. Run commands from the agents repository checkout, with a Tern checkout at `TERN` (a shared upstream checkout, or a fresh clone).

1. Find the newest release tag: `git -C TERN fetch --tags` and `git -C TERN tag --sort=-v:refname | grep '^v' | head -1`. If it matches the tag in [Rule](#rule-verify-never-carry-forward), report "already current" and stop.
2. List the leads:

   ```text
   git -C TERN diff OLD NEW -- app/tern/CHANGELOG.md docs/src app/tern/locales/daemon.toml app/tern/locales/core.toml app/tern/src/daemon/{cli,agents,wire/types,script}.rs app/tern/src/acp/typed app/tern/src/plugins/cli.rs lib/acp/src/catalog.rs app/tern/src/view/automation.rs lib/webview/src/call.rs lib/term/src/screen/export.rs sdk
   ```

   Every changelog entry an agent would act on, new or removed command, flag, event kind, JSON key, ACP agent, or browser op, and every changed manual page in the map is a lead.
3. Run `uv run --script skills/current/tern/scripts/cli.py probe` on macOS or Linux with the new release installed. Each drifted check is a lead.
4. Resolve each lead. Read the changed source and manual. Confirm any behavior an agent would act on in a disposable `tern new session` that you kill afterwards. Then edit the files that state it:
   - New capability an agent needs: add it to the routed reference. Add it to `SKILL.md` only when it changes a rule or the core recipe.
   - Changed behavior: rewrite the statement and its row in the fact table.
   - Removed command, flag, or page, or a stale claim: delete it from the skill, the manual map, and the fact table.
   - Probe drift: update the constant in `scripts/cli.py`, the fake in `tests/fakes/` when real output changed shape, and the prose together.
5. Re-verify every fact in the table that steps 2 and 3 do not cover, including the rows that point to GitHub. Do not carry a fact forward because its file did not change.
6. Search the tracker for the new release: `gh issue list -R stencil-hq/tern --state all --search "VERSION"`. A reported regression in a documented behavior is a lead.
7. Update the tag and probe results in [Rule](#rule-verify-never-carry-forward). Mention a version in agent instructions only when it changes what to do. Write the skill as a description of the current release, never as a history of earlier ones.
8. Run the checks below, then the probe again. Both must pass. Report each lead and how you resolved it: added, rewritten, deleted, or verified unchanged.

## Checks

Run from the agents repository checkout after changing the skill:

```text
uv run --script skills/current/skill-creator/scripts/cli.py gates skills/current/tern --tests
uv run --script skills/current/skill-creator/scripts/cli.py quick-validate skills/current/tern
uv run --script skills/current/skill-creator/scripts/cli.py lint skills/current/tern
```
