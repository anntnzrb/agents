// SWE-2.1 model ids per effort. Every other Devin model consumes plan quota, so launches stay pinned here.
import type { Effort } from "../../domain/constants.ts"

export const EFFORT_MODELS: Readonly<Record<Effort, string>> = {
  low: "swe-2-1-low",
  medium: "swe-2-1-medium",
  high: "swe-2-1-high",
  xhigh: "swe-2-1-xhigh",
  max: "swe-2-1-max",
}
export const SWE_MODELS: ReadonlyArray<string> = Object.values(EFFORT_MODELS)
