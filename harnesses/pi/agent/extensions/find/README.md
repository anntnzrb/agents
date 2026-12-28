# Pi semantic find

This extension replaces Pi's built-in glob tool. `coverage.exhaustive` covers eligible passages only. The temporary JSONL artifact contains passage text even for rejected matches. Treat it as sensitive.

The design is a smaller port of [oh-my-pi's `find`](https://github.com/can1357/oh-my-pi/tree/main/packages/coding-agent/src/tools/jfind) (MIT, see [LICENSE](LICENSE)). It drops oh-my-pi's sketch-routing wave and internal URL scopes.

## Classifier

Set `find.classifier` in [Pi settings](../../settings.json) to `<provider>/<model id>`. Model IDs can contain slashes. In codemode, `models.getAvailableOfType("classifier")` lists models with credentials. A failed classifier request fails the search to avoid presenting partial coverage as complete.

## Disable or re-enable

To disable the extension, add `-extensions/find/index.ts` to `extensions` in [`../../settings.json`](../../settings.json) and remove `find` from `defaultTools`. Auto-discovered extensions match by file path, so the entry names `index.ts`, not the directory. `defaultTools` must drop `find` too, because Pi has a built-in tool with the same name. To enable it, reverse both changes. Either way, sync and run `/reload`; `find.classifier` can stay set.

## Live check

From the repository root, set `EXT="$PWD/harnesses/pi/agent/extensions/find/index.ts"`. Switch to a trusted temporary project whose `.pi/settings.json` sets `find.classifier` and `"defaultTools": ["+codemode"]`:

```sh
pi --approve --no-extensions -e builtin:codemode -e "$EXT" --no-session --mode json -p \
	"Use codemode to run: return await tools.find({ query: 'where stale files are pruned' })"
```

In the JSONL output, check three things:

- The first system message's `toolsAdded` lists both `codemode` and `find`.
- A `tool_execution_start` event for `find` follows the `codemode` call.
- In the `find` `tool_execution_end` event, `result.details.model` names the classifier that answered.
