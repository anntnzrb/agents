import { Plugin } from "@opencode/plugin";

const MANUAL_CONTINUE_PROMPT = `<system-notice>
Continue.

MUST resume most recent intent; complete unfinished work.
If interrupted mid-step: resume where stopped.
NEVER pause to summarize progress, re-confirm plan, or ask whether to proceed; continue.
</system-notice>`;

export default Plugin.define({
  id: "tmap",
  async setup(ctx) {
    await ctx.session.hook("context", (event) => {
      // Rewrite every dot, not just the latest, and never touch the system prompt:
      // replayed context must stay byte-identical or the provider prompt cache misses.
      event.messages = event.messages.map((message) => {
        if (message.role !== "user" || message.content.length !== 1) return message;
        const part = message.content[0];
        if (part?.type !== "text" || part.text.trim() !== ".") return message;
        return { ...message, content: [{ ...part, text: MANUAL_CONTINUE_PROMPT }] };
      });
    });
  },
});
