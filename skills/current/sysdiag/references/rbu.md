# RBU (`rbu.exe`)

RBU uninstalls Windows apps in bulk and cleans what they leave behind. Windows 10 and 11 only. From WSL, call `rbu.exe`; it acts on the Windows host. Verified against the source of release 0.7.0, not by running it.

## Contents

- [Rules that prevent data loss](#rules-that-prevent-data-loss)
- [Uninstall apps](#uninstall-apps)
- [Clean leftovers](#clean-leftovers)
- [Results](#results)

## Rules that prevent data loss

- `rbu uninstall <id>` acts at once. There is no prompt, and without a terminal it also uses the quiet uninstaller. Run it with `--dry-run --json` first, every time.
- An uninstall cannot be undone. Before the first one, offer `--restore-point`, which needs an elevated shell. Never elevate yourself.
- Pass app ids, never a wildcard or a guessed name.
- Never pass `--kill-locking`. It terminates whatever holds the uninstaller open, and the preview does not name those processes. Ask the user to close the apps instead.
- Never run `rbu dead-registry`. It is a registry cleaner, and dead uninstall entries do not slow Windows down.
- Never run `rbu startup disable` or `delete`. They edit the registry. Read entries with `sysdiag startup`, and send the user to Task Manager > Startup apps.
- Never run `rbu update --apply` or `rbu self-clean --all` unless the user asks.

## Uninstall apps

1. List: `rbu list --json --sort size --desc`. Narrow with `--filter <text>`, `--source <source>`, or `--drive D`. Take the exact `id`.
2. Preview: `rbu uninstall <id> [<id> ...] --dry-run --json`.
3. After approval, run the same command without `--dry-run`.
4. Read each result in the JSON.

Without a terminal, a real run skips an app that has no silent uninstaller, although the preview lists it. Give the user that command for their own terminal.

`--all`, `--include-features`, and `--include-updates` add system components to the list. Do not uninstall those as cleanup.

## Clean leftovers

Add `--remove-junk` only when the user asked to clean what the apps leave behind. Without that request, leave it out and mention the option.

1. Look while the app is still installed: `rbu scan-junk <id> --json`. Afterwards RBU no longer knows the app.
2. Preview the uninstall with `--remove-junk good --dry-run --json`. Show folders and registry keys. Name any folder that can hold saves, profiles, or projects.
3. Say that the real run scans again after the uninstaller finishes, so it can remove more than the preview shows. RBU accepts a confidence level, not a list of paths. If the user approves only some paths, leave `--remove-junk` out.
4. Run it, then report the paths and keys from `cleanup` in the JSON, not from `junk`, which lists candidates.

- Use `good` or `very-good`. `questionable` and `bad` match by weak evidence and can hit another app.
- Files go to the Recycle Bin. Registry keys are exported to `%LOCALAPPDATA%\rbu\backups` before RBU deletes them.
- RBU cleans leftovers only for apps that this run removed.
- `--delete-on-reboot` deletes locked files permanently at the next restart and needs an elevated shell. Leave it out unless the user asks.
- `rbu program-files --dry-run --json` lists folders that no installed app claims. Portable apps look the same, so ask about each folder. To remove one, use `--remove --path <dir>`; never `--remove --all` or `--permanent`.

## Results

| Exit code | Meaning |
| --- | --- |
| `0` | Success, or a completed uninstall preview |
| `1` | Failed or aborted, an unknown app id included |
| `2` | Wrong usage |
| `3` | Partial: something was skipped or failed. A restart can still be needed. |
| `4` | Done, and Windows must restart to finish |

Read the per-app status and restart fields in the JSON as well. The exit code alone hides detail.
