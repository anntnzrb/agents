---
name: how
description: "Use when explaining how a subsystem works, tracing runtime code flow, or critiquing design, not for git history."
license: AGPL-3.0-or-later
---

# How

Explain how code works at the level of a senior engineer onboarding to a subsystem. Give enough detail to build a working mental model without annotating every line.

Adapted from pstack (Lauren Tan, MIT): model-pinned Cursor subagents replaced with plain read-only subagents.

## Explain

For a narrow question, explore and explain directly. When parallel agents would materially help, use one read-only subagent to explore and explain in one pass. Give it the user's question and this brief:

> Write an architectural explanation for a senior engineer unfamiliar with this subsystem. Trace the code and explain its structure and flow clearly enough for them to start working in it.

Trace the relevant code and cite source paths in the explanation.

## Critique

When the user asks for architectural problems or improvements, explain the system first. Use 2 or 3 independent read-only critics when parallel agents would materially help. Assign one lens to each critic, or review the lenses yourself:

- Coupling and hidden dependencies
- Invariants and illegal states
- Boundary leaks
- Testability and observability
- Ownership and naming

Present the explanation first, then group findings as **Act on**, **Consider**, **Noted**, or **Dismissed**. Give each finding evidence from the code.
