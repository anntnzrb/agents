# Browser blocks

Read this before driving a web page through Tern with `tern browser`: opening a page beside or hidden from the user, reading its DOM, clicking or typing, evaluating JavaScript, or taking a screenshot.

## Contents

- [Call shape](#call-shape)
- [Open a page](#open-a-page)
- [Read and act](#read-and-act)
- [Other operations](#other-operations)
- [Extensions](#extensions)
- [Limits](#limits)

## Call shape

```text
tern browser JSON [--timeout SECONDS]
```

Each call sends one operation as a JSON object and prints one answer:

- Success: `{"ok": ...}`, exit 0.
- Failure: `{"error": {"kind": ..., "message": ...}}`, exit 1. An unknown op answers kind `invalid` (observed).
- Exit 124 when `--timeout` runs out.

Build the JSON with a tool such as `jq -n` when values come from variables, so quotes in a URL or text cannot break it.

## Open a page

```json
{"op": "open", "owner": 123, "profile": "agent", "url": "https://example.com", "show": false}
```

- `owner` is the numeric id of the block the browser belongs to. A `SESSION/BLOCK` string fails with kind `invalid` (observed). Use your own block's id, for example the block `new session --json` returned.
- `"show": false` parks the page. It never shows on screen and stays live at its page size (1280x800 observed). Use it for work the user did not ask to watch.
- Without `show: false`, the page floats as a picture in picture over the owner. `"how": "beside"` or `"below"` docks it in a split by the owner. `"over"` puts it in the owner's place until it closes, focused. These appear in front of the user.
- Set `"profile": "agent"` to use the agents' store. It can retain logins. If you omit `profile`, Settings › General › Browser › Website data for agents' pages can select another store, including the shared one. Use `"profile": null` (shared) or a user profile only when the user requests that session.
- `width` and `height` set the page size in CSS px. Floating pages accept `corner` (`tl`, `tr`, `bl`, or `br`, the default). `how` with `corner` or `show: false` answers `invalid`.
- The answer is `{"ok": {"block": ID, "url": ...}}`. Pass that `block` to every later op.
- `{"op": "blocks"}` lists every browser block of the window, the user's too, as `{block, url, title, owner, shown, driven}`. `owner` is null for a parked or docked page, so track the ids you opened yourself.

## Read and act

```json
{"op": "state", "block": 456}
{"op": "snapshot", "block": 456, "format": "text"}
{"op": "act", "block": 456, "action": "click", "ref": "e1"}
{"op": "eval", "block": 456, "function": "() => [location.href, document.title]"}
{"op": "goto", "block": 456, "url": "https://example.org"}
{"op": "capture", "block": 456}
```

- `state` answers `url`, `title`, `loading`, `progress`, `back`, `forward`, `width`, `height`, `shown`, `focused`, and `error`.
- `snapshot` reads the DOM without enabling Tern's dialog policy. Options: `root` (a ref or CSS selector), `depth`, `nodes` (default 400), `mode` (`outline` or `text`), `format` (`tree` or `text`). The answer has `url`, `title`, the tree or text, `more` (omitted node count), and `frames` (iframe addresses). Interactive elements carry refs such as `[e1]`; password values are masked.
- Refs stay valid until the page navigates. A stale ref answers `not_found`. Take a new snapshot.
- `act` takes `action` and a snapshot `ref`. Actions: `click`, `fill` (with `text`), `press` (with `keys`: a chord such as `"Meta+a"` or an array), `select` (with `text`: the option value), `check`, `uncheck`, `hover`, `scroll` (`dy`, which defaults to 600, and `dx`). It answers `{done, url, title}`; a click that navigates may answer before the new page loads, so read `state` or `eval` afterwards (observed).
- `eval` takes the JavaScript as `function`, a function expression whose return value comes back as `{"ok": {"value": ...}}`. A `js` key fails with "`function` must be a string" (observed).
- `capture` answers `{"ok": {"data": BASE64_PNG}}`. Decode `data` to write a PNG.
- `pick` waits for the user to click an element and answers `{picked: {ref, selector, tag, role, name, text, value, box}, url, title}`, or `{cancelled: true}` when they press Escape. Use it only when the user is at the screen and asked to point at something.

## Other operations

```json
{"op": "nav", "block": 456, "go": "reload"}
{"op": "events", "block": 456, "after": 2}
{"op": "viewport", "block": 456, "width": 800, "height": 600}
{"op": "release", "block": 456}
{"op": "close", "block": 456}
```

- `nav` takes `go`: `back`, `forward`, `reload`, or `stop`.
- `events` answers `{events, next, dropped}`. Each event has `type` (such as `progress`, `url`, `response` with `status`, `mime`, and `headers`) and `seq`. Pass the last `seq` you read as `after` to get only newer events. Tern ignores `since` (observed).
- `viewport` resizes the page.
- `input` takes a low-level `events` array. Prefer `act`, which targets snapshot refs.
- `dialogs` sets the policy for dialogs as they open; `dialog` answers a held dialog, and `files` answers or presets a file chooser.
- Any other op with a `block` is a page call from the `webcall` table in `tern docs scripts/control`, such as `find` (`text`, optional `backwards`; answers `{count, current}`), `pdf`, `cookies`, `downloads`, `allow`, `credentials`, and `insecure`.
- `release` hands a driven page back to the user and resets the settings your calls gave it. The block stays open.
- `close` ends the page.

Close every page you opened. A parked page stays live, with its network and memory use, until closed.

## Extensions

On macOS 15.4 or later, `tern browser extension list` lists WebExtensions. Ask before `tern browser extension add PATH` (folder or ZIP) or `tern browser extension remove ID`. Tern grants every permission and site the manifest requests. The agents' own profile and ABKit pages run no extensions.

## Limits

- `snapshot` and `act` use native page calls. The first one installs the platform browser driver. A headless Tern answers `failed`, and other unsupported platforms answer `unsupported`.
- In a block on a remote host with no Tern window there, ops run in the window attached from another machine that shows the block's session. The host must allow page forwarding in `access.toml`. Check Settings › Hosts › Remote panes reach localhost on before using `localhost`. Such pages load `http`, `https`, and `about:blank` through the host. Files, downloads, clipboard reads, and edit paste answer `unsupported`.
- `tern browser` drives Tern's own browser blocks. For a standalone browser outside Tern, use another browser automation tool.
