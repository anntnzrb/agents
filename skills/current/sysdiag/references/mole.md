# Mole (`mo`)

Mole cleans caches, app leftovers, and project build output, uninstalls apps, and reports disk use and system status. It has three separate editions with different flags. Verified against macOS 1.78.0, Windows 1.48.0, and Linux 0.11.0.

## Contents

- [Pick the edition](#pick-the-edition)
- [Commands without a terminal](#commands-without-a-terminal)
- [Clean](#clean)
- [Purge](#purge)
- [Uninstall](#uninstall)
- [Installers, optimize, and slim](#installers-optimize-and-slim)
- [Protect a path](#protect-a-path)
- [Read-only JSON](#read-only-json)
- [What can be undone](#what-can-be-undone)

## Pick the edition

`mo --version` names the edition on its second line: `macOS:`, `Windows:`, or `OS:` for Linux. Never carry a flag from one edition to another. When a flag is rejected, trust `mo <command> --help`.

The Linux edition reads its package caches from pacman, apt, dnf, and rpm-ostree. On other distributions, NixOS included, it still cleans user caches, the Trash, and the systemd journal.

## Commands without a terminal

An agent shell has no terminal, and Mole behaves differently there.

| Command | macOS | Windows | Linux |
| --- | --- | --- | --- |
| `mo clean`, `mo optimize` | Start at once, no prompt | Start at once, no prompt | Start at once, no prompt |
| `mo purge` | Refuses without `--yes` | Hand to the user | Refuses without `--yes` |
| `mo uninstall` | Hand to the user | Hand to the user | Hand to the user |
| `mo installer` | Lists only; hand to the user | Hand to the user | Not available |
| `mo slim` | Lists only; hand to the user | Not available | Not available |
| `--whitelist`, `--paths` editors | Hand to the user | Hand to the user | Hand to the user |

`--dry-run` works from an agent shell for every removing command above. Put a real run in the background: a large clean takes minutes.

Never run `sudo` or start an elevated shell. Mole can still use administrator access by itself: on macOS and Linux `mo clean` adopts a cached or passwordless `sudo` without asking, then trims system caches, package files, or journal logs. Before a real run, check with `sudo -n -v` on macOS or `sudo -n true` on Linux; neither prompts. When it succeeds, the run includes the system section. Get approval for it, [protect](#protect-a-path) those items, or hand the run to the user. On macOS, `mo optimize` does the same.

Without administrator access Mole skips the system section. To include it, the user runs `mo clean` in their own terminal, or `mo clean --system` in an elevated PowerShell on Windows.

## Clean

1. Run `mo clean --dry-run`.
2. Read the exact paths. macOS writes them to `~/.config/mole/clean-list.txt`, and Windows to `%USERPROFILE%\.config\mole\clean-list.txt`. Linux prints a summary only.
3. Read the terminal summary too. The list has no line for items that run another tool, such as `Nix store garbage · would clean` or `uv cache · would run uv cache prune`. Entries marked `counted under` are already in another total.
4. Compare both with what the user approved. If the preview failed, the list is older than the run, or an item is unknown, stop.
5. Run `mo clean`. It scans again, so an item that was skipped or empty in the preview can be removed now.
6. Report from `mo history --json --limit 1` and the command summary.

`mo clean` accepts no category or path filter: it removes everything it finds. When the user wants only some of it, protect the rest first and confirm that in a new preview. When you cannot protect it, use single `sysdiag clean <id>` targets instead.

Check these in every preview:

- Trash. The macOS and Linux editions empty the user's Trash. Protect it even when the preview shows it empty, unless the user approved emptying it: `~/.Trash` on macOS or the `Trash` label on Linux. The Windows edition never empties the Recycle Bin. macOS reports `Trash · skipped` when the terminal lacks Full Disk Access.
- Logs in `~/Library/Logs`. They do not come back. Keep them when someone is still diagnosing a problem.
- Nix store garbage. On macOS it runs `nix-store --gc` and keeps profile generations. The Linux edition does not collect the Nix store; use `sysdiag clean nix-garbage`.
- Open apps. Mole skips many caches while their app runs, but not reliably: a macOS clean emptied the cache of an open Firefox and logged only a failure. If an open app matters, have the user quit it or protect its cache folder first.
- Caches with a high cost to refill, such as Go modules on a slow network.

A line that says `skipped` is Mole's decision: the owning app runs, or Mole cannot tell. Do not delete that path another way. Quit the app and run again if the user wants it.

Extra scopes, only when asked: `--external <volume>` on macOS, which removes `.TemporaryItems` and any unprotected `.DS_Store` and `._*` files and needs its own preview; `--gpu-shaders` on Windows and Linux, `--game-media` on Windows.

## Purge

`mo purge --dry-run` lists build output and dependency folders inside known project roots. It takes no path. The user changes the scanned roots with `mo purge --paths`.

`mo purge --yes` on macOS and Linux removes every eligible item and skips anything changed in the last 7 days. `node_modules`, `venv`, `vendor`, and `Pods` need a network install to come back; `target`, `build`, and `dist` need only a rebuild. Say which kind is on the list.

## Uninstall

1. Get exact names from `mo uninstall --list`. It prints JSON on macOS and Windows when the output is not a terminal.
2. Preview. On macOS and Linux pass the name: `mo uninstall --dry-run <name>`. On Windows the command takes no name.
3. Show which personal data goes and which stays. On macOS `--keep-data` keeps all of it and `--with-data` selects all of it. Preview with the same flag the real command will use.
4. Name the effects outside the Trash: a Homebrew cask goes through `brew uninstall`, which also removes dependencies nothing else needs, and a Linux package manager can remove other packages and Snap data.
5. Give the user the real command for their terminal. Never suggest `--permanent` unless they ask to skip the Trash.

On Windows, prefer RBU for uninstalls. It takes app ids, runs without a terminal, and cleans leftovers with a registry backup.

## Installers, optimize, and slim

- `mo installer --dry-run` finds downloaded installer files. Entries marked `Homebrew` belong to the Homebrew cache; `mo clean` handles them.
- `mo optimize` is maintenance, not cleanup, and never part of a delegated "safe" request. On macOS it can also delete download-quarantine, notification, and usage history, reset network routes, and change Finder preferences. Use it only for a matching symptom: run `mo optimize --dry-run`, explain each listed effect, and get approval for them. It has its own protection list, `mo optimize --whitelist`.
- `mo slim --dry-run` lists Intel code in universal apps. App updates bring it back.

## Protect a path

- macOS: `~/.config/mole/whitelist`, one path per line. If the file exists, append after the user agrees. If it does not, ask the user to run `mo clean --whitelist` once, because a new file replaces the built-in defaults.
- Windows: `%USERPROFILE%\.config\mole\whitelist.txt`, one path or wildcard per line, UTF-8 with BOM. Creating it keeps the defaults.
- Linux: `mole/whitelist` under `$XDG_CONFIG_HOME`, or under `~/.config` when that is unset, one entry per line: a path, or an item's label, such as `Trash`. A preview line can add words to the label: the label for `Journal logs older than 2 weeks` is `Journal logs`. A protected item shows `would skip (whitelist)`. There are no defaults to lose, so you may create it. Remove entries that were only for this run.

These files protect against `mo clean`. Preview again and confirm that the item is gone from the list or marked as protected. Do not run without that confirmation.

## Read-only JSON

| Command | Use |
| --- | --- |
| `mo analyze --json [path]` | Sizes under any path. Put `--json` first. `cleanable: true` marks what `mo clean` or `mo purge` covers. `scan_status: partial` means the sizes are a lower bound. Entries can nest, so do not add them up. |
| `mo status --json` | One health snapshot |
| `mo history --json --limit N` | What Mole did, N from 1 to 200. Previews appear as `<command>-dry-run`, so read the action of each entry. No match means no record, not proof that Mole left the file alone. |

Always pass `--json`. In a terminal these commands open a full-screen interface instead, which you must never parse. `mo status --watch --interval 1s` streams one JSON object per line; stop it after the samples you need.

## What can be undone

| Command | Result |
| --- | --- |
| `clean`, `purge`, `optimize` | Permanent in every edition |
| `installer` | Permanent on macOS, Recycle Bin on Windows |
| `uninstall` | On macOS the app and leftovers go to the Trash, except what Homebrew removes itself. On Linux the package manager removes the app and leftovers go to the Trash. On Windows the vendor uninstaller runs and leftovers go to the Recycle Bin. |

Never run `mo update` or `mo remove` unless the user asks.
