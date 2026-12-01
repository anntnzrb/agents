import { Schema } from "effect";
import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { registerFooterContribution } from "../_shared/footer-contributions.js";
import { formatElapsed, GoalStatusSchema } from "./format.js";
import { CUSTOM_TYPE } from "./state.js";

const GoalLikeSchema = Schema.Struct({
  status: GoalStatusSchema,
  timeUsedSeconds: Schema.Finite,
});
type GoalLike = typeof GoalLikeSchema.Type;
const isGoalLike = Schema.is(GoalLikeSchema);

const GoalEntryEnvelopeSchema = Schema.Struct({
  type: Schema.Literal("custom"),
  customType: Schema.Literal(CUSTOM_TYPE),
  data: Schema.optional(Schema.Unknown),
});
const isGoalEntryEnvelope = Schema.is(GoalEntryEnvelopeSchema);

const GoalEntryDataSchema = Schema.Struct({
  goal: Schema.optional(Schema.Unknown),
});
const isGoalEntryData = Schema.is(GoalEntryDataSchema);

const getGoalFromEntry = (entry: unknown): GoalLike | null | undefined => {
  if (!isGoalEntryEnvelope(entry)) return undefined;
  if (!isGoalEntryData(entry.data)) return null;
  const goal = entry.data.goal;
  return isGoalLike(goal)
    ? { status: goal.status, timeUsedSeconds: goal.timeUsedSeconds }
    : null;
};

const getLatestGoal = (entries: readonly unknown[]): GoalLike | null => {
  for (let index = entries.length - 1; index >= 0; index--) {
    const goal = getGoalFromEntry(entries[index]);
    if (goal !== undefined) return goal;
  }
  return null;
};

const getGoalColor = (goal: GoalLike): ThemeColor => {
  if (goal.status === "active") return "success";
  if (goal.status === "paused") return "warning";
  return "dim";
};

const getGoalStatusGlyph = (goal: GoalLike): string => {
  if (goal.status === "active") return "⚑";
  if (goal.status === "paused") return "‖";
  return "✓";
};

const buildGoalBadge = (
  theme: Theme,
  goal: GoalLike | null,
): string | undefined => {
  if (!goal) return undefined;
  return theme.fg(
    getGoalColor(goal),
    `${getGoalStatusGlyph(goal)}${formatElapsed(goal.timeUsedSeconds)}`,
  );
};

export const registerGoalFooterContribution = (): void => {
  registerFooterContribution({
    id: "pi-goal",
    render: ({ entries }, theme) =>
      buildGoalBadge(theme, getLatestGoal(entries)),
  });
};

export const __test = {
  buildGoalBadge,
  getLatestGoal,
};
