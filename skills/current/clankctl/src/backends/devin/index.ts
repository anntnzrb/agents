// Devin backend: `devin acp` over the Agent Client Protocol, pinned to quota-free SWE-2.1 models.
import type { BackendModule } from "../types.ts"
import { inspectActiveTurn, projection, toolEvents, unfinishedPromptsFromEvents } from "./acp.ts"
import { doctor } from "./doctor.ts"
import { classify, devinCommand } from "./gate.ts"
import { EFFORT_MODELS } from "./models.ts"
import { openDevin } from "./session.ts"

export const devin: BackendModule = {
  name: "devin",
  label: "Devin",
  command: devinCommand,
  resolveModel: (requested, effort) =>
    requested === undefined
      ? EFFORT_MODELS[effort]
      : { error: "devin workers run on SWE-2.1 only; --model applies to other backends" },
  open: openDevin,
  classify,
  doctor,
  projection,
  inspectActiveTurn,
  toolEvents,
  unfinishedPrompts: unfinishedPromptsFromEvents,
}
