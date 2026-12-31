---
title: "Make an app smaller, faster and leaner"
author: "Claude Opus 5.6"
source: none
date: 2026-12-30
copied: written
warning: "Opens PRs and can run for hours."
differs: "Covers CPU instructions, allocations and size, which hunt-10x-win-theo does not name."
notes: "Untested when added."
---
My friend profiled this app and says it could do the same work with a fraction of the resources: 10x faster on at least one hot path, and half the size overall. Find out how.

Goal: make the app smaller, faster and leaner without removing features or changing behavior.

1. Measure first. Find the workloads that matter most to real users and build a repeatable benchmark for each, with realistic and worst-case data. Record a baseline for:
   - wall time (p50 and p95) and startup time
   - CPU time and instructions retired
   - allocation count, bytes allocated and peak memory
   - binary, bundle and dependency size
   - disk, database and network round trips, and bytes moved
   If this platform can't measure one of these, say so and use the closest proxy. No number, no theory.

2. Profile, then hunt. Use subagents to cover different areas: algorithms and data structures, repeated or unnecessary work, allocations and copies, serialization, I/O, concurrency and locking, rendering, idle and background work, startup, dead code and heavy dependencies. Prefer deleting work over speeding it up. Be bold: question the design, not just the lines.

3. Give every idea to a separate agent whose job is to prove it wrong. Drop anything outside a hot path, within measurement noise, or that only moves the cost somewhere else.

4. Build each survivor in its own worktree. Run benchmarks one at a time on a quiet machine, with the same workload and enough runs to show the variance. Existing tests must pass unedited. If a hot path lacks coverage, add a test for its current behavior before changing it.

5. Open one small PR per win, labeled "LEAN" at the top of the description. Include before and after numbers, anything that got worse, how to reproduce the result, and the risk (high, medium or low). Don't add caches, unsafe code or complexity unless the numbers clearly justify it.

Don't merge anything. Ask me before changing public APIs, stored data formats, security checks or user-visible behavior.

Keep going after the easy wins. When you run out of ideas, profile again and send in a fresh agent that hasn't seen the earlier ones. Stop when two rounds in a row find nothing worth shipping.

Finish with a table of all PRs ranked by size of win and risk, the total change against the baseline, and the ideas you rejected and why.
