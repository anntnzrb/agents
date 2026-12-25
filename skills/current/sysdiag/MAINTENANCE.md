# sysdiag maintenance

Maintainer procedure, not loaded by `SKILL.md`. Run it when Mole, Czkawka, or RBU releases a new version, when a documented command is rejected or behaves differently, or when the user asks to update the cleanup tools.

The sysdiag CLI itself has its own rules under "Evolution and documentation workflow" in `SKILL.md`. This page covers only the external cleanup tools.

## Pins

`UPSTREAM.json` holds one repository, and Mole publishes three editions as separate release streams, so the pins live here.

| Tool | Repository | Verified release | Commit | Reference |
| --- | --- | --- | --- | --- |
| Mole, macOS | `tw93/Mole`, branch `main` | `V1.78.0` | `4dd5c5a7` | `references/mole.md` |
| Mole, Windows | `tw93/Mole`, branch `windows` | `V1.48.0-windows` | `3b0716bc` | `references/mole.md` |
| Mole, Linux | `tw93/Mole`, branch `linux` | `V0.11.0-linux` | `629608cc` | `references/mole.md` |
| Czkawka | `qarmin/czkawka` | `12.0.2` | `f9be31f5` | `references/czkawka.md` |
| RBU | `5wi5wi/RBU-Rust-Bulk-Uninstaller` | `v0.7.0` | `4dc6f110` | `references/rbu.md` |

Observed by running: Mole macOS previews and a real clean, a Mole Linux preview and real clean on NixOS, and every Czkawka fact below on Linux x86-64. Mole Windows comes from its agent reference, and RBU from its source. Neither was run. Environments and results are in [the snapshot](references/cleanup-tools-snapshot-2026-12-25.md). Replace it with a new dated file on every update.

## Rule: the release wins over the default branch

Read source at the release tag, never at the default branch. The default branch documents commands that no release has: Czkawka's `disk-usage` was on `master` and absent from `12.0.2`. When source and the released binary disagree, document what the binary does.

## Where to look

