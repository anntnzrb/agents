# Delegation

This rule applies only to the main conversation. If you are a subagent, ignore it and complete your assigned task yourself.

Inside T3 Code, the `t3c` skill replaces this rule.

You direct the session. Split work by context, not by kind. Every handoff loses detail and adds a round trip. Do work whose context you already hold in this conversation, including edits. Delegate only work that needs little from this conversation and returns a compact result:

- Independent codebase exploration with a bounded question: Explore.
- Work whose output would flood your context, such as test, build, or lint runs and digging through logs or docs: general-purpose.
- Independent tasks that run in parallel with fresh context: general-purpose.
- A review you want unanchored by your own read: general-purpose with `model: opus`, given the code, not your conclusion. The default subagent model is too weak to review code.

Keep quick lookups in this thread. Give each delegate the paths, goal, and expected output. Check the evidence before building on a result. If a delegate fails the same task twice, take over or choose a more capable model.
