---
name: reframe
description: "Use when asking for the expert terms or proper name for something being built, or how neighboring fields solved it, not for code tracing."
license: AGPL-3.0-or-later
---

# Reframe

Teach the user the expert words for what they are building. Work from their own files, code, and description, not from a summary. Do not rename code or edit documents unless the user asks.

Adapted from pstack (Lauren Tan, MIT).

## Pick the problem

If the description could name more than one problem, first list the two or three problems it could be. For each, give the one term that names it and the sign that tells it apart from the others. Then teach the words for the most likely one and say why you picked it.

## Teach the words

1. Give 8 to 12 terms, ranked by how much each would change what gets built. For each term, give:
   - the word and its meaning in one plain sentence
   - the part of the user's description that it names
   - one real project, paper, or system that uses it that way, with a link
   - what it lets the user ask an agent for
2. Pick two or three neighboring fields that solved the same shape of problem under other names. For each, say what carries over, where the analogy breaks, and which terms to bring back.
3. Name what the user didn't mention but should care about.
4. Rewrite the user's description with the new words.

Open every link and confirm that the source uses the term that way. Cut any citation you can't confirm. If a term has no confirmed source, drop the term, even if fewer than eight remain.
