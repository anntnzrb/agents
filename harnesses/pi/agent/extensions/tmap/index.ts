import type { BeforeAgentStartCustomEvent, BeforeAgentStartUserEvent, ExtensionAPI } from "@earendil-works/pi-coding-agent";

const CONTINUATION = `<system-notice>
MUST resume the most recent intent and complete unfinished work.
If interrupted mid-step, resume where stopped.
NEVER pause to summarize progress, re-confirm the plan, or ask whether to proceed.
</system-notice>`;

type Trigger = Pick<BeforeAgentStartUserEvent, "messageType" | "prompt" | "images" | "systemPrompt">
  | Pick<BeforeAgentStartCustomEvent, "messageType" | "systemPrompt">;

export function applyTransform(event: Trigger) {
  if (event.messageType !== "user" || event.images?.length || event.prompt.trim() !== ".") return;
  return { systemPrompt: event.systemPrompt + "\n\n" + CONTINUATION };
}

export default function tmap(pi: ExtensionAPI) {
  pi.on("before_agent_start", applyTransform);
}
