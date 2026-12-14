---
name: skill-creator
description: "Use when creating, editing, validating, benchmarking, or packaging agent skills, SKILL.md files, or skill triggers."
license: AGPL-3.0-or-later
metadata:
  author: Anthropic

---

# Skill Creator

Create, audit, refactor, validate, benchmark, optimize, and package skills.

<system-conventions>
RFC 2119 applies to MUST, REQUIRED, SHOULD, RECOMMENDED, MAY, OPTIONAL. `NEVER` and `AVOID` mean `MUST NOT` and `SHOULD NOT` respectively.
</system-conventions>

<critical>
- Loop: identify → draft → test → evaluate → iterate → package.
- `SKILL.md` entrypoint; load references only when routed.
- NEVER use `/skill-test` or any other testing skill.
- Preserve exact schemas, field names, paths, and command syntax.
- Optimize description only after core behavior works.
</critical>

## Capability and Trigger

In scope: create, repair, refactor, validate, design evals, benchmark, optimize frontmatter descriptions, and package `.skill` artifacts. Cleanup, iteration, benchmark design, triggering accuracy, and skill polish also qualify.

Start at the user's current stage. Drafts, evals, and vague ideas each enter the appropriate loop stage. An explicitly requested lighter collaborative pass MAY replace full evals; keep the full loop available.

When the repository's `AGENTS.md` names a skill gate, such as `docs/skills.md`, follow it. Its location, licensing, metadata, validation, and review rules override the defaults in this skill.

## Core Loop

1. Identify capability and trigger conditions.
2. Draft or edit `SKILL.md` and bundled resources.
3. Test realistic prompts with the skill enabled.
4. Evaluate with the user, qualitative review, and quantitative checks.
5. Iterate from feedback and benchmark evidence.
6. Package the final skill for installation.

## Public CLI Entrypoint

Cross-platform:

```text
uv run --script <skill-dir>/scripts/cli.py ...
```

`<skill-dir>`: skill directory. NEVER rely on shell sourcing, executable bits, or shebang dispatch.

Useful commands:

```text
uv run --script <skill-dir>/scripts/cli.py aggregate-benchmark <workspace>/iteration-N --skill-name <name>
uv run --script <skill-dir>/scripts/cli.py gates <path-to-skill-folder> [--tests]
uv run --script <skill-dir>/scripts/cli.py generate-review <workspace>/iteration-N --skill-name <name>
uv run --script <skill-dir>/scripts/cli.py lint [<path-to-skill-folder> ...]
uv run --script <skill-dir>/scripts/cli.py package <path-to-skill-folder>
uv run --script <skill-dir>/scripts/cli.py quick-validate <path-to-skill-folder> [<path-to-skill-folder> ...]
uv run --script <skill-dir>/scripts/cli.py trigger-eval --cases <cases.json> --base-url <api-base-url> --model <model-id> --api-key <api-key>
```

Run `lint` after every skill change. It checks the mechanical rules of the repository skill gate: dashes in Markdown prose, whitespace, the license, the follow-up reads table, the line cap, and `NOTICE.md`. Without paths, it checks the skills that differ from `origin/main`.

Read `references/eval-workflow.md` for aggregate/review usage; `references/packaging.md` for package validation and handoff.

## Progressive Disclosure Rules

Three load levels:

1. Metadata (`name` + `description`): always in context (~100 words).
2. `SKILL.md` body: when triggered. Target at most 150 lines; hard cap 250 lines unless the skill has no bundled references.
3. Bundled resources: on demand; scripts can execute without loading.

Patterns:

- `SKILL.md`: focus on trigger, routing, and core workflow.
- Move long procedures, schemas, examples, and domain variants to `references/`.
- Every reference: explicit when-to-read guidance at its top and in the routing table.
- Prefer `scripts/` for deterministic or repetitive work.
- Keep inline snippets tiny.
- Route every reference a task needs from `SKILL.md`. A reference MAY link to another as optional reading, never as a requirement. Models often only preview files reached through another reference.
- Put a table of contents or section index at the top of reference files over 100 lines, so a partial read still shows the file's scope.
- Multiple domains/frameworks: organize by variant so the agent reads only the relevant reference.

## Eval Workflow Summary

After drafting, propose 2-3 realistic test prompts before running. Save prompts to `evals/evals.json`; read `references/schemas.md` for the full schema, including the `expectations` field and per-iteration `eval_metadata.json` assertions.

Detailed workflow: `references/eval-workflow.md`.

1. Results: `<skill-name>-workspace/`, sibling to the skill directory; organize by `iteration-N/`, one directory per test case.
2. Spawn with-skill and baseline in the same turn for comparable timing/conditions. For existing-skill improvement, snapshot the old version before editing and use it as baseline when appropriate.
3. Draft objectively verifiable assertions while runs proceed; do not force fake objectivity onto subjective work.
4. Immediately capture each task notification's `total_tokens` and `duration_ms` in `timing.json`; this data is not persisted elsewhere.
5. Grade runs, aggregate benchmark data, perform an analyst pass, then launch the review viewer with `generate-review`. NEVER write custom HTML.
6. Read `feedback.json`; improve from transcripts, user feedback, and benchmark data; rerun in a new iteration until the user is satisfied or changes stop producing meaningful improvement.

<critical>
- Sequence: spawn with-skill and baseline in the same turn; draft assertions while runs execute; capture timing once from notifications; write per-test-case, per-iteration `eval_metadata.json`; grade; aggregate; analyze; launch viewer.
- `grading.json` expectations MUST contain exactly `text`, `passed`, and `evidence`.
- Viewer ordering: `with_skill` before baseline.
- NEVER use `/skill-test` or custom review HTML.
</critical>

## Required follow-up reads

|Need|Read|When|
|---|---|---|
|Intent capture, authoring, and operational consistency review|`references/authoring.md`|Creating a skill or changing instructions that affect what an agent does|
|Exact eval/benchmark JSON|`references/schemas.md`|Creating or validating artifacts|
|Eval, timing, grading, viewer, iteration|`references/eval-workflow.md`|Running evaluations|
|Trigger writing and eval sets|`references/description-optimization.md`|Optimizing metadata descriptions|
|Package validation and handoff|`references/packaging.md`|Packaging a skill|
|Read-only live data adapter contract|`references/live-adapters.md`|Creating or changing a `*-live` skill|
|Assertion grading|`agents/grader.md`|Grading an eval run|
|Benchmark analysis|`agents/analyzer.md`|Comparing benchmark results|
|Blind A/B comparison|`agents/comparator.md`|Comparing skill versions|

## Description Optimization

Offer description optimization only after core behavior is in good shape. Read `references/description-optimization.md` for trigger writing rules, case JSON, held-out splits, and `trigger-eval` usage. The command is OPTIONAL and manual: it costs inference, so CI MUST NOT run it.

## Packaging

When the user is satisfied, read `references/packaging.md` for exact validation, packaging, and presentation; package the final skill and tell the user the resulting `.skill` file path for installation.

<critical>
- Keep long schemas, eval mechanics, viewer details, description optimization, runtime variants, and package details in references until needed.
- Package the final skill when the user is satisfied.
</critical>
