---
name: web-ops
description: Unified web router for external reading, deep scraping escalation, and live web search
condition:
  - '\b(?:firecrawl-cli|parallel-cli)\b|(?:^|[;&|"]\s*)(?:curl|wget)\s'
scope:
  - tool:bash
interruptMode: never
---
# Web operations routing

- For a named structured source or platform task, load its owning skill directly (`x-research`, benchmark CLIs). Benchmark CLIs and `x-research` own their source contracts; do not replace them with generic scraping.
- For open-web search and known public pages, load `monid` first. Load `parallel` for cited deep research, FindAll, or fallback search.
- Load `firecrawl` when Monid's fetch is blocked or cannot render the source, or the task explicitly needs mapping, crawling, extraction, browser interaction, document parsing, or developer documentation. Follow the skill's command and storage contract instead of guessing flags.
- A blocked request is evidence about that route and environment, not a permanent platform ban. Use the owning skill's fallback; do not cycle through mirrors or repeatedly retry an unchanged blocked route.
- Preserve source URLs, dates, scope, completeness, and uncertainty. Search-provider summaries are not verbatim source quotations. Corroborate material claims with primary sources where available.
- Routing does not grant permission to install tools, change credentials, spend credits, write files, or submit forms. Respect the task's authorization and read-only constraints. If a route requires forbidden side effects, choose a permitted route or report the prerequisite.
