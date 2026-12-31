# Maintain the prompt library

Run this when the user asks to add a prompt, refresh the library, or record how a prompt performed. The user copies these prompts by hand. Sync does not publish this directory.

Third-party prompts belong to their authors and are not covered by this repository's license. Keep the author and source on each one.

## File format

Store one prompt per file at `prompts/<job>/<name>.md`. The folder says what the prompt is for. The author goes in the frontmatter, and in the file name only when two versions share a name. Do not nest folders deeper or add an index.

Everything below the frontmatter is the prompt and nothing else, so this copies it on macOS:

```bash
sed '1,/^---$/d' prompts/<job>/<name>.md | pbcopy
```

| Field | Content |
| --- | --- |
| `title`, `author`, `source`, `date` | Required. `source` is the original URL, or `none` for a prompt written here. `date` is the publication date |
| `copied` | Required. How the text was obtained; see the next table |
| `warning` | Required when the prompt lets an agent merge, close, delete, or open pull requests |
| `notes` | What to replace before pasting, what it depends on, or the author's reported result |
| `hook` | The exact phrase that seems to make the prompt work. Never reword it |
| `differs` | How it differs from a close version, which it names |
| `tried` | The user's own result, with the date and model. Without this field, the user has not reported trying it |

| `copied` | Meaning |
| --- | --- |
| `exact` | Copied from the original text |
| `mirror` | Copied from an unofficial mirror of the original |
| `screenshot` | Read from an image the author posted |
| `screen` | Copied by a third party from a video frame |
| `captions` | Taken from automatic captions, with punctuation and misheard words fixed |
| `quoted` | Quoted by someone else |
| `written` | Written for this library |

## Add a prompt

1. Open the original source. Use a summary or repost only to find it.
2. Copy the wording exactly, including typos and swearing. Save an adaptation as a separate file.
3. Search the library for the same job with `rg -i '<words>' prompts/`, then apply [Close versions](#close-versions).
4. For a prompt the user picked, add it. For a collection, first list what is new and what overlaps, and let the user choose.
5. When searching without a link from the user, propose only prompts whose author shows they used them.

## Close versions

- Keep both when the trick, trigger phrase, or tone differs. Fill in `hook` and `differs`.
- Keep the stronger one when only the wording changes, and mention the other source in `notes`.
- Keep both when unsure, until the user has tried them.

## Refresh followed sources

Follow a source only when the user asks. A single link needs no row here.

| Source | Checked through | Route |
| --- | --- | --- |
| [Theo on X](https://x.com/theo) | 2026-12-30, from 2026-06-30 | The `x-research` skill reads single posts and conversations. Its timeline and search failed on 2026-12-30, so the posts came from the Bluesky mirrors `theo.xmirror.bot` and `theo-mirr.selfhosted.social`, which split long posts and can miss some |
| [Theo on YouTube](https://www.youtube.com/@t3dotgg) | Videos `vndWIXZtD1A`, `DkNUoPbqdQ4`, `oOSVfJ3PUIs`, `D8PikZ1KhUo`, and `e1snsuY4lTI` only | Captions through the `monid` skill |
| [tstack](https://github.com/t3dotgg/tstack) | `b4260d8` | Git diff from that commit. These are skills, so link to them instead of copying them here |

1. Check each source from its last date, video, or commit.
2. Show the user what to add, replace, or remove, and wait for approval.
3. Apply the approved changes. Update a row only when its source was read successfully.
4. List prompts older than six months for review. Never delete one because of its age alone.
