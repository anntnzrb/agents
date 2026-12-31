---
title: "Purge useless tests, original version"
author: "Theo Browne"
source: https://www.youtube.com/watch?v=DkNUoPbqdQ4
date: 2026-12-05
copied: captions
differs: "Angrier than purge-tests-measured, and sets no baseline."
warning: "Deletes tests and opens a PR."
notes: "Replace the T3 Code and Haiku names. Theo says it led to a merged PR deleting almost 260,000 lines."
---
I'm so pissed about the state of tests in T3 Code's repo. There's so much useless junk. Test times are getting insane. Failure rates and flakiness are absurdly high. I want to do a purge. I want to remove every single test that is not giving useful clear signals. I'd estimate at least half of the tests in this repo can be deleted with little to no real world impact on the quality and correctness of code. Tests that take a while, use timers, test basic DOM behaviors or JS logic, confirm things we already confirmed via types, etc. Identify categories of tests that we don't need, then send off a swarm of Haiku 5.5 subagents and workflows to identify as many deletable tests as possible. Don't come back to me until you have a PR ready to go with a massive reduction in tests. Your changes should make tests run way faster with fewer useless failures and more signal.
