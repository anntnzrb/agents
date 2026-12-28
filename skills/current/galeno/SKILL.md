---
name: galeno
description: "Use when writing, testing, or trimming agent prompts, AGENTS.md, CLAUDE.md, or SKILL.md, or auditing files, docs, and source comments for duplication or noise."
license: AGPL-3.0-or-later
metadata:
  author: Anthropic
---

# Galeno

For an audit, report findings without editing unless the user also asks for fixes. Cite the file or line, explain the consequence, and propose the smallest change.

When the repository's `AGENTS.md` names a skill gate, such as `docs/skills.md`, follow it. Its location, licensing, metadata, validation, and review rules override the defaults here.

## Files, documentation, and source comments

[Check what earns a place](references/rules.md#decide-what-earns-a-place) before creating any file and when reviewing existing files and passages. When editing, trim adjacent noise within the requested scope. Report unrelated findings separately.

## Agent instructions

1. Read `references/rules.md`.
2. Read the text as the agent receives it, together with the other instructions loaded for the same decision. Find contradictions, duplicates, stale facts, and lines that change nothing.
3. Verify names, commands, paths, and versions against the code, `--help`, or a current source.
4. Make the smallest edit that fixes the finding. Delete before adding.
5. Test a change that alters behavior. Use `references/ablation.md` when you cannot predict the effect of a cut.

To tune existing instructions, follow `references/tune-existing.md`. The file path is enough to start.

## Skills

Start at the user's current stage: idea, draft, evaluation, or packaging.

1. Identify the capability and the requests that should trigger it. Extend an existing skill when one fits.
2. Write `SKILL.md` as a router with the trigger, the workflow, and pointers. Aim for 150 lines or fewer, with a hard cap of 250 when the skill has bundled references.
3. Move long procedures, schemas, and variants to `references/`, and deterministic work to `scripts/`. Route every file a task needs from `SKILL.md`, because agents often only preview files reached through another reference.
4. Open a reference file over 100 lines with a table of contents.
5. Try realistic requests, then revise from what the agent did. Agree on a lighter pass with the user when full evaluation is not worth its cost.
6. Tune the `description` after the behavior works.
7. Package the skill only when the user wants an installable file.

## Public entrypoint

```text
uv run --script <skill-dir>/scripts/cli.py <command> [args]
```

`<skill-dir>` is this skill's directory. Run a command with `--help` for its flags.

| Command | Use |
| --- | --- |
| `lint [<skill> ...]` | Check mechanical rules. Without paths, check skills that differ from `origin/main` |
| `quick-validate <skill> ...` | Check frontmatter and package structure |
| `gates <skill> [--tests]` | Run the pinned code checks and, with `--tests`, the test suite |
| `trigger-eval --cases <cases.json> --model <model-id>` | Measure which skill a model picks. It costs inference, so keep it out of CI |
| `aggregate-benchmark <workspace>/iteration-N --skill-name <name>` | Combine graded runs |
| `generate-review <workspace>/iteration-N --skill-name <name>` | Open the review page. Use it instead of writing custom HTML |
| `package <skill>` | Build a `.skill` archive |

Run `lint` and `quick-validate` after every skill change.

## Required follow-up reads

| Need | Read | When |
| --- | --- | --- |
| File purpose and writing rules | `references/rules.md` | Creating files, auditing docs or comments, or writing agent instructions |
| Tuning existing instructions | `references/tune-existing.md` | Trimming instructions or investigating why agents ignore them |
| Lab sources, conflicts, and tradeoffs | `references/lab-guidance-snapshot-2026-12-23.md` | Checking why a rule exists or settling conflicting advice |
| Control and ablation runs | `references/ablation.md` | Testing a cut or rewrite with an uncertain effect |
| Intent, skill anatomy, and operational consistency | `references/authoring.md` | Creating a skill or changing what a skill makes an agent do |
| Trigger wording and trigger tests | `references/description-optimization.md` | Writing or tuning a `description` |
| Skill evaluation, timing, grading, and review page | `references/eval-workflow.md` | Running a full skill evaluation |
| Evaluation and benchmark JSON | `references/schemas.md` | Creating or validating evaluation files |
| Archive validation and handoff | `references/packaging.md` | Packaging a skill |
| Read-only live data adapter contract | `references/live-adapters.md` | Creating or changing a `*-live` skill |
| Assertion grading | `agents/grader.md` | Grading an evaluation run |
| Benchmark analysis | `agents/analyzer.md` | Explaining benchmark results |
| Blind comparison | `agents/comparator.md` | Comparing two versions |
