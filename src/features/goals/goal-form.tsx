"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useId, useState, type FormEvent } from "react";

import { useOwnerToday } from "@/client/use-owner-today";
import { useSaveField } from "@/client/use-save-field";
import type { BodyGoalsView } from "@/shared/goals";
import { Button, FormSubmitBar, NumberField } from "@/ui";
import { SaveStatus } from "@/ui/save";

import { checkGoalDraft, EMPTY_GOAL_DRAFT, toStartBody, type GoalDraft, type GoalProblems } from "./draft";
import { useGoalFormat } from "./format";
import { GOALS_API, goalsKey } from "./queries";

/** Slot of the start request; `GoalNotices` reports its refusals (409 while another goal is active). */
export const NEW_GOAL_SLOT = "goal-new";

const WEIGHT_MESSAGES = { required: "weightRequired", number: "weightNumber", range: "weightRange", decimals: "weightDecimals" } as const;
const BODY_FAT_MESSAGES = { number: "bodyFatNumber", range: "bodyFatRange", decimals: "bodyFatDecimals" } as const;

type Errors = { weight?: string; bodyFat?: string; deadline?: string };

/**
 * Starts a goal (spec 9.1): target weight required, target body fat and deadline
 * optional. Shows which body composition record becomes the start values. Rendered only while
 * no goal is active; the server refuses a start that races another one.
 */
export function GoalForm({ view }: { view: BodyGoalsView }) {
  const t = useTranslations("goals");
  const fmt = useGoalFormat();
  const formId = useId();
  const [checked, setChecked] = useState(false);
  // The owner's today, following the clock: left open past midnight, the
  // deadline's min and the check move to the new day (GAP-9) instead of
  // letting yesterday through to a 422.
  const today = useOwnerToday(view.today);
  const message = (problems: GoalProblems) =>
    problems.weight
      ? t(`errors.${WEIGHT_MESSAGES[problems.weight]}`)
      : problems.bodyFat
        ? t(`errors.${BODY_FAT_MESSAGES[problems.bodyFat]}`)
        : problems.deadline
          ? t("errors.deadlinePast")
          : null;

  const field = useSaveField<GoalDraft>({
    slot: NEW_GOAL_SLOT,
    label: t("new.label"),
    value: EMPTY_GOAL_DRAFT,
    clearOnSaved: true,
    // A start the server refused (409 while another goal was active) can be
    // started again with the same input once that goal has ended.
    resendAfterRefusal: true,
    validate: (draft) => message(checkGoalDraft(draft, today)),
    toRequest: (draft) => ({ method: "POST", path: GOALS_API, body: toStartBody(draft) }),
    fieldError: () => t("errors.server"),
    invalidates: [[...goalsKey]],
    onSaved: () => setChecked(false),
  });

  const errors: Errors = {};
  if (checked) {
    const problems = checkGoalDraft(field.draft, today);
    if (problems.weight) errors.weight = t(`errors.${WEIGHT_MESSAGES[problems.weight]}`);
    if (problems.bodyFat) errors.bodyFat = t(`errors.${BODY_FAT_MESSAGES[problems.bodyFat]}`);
    if (problems.deadline) errors.deadline = t("errors.deadlinePast");
  }
  const server = field.fieldErrors;
  if (server) {
    errors.weight ??= server.targetWeightKg ? t("errors.server") : undefined;
    errors.bodyFat ??= server.targetBodyFatPercent ? t("errors.server") : undefined;
    // The only server check of the deadline the form cannot know: the server's today differs from the device clock's.
    errors.deadline ??= server.deadline ? t("errors.deadlinePast") : undefined;
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    field.submit();
  };

  const { weight, bodyFat } = view.current;
  return (
    <form className="goal-form" onSubmit={onSubmit} aria-label={t("new.title")} noValidate>
      {weight || bodyFat ? (
        <p className="goal-form__start">{t("new.startValues", { summary: fmt.startValues(weight?.value ?? null, bodyFat?.value ?? null) })}</p>
      ) : (
        <div className="goal-form__start">
          <p>{t("new.noRecord")}</p>
          <Link className="ui-button ui-button--secondary" href="/progress/body">
            {t("new.recordLink")}
          </Link>
        </div>
      )}
      <div className="goal-form__fields">
        <NumberField
          id={`${formId}-weight`}
          label={t("new.targetWeight")}
          unit="kg"
          required
          value={field.draft.weight}
          error={errors.weight}
          onChange={(event) => field.setDraft({ ...field.draft, weight: event.target.value })}
        />
        <NumberField
          id={`${formId}-body-fat`}
          label={t("new.targetBodyFat")}
          unit="%"
          value={field.draft.bodyFat}
          error={errors.bodyFat}
          onChange={(event) => field.setDraft({ ...field.draft, bodyFat: event.target.value })}
        />
        <div className="ui-field">
          <label className="ui-field__label" htmlFor={`${formId}-deadline`}>
            {t("new.deadline")}
          </label>
          <div className="ui-field__control">
            <input
              id={`${formId}-deadline`}
              className="ui-field__input"
              type="date"
              min={today}
              value={field.draft.deadline}
              aria-invalid={errors.deadline ? true : undefined}
              aria-describedby={errors.deadline ? `${formId}-deadline-error` : undefined}
              onChange={(event) => field.setDraft({ ...field.draft, deadline: event.target.value })}
            />
          </div>
          {errors.deadline ? (
            <p className="ui-field__error" id={`${formId}-deadline-error`}>
              {errors.deadline}
            </p>
          ) : null}
        </div>
      </div>
      <SaveStatus state={field.state} label={t("new.label")} reason={field.reason} onRetry={field.retry} onDiscard={field.discard} />
      {/* The state is shown once, by the live status above with its retry and discard (FIX-28: the bar repeated it). */}
      <FormSubmitBar state="idle">
        <Button type="submit" busy={field.state === "saving" || field.state === "retrying"}>
          {t("new.submit")}
        </Button>
      </FormSubmitBar>
    </form>
  );
}
