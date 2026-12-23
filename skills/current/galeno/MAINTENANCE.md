# Galeno maintenance

Maintainer procedure, not loaded by SKILL.md. Run it when a lab whose models you use releases a new model generation or prompting guide, when a rule causes the same misread twice, or when the upstream workflow reports drift.

## Refresh the lab guidance

1. Fetch every page in the Sources table of the current `references/lab-guidance-snapshot-<YYYY-MM-DD>.md`. Record a page that moved or disappeared.
2. Look for new guides in the lab indexes:

   | Lab | Index |
   | --- | --- |
   | Anthropic | https://claude.dev/blog/, https://code.claude.com/docs/llms.txt, https://platform.claude.com/llms.txt |
   | OpenAI | https://developers.openai.com/blog, https://developers.openai.com/llms.txt |
   | Google | https://ai.google.dev/gemini-api/docs/prompting-strategies |
   | DeepSeek | https://api-docs.deepseek.com/updates |

3. Write a new dated snapshot. Keep evidence organized by rule, never by model. Delete the previous snapshot and update the link in `SKILL.md`.
4. Propose a rule change only when a source contradicts or extends `references/rules.md`. New lab advice does not change a rule by itself.
5. Test a changed rule with `references/ablation.md` on every model family in use before publishing it.

## Keep ownership separate

- `references/rules.md` owns portable writing rules.
- The snapshot owns sources, conflicts, and tradeoffs.
- `docs/skills.md` in the agents repository owns house rules and required checks. It links here; this skill does not depend on it.

## Update the upstream port

`UPSTREAM.json` tracks Anthropic's `skill-creator`, which the skill workflow and scripts derive from. Follow "Track upstream ports" in `docs/skills.md` of the agents repository.
