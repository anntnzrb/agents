---
name: parallel
description: "Use for cited deep research, FindAll, data enrichment, topic monitoring, or fallback web search."
license: AGPL-3.0-or-later
compatibility: Requires uv and active Parallel credentials (PARALLEL_API_KEY or stored login).
metadata:
  author: anntnzrb
---

# Parallel

Official Parallel CLI for web search, cited deep research, entity discovery, data enrichment, and topic monitoring.

## Public entrypoint

```bash
uv run --script <skill-dir>/scripts/cli.py <command> [options] [arguments]
```

Requires `uv` and active Parallel credentials: either `PARALLEL_API_KEY` or stored credentials from `parallel-cli login`. Run the CLI auth command to verify active credentials. The wrapper reads the release from `UPSTREAM.json` and passes all arguments to that pinned package.

`parallel-cli login` stores an OAuth credential, not an API key. `enrich deploy` requires a raw API key because the deployed function stores it. Set `PARALLEL_API_KEY` or pass `--api-key`. Treat exit code 3 as reauthentication. Rerun the `login` command before retrying.

## Discovery

Live `--help` is the only authority for available commands, subcommands, and flags.

Always inspect live help before running commands in a session:
1. Run `uv run --script <skill-dir>/scripts/cli.py --help` to list top-level commands.
2. Run `uv run --script <skill-dir>/scripts/cli.py <command> --help` before first use of any command to inspect arguments, options, and defaults.
3. For multi-tier commands such as research, inspect available processor tiers via the research CLI help before launching runs.

Do not guess flag names or rely on memorized schemas. Live help reflects current runtime behavior.

## Core capabilities

Route tasks to the appropriate command based on objective:

- **Web search**: Find public web pages, articles, and documentation with keyword or natural language queries, domain filters, date cutoffs, or fast/deep retrieval modes.
- **Grounded decisions (`decide`)**: Answer yes/no, choice, or score questions with probabilities and citations from current web evidence. Use it when you need a verdict, not a report.
- **Deep research**: Synthesize comprehensive, cited reports from multiple sources for open-ended or complex technical questions.
- **Entity discovery (FindAll)**: Discover ranked lists of entities matching natural language criteria (such as companies, tools, or people).
- **Data enrichment**: Augment existing datasets, schemas, or entity lists with fresh attributes looked up from the web.
- **Semantic topic monitoring**: Track topics, events, or target domains over time with automated change alerts.
- **Content extraction**: Extract clean markdown or structured excerpts from known URLs.
- **Saved research recall**: Query past research tasks, monitors, or discoveries saved in Parallel memory.
- **Billed usage (`usage get`)**: Show the organization's billed usage and costs by period. Requires organization administrator access through a stored login.

## Durable rules

- **Leave agent configuration alone**: `configure-mcp` and `skills install` write to the user's coding agent configuration. Run them only when the user asks for that change.
- **Keep the pinned release**: The CLI may print `UPDATE REQUIRED` with an upgrade command after it calls a deprecated API. Do not run that command, because the wrapper always runs the pinned release. Report the notice to the user.
- **Keep context compact**: CLI output can be extensive. For large queries, deep research reports, or entity lists, use output flags to save results directly to a file on disk (or redirect stdout), then inspect excerpts or target fields with jq. Never dump full JSON blobs into conversation context.
- **Query strategy**: Several short, focused queries covering distinct angles beat one long, overloaded query. Start with a few results, review excerpts, and extract full content only from the top one or two authoritative URLs.
- **Rendering fallback**: When extracting content from a page that requires client-side JavaScript execution, if the returned content is empty or incomplete, use a rendering scraper.
- **Use built-in polling**: Long-running jobs (deep research, findall runs, batch enrichments) offer built-in polling commands. Let the CLI wait and poll rather than constructing manual sleep loops.
- **Check processor costs before deep research**: Available research processors range from fast, economical tiers to intensive multi-hour tiers. Always inspect the processor list and characteristics via the research CLI help first. Select the lowest tier that adequately covers the query depth.

## Required follow-up reads

| Need | Read | When |
| --- | --- | --- |
| Workflow recipes | `references/recipes.md` | Running multi-step search, deep research, entity extraction, or monitoring workflows |
