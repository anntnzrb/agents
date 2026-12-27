import { Plugin } from "@opencode/plugin";

// T3 Code attaches this instruction entry to every session it runs. `T3CODE_HOME` would only
// say that T3 Code started the server, not that it runs this session.
const T3_MARKER = '<context key="t3-code">';

// T3 delegates are top-level sessions with the same marker, so only their brief sets them apart.
const LOAD_T3C = `This session runs inside T3 Code. Use the skill tool to load t3c now, before any other action, and follow it for the rest of the session. After a compaction, load it again before continuing.
Exception: if an orchestrator dispatched you or you act as a sub-agent, do not load t3c. Do the task yourself.`;

export default Plugin.define({
  id: "t3c",
  async setup(ctx) {
    // Every request that replays the session needs the same system prompt, or the prompt cache misses.
    for (const name of ["context", "compaction", "generate"] as const) {
      await ctx.session.hook(name, (event) => {
        if (event.system.some((part) => part.text.includes(T3_MARKER))) {
          event.system.push({ type: "text", text: LOAD_T3C });
        }
      });
    }
  },
});
