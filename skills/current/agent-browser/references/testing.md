# Test a web app like a user

Use this when you build, change, or verify a web app. It covers the loop from planning a flow to fixing the app and running the flow again. For an open-ended bug hunt that ends in a report, load `agent-browser skills get dogfood` instead.

Examples omit `--session <name>`, as in `SKILL.md`. The rules there still apply.

## Plan the flows

Write a short list before you open the browser. For each flow, state:

- **Start:** the page, the user role, and the data that must exist.
- **Steps:** what the user does, in the words on the screen.
- **Expected result:** what the user must see, and what must still be true after a reload.

Take expected results from the request, the specification, or the project's tests. Do not derive them from what the app currently does, because a bug would then become the expectation. If the sources do not settle a result, report the question instead of guessing.

Cover the main path first. Then add the failures that matter for the change: a required field left empty, an invalid value, a double submit, a canceled action, or a role without permission.

Test against a local or disposable environment with data you created. Submitting forms in a shared or production environment is an external side effect and needs the user's approval.

## Act as the user

- Reach each page as a user would, through links, menus, and buttons. Open a URL directly only for the flow's starting page.
- Use `click`, `fill`, `type`, `select`, `check`, `press`, and `upload`. Use `type` instead of `fill` when the page reacts to each keystroke, such as an autocomplete field.
- NEVER use `eval`, a direct API call, or a database write to perform a step under test. They skip the validation, disabled states, and event handlers that the flow exists to check. They are fine for creating test data beforehand and for diagnosis.
- If a control is hidden, covered, or disabled, a user cannot use it either. Find out why before you try another way in.

## Check the result

Clear old messages before the action that matters, then check every layer:

```text
agent-browser console --clear
agent-browser errors --clear
agent-browser network requests --clear
agent-browser click @e3
agent-browser wait --text "<expected text>"
agent-browser reload
agent-browser snapshot
agent-browser errors
agent-browser console
agent-browser network requests
```

1. **Screen:** the expected text, state, or URL appears.
2. **Persistence:** the result is still there after `reload`. A success message alone does not prove that anything was saved.
3. **Hidden failures:** there are no new uncaught errors and no failed requests. Report an unrelated one separately.

Use `snapshot` without `-i` to read text. `snapshot -i` and `--observe` can leave out static text such as a success message. Take a screenshot when layout or appearance is part of the expected result, and look at the image.

## Heal the steps, not the expectations

When a step fails, take a fresh snapshot and decide which case applies:

| What you see | What it means | What to do |
| --- | --- | --- |
| The control has a new position, ref, or label that the specification does not fix, and does the same job | The step is stale | Update the step and continue. Mention the change in the report |
| The page is still loading | The step ran too early | Wait for specific text or an element, then retry once |
| The control is missing or disabled, the result is wrong, or an error appears | The app may be broken | Reproduce it once from the start of the flow, then fix the app or report the bug |
| The data, server, or login is not ready | The environment is broken | Repair the setup and restart the flow |

NEVER change an expected result, skip a check, or lengthen a wait to make a flow pass. If the new behavior looks intentional but contradicts the expected result, report the conflict and let the user decide.

Stop healing a step after three attempts. Report what you tried and what the page showed.

## Fix and rerun

Fix the app only when the task includes changing it. Otherwise report the bug with its steps.

1. Find the cause from the console, the failed request, or the server log.
2. Make the smallest fix that meets the expected result. List other improvements in the report instead of making them. Add a test at the lowest level that reproduces the bug when the project has a test suite.
3. Rerun the whole failed flow from its start in a new page load, then any flow that shares the changed code.

Stop after three failed fixes for one bug and report the evidence.

## Keep the flow

When a flow should run again, save it in the project's own end-to-end framework and conventions. Locate elements by role, label, or visible text, because these survive layout changes. If the project has no such framework, propose one instead of adding it unasked.

Report each flow as passed, failed, or not run, with the evidence for it. A flow you did not run is not a pass. Save screenshots and videos in `<temp-dir>` unless the project has a place for them. To record a flow, run `agent-browser record start <file>.webm` before it and `agent-browser record stop` after it. Recording needs `ffmpeg`.
