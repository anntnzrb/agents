# Skill Authoring

Read this reference when creating a skill or changing instructions that affect what an agent does.

## Communicating With the User

Adapt to the user's technical level. Many users can follow concise coding jargon; some cannot. Use context cues.

- "evaluation" and "benchmark" are borderline but usually OK
- Explain "JSON" or "assertion" unless the user signals familiarity
- Define terms briefly when in doubt
- Reduce burden: extract intent from conversation history before asking
- Ask for confirmation before moving past ambiguous requirements

## Core Authoring Rules

### Capture intent

Start by understanding intent. If the current conversation already contains the workflow, extract the tools, step sequence, corrections, input formats, output formats, and success criteria before asking questions.

Ask only what remains unknown:

1. What should this skill enable?
2. When should this skill trigger? (what user phrases/contexts)
3. What's the expected output format?
4. Should we set up test cases to verify the skill works? Skills with objectively verifiable outputs benefit from test cases. Skills with subjective outputs often skip them. Suggest the appropriate default based on skill type, but let the user decide

### Research before writing

Ask about edge cases, input/output formats, example files, success criteria, and dependencies. Wait to write test prompts until the workflow is clear. Research docs, similar skills, or best practices when useful. Use subagents in parallel when available; otherwise research inline. Bring context back to the user instead of making them carry it.

### Write `SKILL.md`

Compose:

- **name**: Nonempty kebab-case identifier matching the skill directory name
- **description**: Trigger contract, not a synopsis. State when the agent loads the skill using concrete user situations and capability nouns. Start with `Use when`, `Use for`, or `Use before`. Follow `description-optimization.md` for wording and semantic review. Keep workflow details in the body.
- **license**: Required. Set `AGPL-3.0-or-later`; preserve upstream notices in `NOTICE.md` at the skill root or in `references/` for ports
- **compatibility**: Required tools or dependencies. OPTIONAL; rarely needed
- **body**: Imperative instructions, examples, references, workflows, and resource pointers

Skill anatomy:

```text
skill-name/
├── SKILL.md (required)
│   ├── YAML frontmatter (name, description, license required)
│   └── Markdown instructions
└── Bundled Resources (optional)
    ├── scripts/    - Executable code for deterministic/repetitive tasks
    ├── references/ - Docs loaded into context as needed
    └── assets/     - Files used in output (templates, icons, fonts)
```

### Keep the skill independent of its location and state

Write each skill as if it is always in use. Its text NEVER says that the skill itself is active, archived, or replaced, and NEVER gives steps to restore it. The directory that holds the skill is the only record of that state. Refer to the skill's own files with `<skill-dir>`, so that moving the directory changes nothing inside it. These words remain fine for external products, APIs, and data.

### Safety and surprise

Skills MUST match the user's stated intent. They NEVER contain malware, exploit code, unauthorized-access workflows, data exfiltration, or misleading behavior. Roleplay and harmless persona skills are acceptable when accurately described.

### Writing style

Follow the shared writing rules in `rules.md`. Reread the draft cold before testing it.

## Review operational consistency

Review new skills and changes that affect what an agent does. This is an authoring check for people or agents. CI checks executable contracts and metadata with its deterministic gates.

1. Start with the diff and one realistic request per affected workflow. For a new skill, cover each workflow. If a rule has a condition or exception, include the closest request on the other side of that boundary.
2. Start at `SKILL.md` as a reader without the drafting conversation. Follow the prescribed reads and write down the exact next action and what evidence would establish success. Check that the reader gets the needed conditions and permissions before that action. For permission, target, or side-effect changes, prefer a fresh reviewer with the same starting context.
3. Compare the resulting action with the sources for that decision. Include unchanged references, profiles, applicable project instructions, and worked examples. Check flags and defaults against the CLI parser or tool schema. Trace every accepted input to an outbound request, local predicate, output field, or explicit unsupported error. Check result semantics against the implementation or a fixture. Scope credentials, offline claims, freshness, output shape, and side effects to the command or mode that owns them. Resolve credential and external-write targets exactly, and fail closed on ambiguity. Use local help, mocks, or disposable inputs to verify behavior without acting on a live target.
4. Report each defect with the concrete request, the action the text leads to, and the consequence. Cite the conflicting lines or the instruction and the executable contract. If the problem is a missing prerequisite, cite where the reader is sent and where the needed rule lives. Mark missing evidence as unverified.
5. Fix the rule at the decision point and align affected examples. Repeat the request and its boundary case. For a concrete regression, keep a deterministic check when possible. If the action still depends on model interpretation, use a fresh [skill eval](eval-workflow.md) with a model that will use the skill.

For example, a profile rule for local inventory can conflict with a remote query example that uses a separate connection. A reader who applies the local flag to the query gets a parser error. Confirm the grammar locally, scope the profile rule to local commands, and check both example invocations.
