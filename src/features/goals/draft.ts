import { parseDecimal } from "@/features/body/draft";
import { BODY_FAT_DECIMALS, BODY_FAT_MAX, BODY_FAT_MIN, hasAtMostDecimals, WEIGHT_DECIMALS, WEIGHT_KG_MAX, WEIGHT_KG_MIN } from "@/shared/body";
import { compareDate, isValidLocalDate } from "@/shared/time";

/** What the new goal form holds, as typed. */
export type GoalDraft = { weight: string; bodyFat: string; deadline: string };

export const EMPTY_GOAL_DRAFT: GoalDraft = { weight: "", bodyFat: "", deadline: "" };

export type GoalProblems = {
  weight?: "required" | "number" | "range" | "decimals";
  bodyFat?: "number" | "range" | "decimals";
  deadline?: "past";
};

function checkNumber(input: string, min: number, max: number, places: number) {
  const value = parseDecimal(input);
  if (value === null) return "required" as const;
  if (value === "invalid") return "number" as const;
  if (value < min || value > max) return "range" as const;
  if (!hasAtMostDecimals(value, places)) return "decimals" as const;
  return undefined;
}

/** The API's checks (src/server/goals/schema.ts) per input; `{}` when it can be sent. */
export function checkGoalDraft(draft: GoalDraft, today: string): GoalProblems {
  const problems: GoalProblems = {};
  const weight = checkNumber(draft.weight, WEIGHT_KG_MIN, WEIGHT_KG_MAX, WEIGHT_DECIMALS);
  if (weight) problems.weight = weight;
  const bodyFat = checkNumber(draft.bodyFat, BODY_FAT_MIN, BODY_FAT_MAX, BODY_FAT_DECIMALS);
  if (bodyFat && bodyFat !== "required") problems.bodyFat = bodyFat;
  // A date input yields "" or a valid date; anything else cannot be typed into it.
  if (draft.deadline !== "" && (!isValidLocalDate(draft.deadline) || compareDate(draft.deadline, today) < 0)) problems.deadline = "past";
  return problems;
}

/** The `POST /api/v1/body-goals` body of a checked draft; empty optional inputs are `null` (not set). */
export function toStartBody(draft: GoalDraft) {
  const bodyFat = parseDecimal(draft.bodyFat);
  return {
    targetWeightKg: parseDecimal(draft.weight) as number,
    targetBodyFatPercent: typeof bodyFat === "number" ? bodyFat : null,
    deadline: draft.deadline === "" ? null : draft.deadline,
  };
}
