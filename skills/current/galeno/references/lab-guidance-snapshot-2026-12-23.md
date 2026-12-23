# Lab guidance snapshot, 2026-12-23

Evidence behind [rules.md](rules.md), organized by rule. Read it to check a source, settle a disagreement between labs, or refresh the rules. It is not needed for ordinary writing.

Every page below was fetched on 2026-12-23. Lab benchmarks are the lab's own results on its own models. The shared wording in `rules.md` is this skill's, not a quotation.

## Contents

- [Where the labs disagree](#where-the-labs-disagree)
- [Evidence by rule](#evidence-by-rule)
- [Sources](#sources)
- [Gaps](#gaps)

## Where the labs disagree

| Topic | Guidance | Shared rule | Tradeoff |
| --- | --- | --- | --- |
| Asking for checks | OpenAI says its flagship already tests its work and that the instruction can cause extra testing [O1]. Anthropic publishes text that makes Haiku 5.5 run a real check at `low` and `medium` effort [A5]. | Ask once for the narrowest real check. | Models that already check spend a few tokens on the line. |
| Finishing or holding back | OpenAI describes a flagship that can stop early [O1]. Anthropic describes Sonnet 5.6 making changes nobody asked for [A4]. | Finish the whole request, make the smallest change that does it, and list other ideas. | A small useful fix may be reported instead of made. |
| Examples | Google recommends always including examples [G1]. Anthropic's general guide recommends them for format, tone, and structure [A6], and its context guide says examples of tool use constrain newer models [A2]. | Use examples for exact format or syntax only. | Gemini may lose some help on open-ended tasks. |
| Detail for smaller models | Anthropic says text that suits Opus may need more detail for Haiku [A7]. OpenAI says guidance for smaller models can overconstrain its flagship [O1]. | Keep one text. Reword it for everyone, enforce it in code, or move the job to a stronger model. | A smaller model may take a clumsier route. |

## Evidence by rule

- **Keep only text that changes behavior.** Anthropic removed over 80% of the Claude Code system prompt for its newer models with no measurable loss on its coding evaluations [A2, A3]. OpenAI advises removing broad instructions one at a time and comparing on the same tasks [O2].
- **State the goal, limits, and finish line.** OpenAI lists goal, context, constraints, and "done when" as a good default prompt [O4]. Anthropic says a vague prompt is fine for exploring [A8]. The rule that the agent derives a missing finish line reconciles the two.
- **Avoid verification rituals.** On Anthropic's toy support-desk benchmark, a recheck ritual raised cost about 23% and a reviewer on every tool call about 89%, neither with better results [A3].
- **Offer delegation instead of mandating it.** On the same benchmark, mandatory delegation raised cost about 55% [A3].
- **Drop effort boosters.** "Be extra careful on every ticket" raised cost about 11% on that benchmark [A3]. Effort settings are the main control for reasoning [A1, A5].
- **Use normal case.** Anthropic recommends "Use this tool when..." over "CRITICAL: You MUST use this tool when...", because newer models can overtrigger. The passage names Opus 4.5 and 4.6 [A6]. No source tested whether smaller models follow plain wording equally well.
- **Do not request internal reasoning.** Some Claude models can decline a prompt that asks them to write out their reasoning [A6].
- **Name what needs approval.** OpenAI recommends clear boundaries over blanket "always ask" rules [O3].
- **Load text only when relevant.** Both labs recommend short always-loaded files and progressive disclosure [A2, A9, O1, O4]. Anthropic targets under 200 lines per instruction file and warns that an agent may pick either side of a contradiction [A9].
- **Name skills after the task.** Codex CLI 0.176.0 and later list skill names without descriptions by default [O5].
- **Remove compressed style.** Anthropic found that Opus 5.6 writes more naturally without rules that drop grammar for brevity [A1].

## Sources

| ID | Page |
| --- | --- |
| A1 | https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6 |
| A2 | https://claude.com/blog/the-new-rules-of-context-engineering-for-claude-5-generation-models (2026-07-24) |
| A3 | https://claude.dev/blog/unhobbling-agent-harnesses/ (2026-12-08) |
| A4 | https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-6 |
| A5 | https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-haiku-5-5 |
| A6 | https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices |
| A7 | https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices |
| A8 | https://code.claude.com/docs/en/best-practices |
| A9 | https://code.claude.com/docs/en/memory |
| O1 | https://developers.openai.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra (2026-09-11) |
| O2 | https://developers.openai.com/api/docs/guides/latest-model |
| O3 | https://openai.com/index/practical-guide-building-gpt-6 (2026-10-02) |
| O4 | https://developers.openai.com/codex/learn/best-practices |
| O5 | https://developers.openai.com/codex/skills |
| G1 | https://ai.google.dev/gemini-api/docs/prompting-strategies |

## Gaps

- No prompting guide was found for DeepSeek or Cognition SWE models. DeepSeek publishes API behavior and effort settings, not prompting advice.
- Google's page describes Gemini 3 practices. No Gemini 4 prompting guide was found.
- The labs do not test one shared text across vendors. That claim needs local runs.
