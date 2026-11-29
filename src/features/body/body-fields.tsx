"use client";

import { useTranslations } from "next-intl";

import { NumberField } from "@/ui";

import { checkDraft, type BodyDraft, type DraftProblem } from "./draft";

export type BodyFieldErrors = { weight?: string; bodyFat?: string; date?: string };

const WEIGHT_MESSAGES = {
  required: "weightRequired",
  number: "weightNumber",
  range: "weightRange",
  decimals: "weightDecimals",
} as const satisfies Record<DraftProblem, string>;

const BODY_FAT_MESSAGES = {
  required: "bodyFatNumber", // never produced: body fat is optional
  number: "bodyFatNumber",
  range: "bodyFatRange",
  decimals: "bodyFatDecimals",
} as const satisfies Record<DraftProblem, string>;

/**
 * The messages to show under each input (spec 13: next to the field): the
 * local checks once the user has tried to save (`checked`), then the
 * server's 422 `fields`. The local checks re-run on every keystroke, so a
 * message disappears as soon as the input is fixed.
 */
export function useBodyFieldErrors(draft: BodyDraft, checked: boolean, serverFields: Record<string, string> | undefined): BodyFieldErrors {
  const t = useTranslations("body.errors");
  const errors: BodyFieldErrors = {};
  if (checked) {
    const problems = checkDraft(draft);
    if (problems.weight) errors.weight = t(WEIGHT_MESSAGES[problems.weight]);
    if (problems.bodyFat) errors.bodyFat = t(BODY_FAT_MESSAGES[problems.bodyFat]);
  }
  if (serverFields) {
    errors.weight ??= serverFields.weightKg ? t("server") : undefined;
    errors.bodyFat ??= serverFields.bodyFatPercent ? t("server") : undefined;
    if (serverFields.date) errors.date = t("dateFuture");
  }
  return errors;
}

/** The first local problem as a translated message, for `useSaveField`'s `validate` (which blocks sending). */
export function useBodyDraftValidator() {
  const t = useTranslations("body.errors");
  return (draft: BodyDraft): string | null => {
    const problems = checkDraft(draft);
    if (problems.weight) return t(WEIGHT_MESSAGES[problems.weight]);
    if (problems.bodyFat) return t(BODY_FAT_MESSAGES[problems.bodyFat]);
    return null;
  };
}

export type BodyFieldsProps = {
  draft: BodyDraft;
  onChange: (draft: BodyDraft) => void;
  errors: BodyFieldErrors;
  /** Prefix for the inputs' ids, unique on the page. */
  idPrefix: string;
};

/** Weight (required) and body fat (optional), with visible labels and units. */
export function BodyFields({ draft, onChange, errors, idPrefix }: BodyFieldsProps) {
  const t = useTranslations("body");
  return (
    <div className="body-fields">
      <NumberField
        id={`${idPrefix}-weight`}
        label={t("weight")}
        unit="kg"
        required
        value={draft.weight}
        error={errors.weight}
        onChange={(event) => onChange({ ...draft, weight: event.target.value })}
      />
      <NumberField
        id={`${idPrefix}-body-fat`}
        label={t("bodyFatOptional")}
        unit="%"
        value={draft.bodyFat}
        error={errors.bodyFat}
        onChange={(event) => onChange({ ...draft, bodyFat: event.target.value })}
      />
    </div>
  );
}