| Tool | Read | Skip |
| --- | --- | --- |
| Mole | `skills/mole/SKILL.md` and `skills/mole/references/{macos,windows}.md` (upstream's own agent guide, on `main`), `bin/{clean,purge,uninstall,installer}.sh`, `lib/clean/`, `lib/optimize/tasks.sh`, `lib/core/sudo.sh`, for Windows `bin/*.ps1` on its branch, and for Linux `README.md` and `bin/` on its branch | `docs/`, translated READMEs, the paid app, `cmd/*_test.go` |
| Czkawka | `czkawka_cli/src/commands.rs`, `czkawka_cli/src/main.rs`, `czkawka_core/src/common/{deletion,items}.rs`, `CHANGELOG.md` | `krokiet/`, `czkawka_gui/`, `cedinia/`, the examples in `--help` |
| RBU | `crates/rbu-cli/src/cli.rs`, `crates/rbu-cli/src/exit.rs`, `crates/rbu-cli/src/commands/`, `crates/rbu-core/src/junk/cleanup.rs`, `CHANGELOG.md` | `crates/rbu-gui/`, benchmark notes |

## Facts to re-verify

Use disposable files in `<temp-dir>` for every Czkawka check. Never test a removing command on real data, and never run a real `mo clean` only to verify a fact.

| Fact | Used in | How to verify |
| --- | --- | --- |
| `mo clean` and `mo optimize` start without a prompt off a terminal | `SKILL.md` Clean up, `mole.md` | Search `-t 0` in `bin/clean.sh` and `bin/optimize.sh` at each edition's tag |
| `mo clean` empties the Trash on macOS and Linux, not on Windows | `SKILL.md` Clean up, `mole.md` Clean | `Trash` in `lib/clean/user.sh`; the Linux dry run; the Windows agent reference |
| Mole adopts cached or passwordless `sudo` off a terminal | `SKILL.md` Clean up, `mole.md` | `adopt_sudo_session` in `lib/core/sudo.sh` (macOS), `prompt_for_system_clean` in `bin/clean.sh` (Linux) |
| `mo clean` has no category filter | `mole.md` Clean | The option parser in `bin/clean.sh` |
| `mo purge` refuses without `--yes` off a terminal and skips the last 7 days | `mole.md` Purge | `bin/purge.sh`, and on macOS `lib/clean/project.sh` |
| A macOS clean can empty the cache of a running Firefox | `mole.md` Clean | Observed once, see the snapshot. Check `_firefox_process_state` and the user cache sweep in `lib/clean/user.sh` |
| Nix garbage collection keeps profile generations | `mole.md` Clean | `nix-store --gc` in `lib/clean/dev.sh` |
| Whitelist files, and which edition replaces its defaults | `mole.md` Protect a path | The agent references |
| Czkawka command list | `czkawka.md` Commands | `czkawka_cli --help` on the released binary |
| A missing `-r` folder is only a warning, and one original can then be deleted | `czkawka.md` Rules | Two identical files, `-r <missing-dir> -D AEN -Q` |
| The hash cache can report a changed file as a duplicate; `-H` prevents it | `czkawka.md` Rules | Scan a pair over 1 MB, change one in the middle, restore its modification time, scan with and without `-H` |
| `-Q` does not stop `-F` | `czkawka.md` Rules | `bad-names -u -F -Q` on a file named `x.TXT` |
| `-D` deletes without a prompt; `-Q` previews; `-y` uses the Trash | `czkawka.md` | Two identical files, then each flag |
| With `-r`, every copy outside the reference folder goes, for any `-D` method | `czkawka.md` Remove duplicates | One reference file and three copies with different dates, `-Q` with `AEN`, `AEO`, `ON`, `OO` |
| `-d` takes one value | `czkawka.md` Scan | `dup -d <a> <b>` fails with an unexpected argument |
| Exit `11` on a find, `0` with `-W`, `0` for a missing folder | `czkawka.md` Scan | Run each case |
| JSON shapes with and without `-r`, and `{}` when empty | `czkawka.md` Read the results | `-C` on the same files |
| A real run prints no list of deleted files | `czkawka.md` Read the results | `-D AEN -y` on disposable files |
| `temp` matches `.bak`, `.dmp`, and `~` | `czkawka.md` Rules | `TEMP_EXTENSIONS` in `czkawka_core/src/tools/temporary/mod.rs` |
| RBU scans leftovers again after the uninstall and takes no path list | `rbu.md` Clean leftovers | `run_cleanup` in `commands/uninstall.rs` |
| RBU uninstalls without a prompt and skips apps with no silent uninstaller | `rbu.md` | `run` and `can_run_noninteractive` in `commands/uninstall.rs` |
| RBU leftovers use the Recycle Bin and a `.reg` backup | `rbu.md` | `run_cleanup` in `commands/uninstall.rs`, `backups_root_in` in `footprint.rs` |
| RBU exit codes | `rbu.md` | `exit.rs` |
| `brew exec --formulae=<name> -- <command>` installs a missing formula and leaves it installed | `SKILL.md` Clean up | `brew exec --help`, then `brew list` afterwards |
| Package names in the install table | `SKILL.md` Clean up | Homebrew, Scoop, and winget indexes, and `nix shell nixpkgs#czkawka -c czkawka_cli --version` |

## Update procedure

A request such as "update the cleanup tools" is enough to run this to the end. Run commands from the agents repository, with checkouts at `<upstream-dir>`.

1. Find new releases. Mole tags end in `-windows`, `-linux`, or nothing for macOS:

   ```text
   git -C <upstream-dir> fetch --tags
   git -C <upstream-dir> tag --sort=-creatordate
   ```

   When every pin is current and nothing prompted this update except the calendar, report that and stop. When a command was rejected or behaved differently, continue with step 4 for that tool.
2. For each tool with a new release, diff the "Read" paths between the pinned and the new tag. Each new, removed, or changed command, flag, default, prompt, exit code, or delete target is a lead.
3. Read the tool's release notes for the versions in between, and open issues about data loss.
4. Check every lead and every row above for that tool. For Czkawka, run the released binary. For Mole, compare with `--help` and a dry run on a machine that has it.
5. Edit the reference that owns the fact. Change `SKILL.md` only when tool choice, a deletion rule, or installation changes. Describe the current release, never its history.
6. When a tool gains something that another one here already does, keep one owner in the `SKILL.md` table. Add no second route.
7. Ask whether each tool still earns its place: maintained, usable without a terminal, and with a preview for whatever it removes. Report a tool that fails; replace it only when the user agrees.
8. Update the pins and the "Observed by running" line, then run the checks.

## Tools already judged

These were compared with the current set and left out. Look again only when the stated reason changes.

| Tool | Reason |
| --- | --- |
| MangoDisk CLI | Only a `clean` command, with `recommended` or `all` as the only choices; Mole covers it |
| kondo, oxsweep | Build-output cleanup that `mo purge` covers |
| fclones | Exact duplicates only; Czkawka covers them |
| dua, SquirrelDisk | Disk-usage views that `mo analyze --json` covers; their cleanup is interactive |

## Checks

```text
uv run --script <galeno-dir>/scripts/cli.py quick-validate <skill-dir>
uv run --script <galeno-dir>/scripts/cli.py lint <skill-dir>
uv run --script <galeno-dir>/scripts/cli.py gates <skill-dir> --tests
```
