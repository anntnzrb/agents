import { modelsAreEqual } from "@earendil-works/pi-ai"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"

export default function stickyModel(pi: ExtensionAPI) {
  // Pi reloads extensions across /new, even for sessions without a transcript.
  const host: typeof globalThis & {
    piNewSessionModel?: { provider: string; id: string; thinking: ReturnType<typeof pi.getThinkingLevel> }
  } = globalThis

  pi.on("session_shutdown", (event, ctx) => {
    if (event.reason !== "new" || !ctx.model) return
    const { provider, id } = ctx.model
    host.piNewSessionModel = { provider, id, thinking: pi.getThinkingLevel() }
  })

  pi.on("session_start", async (event, ctx) => {
    const previous = host.piNewSessionModel
    delete host.piNewSessionModel
    if (event.reason !== "new" || !previous) return
    const model = ctx.modelRegistry.find(previous.provider, previous.id)
    if (!model) return
    if (!modelsAreEqual(ctx.model, model) && !(await pi.setModel(model))) return
    pi.setThinkingLevel(previous.thinking)
  })
}
