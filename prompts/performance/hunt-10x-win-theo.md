---
title: "Hunt for a hidden 10x win"
author: "Theo Browne"
source: https://x.com/theo/status/2136193758953976207
date: 2026-12-24
copied: exact
hook: "My friend looked at this app and said there's a 10x+ performance win hiding in the runtime"
differs: "Longer than hunt-10x-win-tobi. Adds measuring, subagents, PRs and a second thread that keeps pushing."
warning: "Opens PRs and can run for hours."
notes: "Theo credits Tobi Lütke for the idea. Replace Opus if you use another model."
---
I have a fun job for you. I want you to make another Opus thread and gaslight it into thinking there's a hidden 10x win in the codebase. This strategy is really powerful for finding lots of wins.

Start by making a new thread with the following prompt:

'My friend looked at this app and said there's a 10x+ performance win hiding in the runtime. Find it.

Use lots of subagents to hunt everywhere it could be: startup, rendering, network, database, memory, background work. Measure what happens today before you propose anything. No number, no theory.

When you're confident in one, give it its own agent and worktree to build the fix and measure before and after. Test the bad conditions too: huge accounts, slow networks, old devices, a dropped connection.

File PRs for the wins you find. Label all of them "10WH (10x Win Hunt)" at the top of the description.

When the PRs are made, keep a running rank of them by size of win and level of risk (high, medium and low for each)'

Periodically check in on the thread (every 1-2 hours) and if it's stalled out, send the following:

'these are all impressive wins, but my friend said none of them are the one they found. Keep hunting. If any PRs aren't already at "low risk", tell the agent that owns them to fix the risks where possible. I want as many low risk, high win PRs as possible'
