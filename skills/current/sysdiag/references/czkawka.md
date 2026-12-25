# Czkawka CLI (`czkawka_cli`)

Czkawka finds files that a cache cleaner cannot judge: duplicates, similar media, empty items, dead links, and broken files. Use the CLI, never the `czkawka_gui` or `krokiet` programs. Verified by running release 12.0.2.

## Contents

- [Rules that prevent data loss](#rules-that-prevent-data-loss)
- [Scan](#scan)
- [Commands](#commands)
- [Remove duplicates](#remove-duplicates)
- [Read the results](#read-the-results)
- [Similar media](#similar-media)

## Rules that prevent data loss

- A real run has no prompt, still exits `0` after a wrong deletion, and prints no list of what it deleted. The preview is the only protection.
- `-Q` previews `-D` only. It does not cover `-F`: `bad-names -F -Q` renames files. For any command with `-F`, preview by leaving `-F` out.
- Stop on any warning or error message. A missing folder is only a warning, and a missing reference folder turns "keep the originals" into "keep any one copy".
- Pass `-H` on every run with `-D`. The hash cache trusts size and modification time, so a changed file can still count as a duplicate.
- Scan named folders such as Downloads. Never use `-D` on a home folder, a drive root, `Library`, `AppData`, a Git repository, a photo or music library managed by an app, a package store, or app data. Identical files there are normal and needed.
- Never use `-D` with `temp`, `big`, `broken`, or `bad-names`. `temp` matches `.bak`, `.dmp`, `.cache`, `.part`, and `~`, which include real backups and active downloads. For the others, size, a failed parse, or an odd name does not make a file unwanted.
- Report results as candidates. The user knows which copy matters.

## Scan

```text
czkawka_cli dup -d <dir> -d <other-dir> -E DEFAULT -m 1000000 -W -N -C <temp-dir>/dup.json
```

| Flag | Meaning |
| --- | --- |
| `-d`, `-e`, `-E`, `-r` | Folder, excluded folder, excluded pattern, reference folder. Each takes one value, so repeat the flag. The examples in `--help` that list several values after one flag fail. Use absolute paths. |
| `-E DEFAULT` | Skips `.git` and `node_modules` contents and some system or cache folders. The CLI does not apply it by itself. It does not skip the rest of a repository, or `~/.Trash` on macOS. |
| `-x IMAGE`, `-x jpg,png` | Only these extensions |
| `-m` | Smallest file for `dup`, in bytes. The default skips files under 8192. |
| `-X` | Stay on one filesystem. Not available on Windows. |
| `-C`, `-p` | Write compact or indented JSON to a file. JSON never goes to stdout. |
| `-N` | Do not print results. Never add `-M`, which hides the warnings and the dry-run list. |
| `-W` | Exit `0` when something is found. Without it, exit `11` means "found", not "failed". |

## Commands

| Command | Finds |
| --- | --- |
| `dup` | Identical files, by hash |
| `image`, `video`, `music` | Similar pictures, videos, and songs. `video` needs `ffmpeg`. |
| `empty-folders`, `empty-files` | Empty items. Some apps need them, so check the parent folder. |
| `symlinks` | Links to a missing target |
| `broken` | Files that do not open |
| `ext`, `bad-names` | Wrong extensions and problem names. `-F` renames files. |
| `big` | Largest files, 50 by default, `-n` to change |
| `temp` | Files with temporary-looking names |
| `exif-remover` | Photo metadata. `-F` writes cleaned copies; `-F -o` overwrites the originals. |
| `video-optimizer` | `transcode` and `crop`. `-F` writes videos, which costs quality and time. |

## Remove duplicates

1. Settle the folders. Ask where the extra copies are when the user named only the originals. Pass only folders that hold copies to `-d`, and never a parent of the originals.
2. Check that the reference folder exists and is readable.
3. Preview, with the same filters as the scan:

   ```text
   czkawka_cli dup -d <folder-with-copies> -r <folder-to-keep> -x IMAGE -E DEFAULT -m 1 -H -D AEN -Q -W -N -C <temp-dir>/preview.json
   ```

4. Read every message. Continue only without warnings and with one `Would delete:` line per expected file. With `-r`, the JSON groups must have the reference shape described below.
5. Show the exact files. If the user wants only some of them, narrow `-d`, `-e`, or `-x` and preview again. There is no way to pass a file list.
6. After approval, preview once more. Stop if the reference folder is gone or the list differs from the approved one.
7. Run the same command with `-y` instead of `-Q`. `-y` moves files to the Trash; `-D` without it deletes permanently.
8. Check that each approved path is gone and that the originals are still there.

With `-r`, every copy outside the reference folder is deleted, whichever delete method follows `-D`. Without it, the method decides which copy survives in each group: `AEO` keeps the oldest, `AEN` the newest, `AEB` the biggest, `AES` the smallest. `ON`, `OO`, `OB`, and `OS` delete one file per group.

Do not use `-D HARD`. It replaces copies with hard links, so an edit to one changes all, and nothing goes to the Trash.

Keep `-s HASH`, the default. `-s NAME` and `-s SIZE` match files with different content.

## Read the results

- `dup` JSON is an object keyed by file size. Each value is a list of groups of `{path, size, modified_date, hash}`. `{}` means none.
- With `-r`, each group is `[reference, [copies]]` instead of a flat list. A flat list means the reference folder was not used.
- Reclaimable space is the size times the copies you would remove, not the size of the group. Files in the Trash still use space.
- After a real run the JSON shows what the scan found, not what was removed. Keep the approved preview as the record.

## Similar media

`image -s` sets the largest difference, 0 to 40, default 5. Similar pictures are not copies: bursts, edits, and crops match too. Always show the groups and let the user pick. Never apply a delete method to a whole similar-media scan.
