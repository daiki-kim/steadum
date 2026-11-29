import {
  BODY_FAT_DECIMALS,
  BODY_FAT_MAX,
  BODY_FAT_MIN,
  hasAtMostDecimals,
  WEIGHT_DECIMALS,
  WEIGHT_KG_MAX,
  WEIGHT_KG_MIN,
  type BodyRecord,
} from "@/shared/body";

/** What the two inputs hold, as typed. */
export type BodyDraft = { weight: string; bodyFat: string };

export const EMPTY_DRAFT: BodyDraft = { weight: "", bodyFat: "" };

/**
 * A typed decimal: `null` when empty, `"invalid"` when not a plain decimal.
 * Full-width digits (IME) and a decimal comma are accepted.
 */
export function parseDecimal(input: string): number | null | "invalid" {
  const text = input.normalize("NFKC").trim().replace(",", ".");
  if (text === "") return null;
  if (!/^\d+(\.\d+)?$/.test(text)) return "invalid";
  return Number(text);
}

export type DraftProblem = "required" | "number" | "range" | "decimals";
export type DraftProblems = { weight?: DraftProblem; bodyFat?: DraftProblem };

function check(input: string, min: number, max: number, places: number, required: boolean): DraftProblem | undefined {
  const value = parseDecimal(input);
  if (value === null) return required ? "required" : undefined;
  if (value === "invalid") return "number";
  if (value < min || value > max) return "range";
  if (!hasAtMostDecimals(value, places)) return "decimals";
  return undefined;
}

/** The same checks as the API (src/shared/body), per input; `{}` when it can be sent. */
export function checkDraft(draft: BodyDraft): DraftProblems {
  const problems: DraftProblems = {};
  const weight = check(draft.weight, WEIGHT_KG_MIN, WEIGHT_KG_MAX, WEIGHT_DECIMALS, true);
  const bodyFat = check(draft.bodyFat, BODY_FAT_MIN, BODY_FAT_MAX, BODY_FAT_DECIMALS, false);
  if (weight) problems.weight = weight;
  if (bodyFat) problems.bodyFat = bodyFat;
  return problems;
}

/** The `PUT /api/v1/body-records/[date]` body of a checked draft. */
export function toBody(draft: BodyDraft, version: number | null) {
  const bodyFat = parseDecimal(draft.bodyFat);
  return { weightKg: parseDecimal(draft.weight) as number, bodyFatPercent: typeof bodyFat === "number" ? bodyFat : null, version };
}

export function toDraft(record: Pick<BodyRecord, "weightKg" | "bodyFatPercent">): BodyDraft {
  return { weight: String(record.weightKg), bodyFat: record.bodyFatPercent === null ? "" : String(record.bodyFatPercent) };
}
