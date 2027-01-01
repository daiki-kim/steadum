"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { useRefusedChanges, useSaveField } from "@/client/use-save-field";
import type { DayTarget } from "@/shared/nutrition";
import { DRI_RANGES, driBandOf, GRAMS_KEY_OF, PFC_PCT_KEYS, PFC_TOTAL, type PfcPctKey } from "@/shared/nutrition-targets";
import { compareDate, formatDay } from "@/shared/time";
import { Badge, Button, Card, DescribedOnly, EmptyState, FormSubmitBar, LogLayout, NumberField, Page, ResourceView, useToast } from "@/ui";
import { ConflictNotice, PageError } from "@/ui/save";

import { formatNutrient } from "../foods";
import {
  draftTotal,
  draftValues,
  previewGrams,
  TARGET_CALORIES_MAX,
  TARGET_CALORIES_MIN,
  targetBody,
  targetDraftOf,
  todaysSetVersion,
  validateTargetDraft,
  type TargetDraft,
  type TargetDraftKey,
  type TargetError,
  type TargetKey,
} from "./model";
import { FOOD_DAYS_KEY, TARGET_HISTORY_KEY, TARGETS_API, TARGETS_KEY, useTargetHistory, type TargetHistory } from "./queries";

import "./meals.css";

const SLOT = "meals:targets:save";

function useTargetSummary() {
  const t = useTranslations("meals");
  const locale = useLocale();
  return (value: Pick<DayTarget, TargetKey>) =>
    t("targets.summary", {
      calories: formatNutrient(value.calories, "calories", locale) ?? "",
      proteinG: formatNutrient(value.proteinG, "proteinG", locale) ?? "",
      fatG: formatNutrient(value.fatG, "fatG", locale) ?? "",
      carbG: formatNutrient(value.carbG, "carbG", locale) ?? "",
    });
}

/** The set in force today: the newest one that started on or before today. */
const currentOf = (history: TargetHistory) => history.items.find((set) => compareDate(set.effectiveFrom, today(history)) <= 0) ?? null;
const today = (history: TargetHistory) => history.today;

/** 「P 20 %・F 25 %・C 55 %」 under a set saved with percentages; nothing for a set saved in grams only (spec 7.6: shown as saved). */
function SplitLine({ target }: { target: DayTarget }) {
  const t = useTranslations("meals");
  const { proteinPct, fatPct, carbPct } = target;
  if (proteinPct === null || fatPct === null || carbPct === null) return null;
  return (
    <p className="ml-target-split" data-testid="target-split">
      {t("targets.percentLine", { p: proteinPct, f: fatPct, c: carbPct })}
    </p>
  );
}

/** The DRIs 2025 目標量 for the user's age band (DESIGN-7): a citation, never a judgment of the values. */
function SourceLine({ ageYears }: { ageYears: number | null }) {
  const t = useTranslations("meals");
  const band = driBandOf(ageYears);
  const { protein, fat, carb } = DRI_RANGES[band];
  return (
    <p className="ml-pfc-source" data-testid="pfc-source">
      <span>{t("targets.sourceName", { band: t(`targets.band.${band}`) })}</span>{" "}
      <span className="ml-pfc-source__ranges">
        {t("targets.sourceRanges", { pMin: protein[0], pMax: protein[1], fMin: fat[0], fMax: fat[1], cMin: carb[0], cMax: carb[1] })}
      </span>
    </p>
  );
}

type PfcRowProps = {
  pctKey: PfcPctKey;
  value: string;
  grams: number | null;
  error: string | undefined;
  /** The whole split is refused (its total): the input is invalid without an error of its own. */
  invalid: boolean;
  describedBy: string;
  onChange: (value: string) => void;
};

/** One share: label, a whole-percent input and the grams it derives (an `<output>`, never typed). */
function PfcRow({ pctKey, value, grams, error, invalid, describedBy, onChange }: PfcRowProps) {
  const t = useTranslations("meals");
  const locale = useLocale();
  const id = useId();
  const hintId = `${id}-hint`;
  const unitId = `${id}-unit`;
  const errorId = `${id}-error`;
  const gramsKey = GRAMS_KEY_OF[pctKey];
  return (
    <div className="ml-pfc__row">
      <label className="ml-pfc__label" htmlFor={id}>
        {t(`targets.field.${pctKey}`)}
      </label>
      <div className="ui-field__control ml-pfc__control">
        <input
          id={id}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          className="ui-field__input ui-field__input--number"
          value={value}
          aria-invalid={error || invalid ? true : undefined}
          aria-describedby={[hintId, unitId, error ? errorId : null, describedBy].filter(Boolean).join(" ")}
          onChange={(event) => onChange(event.target.value)}
        />
        <span className="ui-field__unit" id={unitId}>
          %
        </span>
      </div>
      {/* An <output> is a status region by default: off, so the grams are not read out on every key (DESIGN-7). */}
      <output htmlFor={id} aria-live="off" className={grams === null ? "ml-pfc__grams ml-pfc__grams--none" : "ml-pfc__grams"} data-testid={`grams-${gramsKey}`}>
        {grams === null ? t("targets.gramsUnknown") : t("targets.grams", { grams: formatNutrient(grams, gramsKey, locale) ?? "" })}
      </output>
      <DescribedOnly id={hintId}>{t("targets.hint.percent")}</DescribedOnly>
      {error ? (
        <p className="ui-field__error ml-pfc__error" id={errorId}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The daily target (spec 7.6, DESIGN-7): kcal and a P/F/C split in whole
 * percents that totals 100, the grams derived as the server derives them. A
 * save always starts on today (the server decides, B-024) and sends the
 * version of the set that starts today, if any, so a save made elsewhere
 * first is a conflict, not overwritten.
 */
function TargetForm({ history }: { history: TargetHistory }) {
  const t = useTranslations("meals");
  const tCurrent = useTranslations("nutritionTargets");
  const toast = useToast();
  const queryClient = useQueryClient();
  const summary = useTargetSummary();
  const current = currentOf(history);
  const totalId = useId();
  const alertId = useId();

  const field = useSaveField<TargetDraft, number | null>({
    slot: SLOT,
    label: t("targets.formLabel"),
    value: targetDraftOf(current),
    // The version of today's set as it was when the draft was started (FIX-1); a save's
    // answer and a 409's latest are today's set.
    record: todaysSetVersion(history.items, history.today),
    recordOf: (representation) => (representation as DayTarget).version,
    validate: (draft) => (Object.keys(validateTargetDraft(draft)).length > 0 ? t("targets.errors.server") : null),
    toRequest: (draft, version) => ({ method: "POST", path: TARGETS_API, body: targetBody(draft, version) }),
    fromCurrent: (value) => targetDraftOf(value as DayTarget),
    fieldError: () => t("targets.errors.server"),
    invalidates: [[...TARGETS_KEY], [...FOOD_DAYS_KEY]],
    onSaved: (data) => {
      const saved = data as DayTarget;
      // The history shows the saved set before it is read again.
      queryClient.setQueryData<TargetHistory>(TARGET_HISTORY_KEY, (old) =>
        old && { ...old, items: [saved, ...old.items.filter((item) => item.id !== saved.id && item.effectiveFrom !== saved.effectiveFrom)].sort((a, b) => compareDate(b.effectiveFrom, a.effectiveFrom)) },
      );
      toast.show(t("targets.saved"));
    },
  });

  const draft = field.draft;
  const [showErrors, setShowErrors] = useState(false);
  const errors = showErrors || field.state === "validationError" ? validateTargetDraft(draft) : {};
  const total = draftTotal(draft);
  // The server refuses the same split (422 `pfcTotal`); either way the total line is the error.
  const totalRefused = errors.pfcTotal !== undefined || field.fieldErrors?.pfcTotal !== undefined;
  const grams = previewGrams(draft);
  const formRef = useRef<HTMLFormElement>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  useEffect(() => {
    if (focusRequest > 0) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [focusRequest]);

  const message = (key: TargetDraftKey, error: TargetError | undefined) => {
    if (!error) return field.fieldErrors?.[key] ? t("targets.errors.server") : undefined;
    if (error === "decimals") return t("targets.errors.decimalsNone");
    if (error === "min") return t("targets.errors.min", { min: TARGET_CALORIES_MIN });
    if (error === "max") return t("targets.errors.max", { max: TARGET_CALORIES_MAX });
    return t(`targets.errors.${error}`);
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const invalid = Object.keys(validateTargetDraft(draft)).length > 0;
    setShowErrors(invalid);
    field.submit();
    if (invalid) setFocusRequest((n) => n + 1);
  };

  const edit = (key: TargetDraftKey, value: string) => {
    setShowErrors(false);
    field.setDraft({ ...draft, [key]: value });
  };

  const shareInvalid = PFC_PCT_KEYS.some((key) => message(key, errors[key]) !== undefined);

  const toSummary = (value: TargetDraft) => {
    const values = draftValues(value);
    return values ? summary(values) : "—";
  };

  return (
    <form ref={formRef} className="ml-form" onSubmit={onSubmit} noValidate aria-label={t("targets.formLabel")}>
      {/* What is in force now, next to the inputs that edit it (QA-4). */}
      <div className="ml-target-current">
        <p data-testid="current-target">{current ? tCurrent("current", { summary: summary(current) }) : tCurrent("currentNone")}</p>
        {current ? <SplitLine target={current} /> : null}
        <p className="ui-field__hint">{t("targets.effective", { date: formatDay(history.today) })}</p>
      </div>
      <NumberField
        className="ml-target-kcal"
        label={t("targets.field.calories")}
        unit="kcal"
        hint={t("targets.hint.calories")}
        describedOnly
        inputMode="numeric"
        value={draft.calories}
        error={message("calories", errors.calories)}
        onChange={(event) => edit("calories", event.target.value)}
      />
      <fieldset className="ml-pfc">
        <legend className="ui-field__label ml-pfc__legend">{t("targets.pfcLegend")}</legend>
        <div className="ml-pfc__rows">
          {PFC_PCT_KEYS.map((key) => (
            <PfcRow
              key={key}
              pctKey={key}
              value={draft[key]}
              grams={grams[key]}
              error={message(key, errors[key])}
              invalid={totalRefused}
              // While refused, only the error describes the inputs (the neutral line is hidden then).
              describedBy={totalRefused ? alertId : `${totalId} ${alertId}`}
              onChange={(value) => edit(key, value)}
            />
          ))}
          <div className="ml-pfc__total-area">
            {/* Not a live region while typing (it would speak on every key); the refusal is announced by the alert below. */}
            <p id={totalId} className={total === PFC_TOTAL ? "ml-pfc__total ml-pfc__total--ok" : "ml-pfc__total"} hidden={totalRefused} data-testid="pfc-total">
              {total === PFC_TOTAL ? (
                <span className="ml-pfc__sum">
                  <span aria-hidden="true">✓</span> {t("targets.totalOk")}
                </span>
              ) : (
                <>
                  <span className="ml-pfc__sum">{t("targets.total", { total })}</span>
                  {/* A share with its own error counts as 0, so a difference would mislead: only the row errors then. */}
                  {shareInvalid ? null : (
                  <span className="ml-pfc__diff" data-testid="pfc-total-diff">{total < PFC_TOTAL ? t("targets.under", { diff: PFC_TOTAL - total }) : t("targets.over", { diff: total - PFC_TOTAL })}</span>
                  )}
                </>
              )}
            </p>
            {/* In the DOM before any text goes in, so the refusal is announced (lessons: live regions). */}
            <p id={alertId} role="alert" className="ml-pfc__total ml-pfc__total--error" data-testid="pfc-total-error">
              {totalRefused ? (
                <>
                  <span aria-hidden="true">!</span> {t("targets.errors.pfcTotal", { total })}
                </>
              ) : null}
            </p>
          </div>
        </div>
      </fieldset>
      <SourceLine ageYears={history.ageYears} />
      {field.conflict ? (
        <ConflictNotice
          label={t("targets.formLabel")}
          latest={field.conflict.latest ? toSummary(field.conflict.latest) : "—"}
          mine={toSummary(field.conflict.mine)}
          onUseLatest={field.conflict.useLatest}
          onKeepMine={field.conflict.keepMine}
        />
      ) : null}
      {/* The state is drawn once by the shared rule (FIX-32): the status line above the bar, or on a phone the sticky bar. */}
      <FormSubmitBar status={{ state: field.state, label: t("targets.formLabel"), reason: field.reason, onRetry: field.retry, onDiscard: field.discard }}>
        <Button type="submit" busy={field.state === "saving" || field.state === "retrying"}>
          {t("targets.save")}
        </Button>
      </FormSubmitBar>
    </form>
  );
}

function TargetHistoryList({ history }: { history: TargetHistory }) {
  const t = useTranslations("meals");
  const summary = useTargetSummary();
  const current = currentOf(history);
  if (history.items.length === 0) return <EmptyState headingLevel={3} title={t("targets.historyEmpty")} />;
  return (
    <ol className="ml-history" aria-label={t("targets.historyLabel")}>
      {history.items.map((set) => (
        <li key={set.id} className="ml-history__item">
          <p className="ml-history__from">
            <time dateTime={set.effectiveFrom}>{t("targets.from", { date: formatDay(set.effectiveFrom) })}</time>
            {set.id === current?.id ? <Badge tone="accent">{t("targets.current")}</Badge> : null}
            {compareDate(set.effectiveFrom, history.today) > 0 ? <Badge tone="accent">{t("targets.upcoming")}</Badge> : null}
          </p>
          <p className="ml-history__values">{summary(set)}</p>
          <SplitLine target={set} />
        </li>
      ))}
    </ol>
  );
}

/** `/meals/targets`: set the daily targets and see when each set took effect (spec 7.6). */
export function NutritionTargetsScreen() {
  const t = useTranslations("meals");
  const history = useTargetHistory();
  const refused = useRefusedChanges(SLOT);
  return (
    <Page
      title={t("targets.title")}
      notices={refused.map((change) => (
        <PageError key={change.slot} kind={change.kind} onDismiss={change.discard} />
      ))}
    >
      <ResourceView query={history}>
        {(data) => (
          <LogLayout
            side={
              <Card title={t("targets.formTitle")} region feature className="ml-targets__form">
                <TargetForm history={data} />
              </Card>
            }
          >
            <Card title={t("targets.historyTitle")} region className="ml-targets__history">
              <TargetHistoryList history={data} />
            </Card>
          </LogLayout>
        )}
      </ResourceView>
      <p className="ml-disclaimer ml-disclaimer--page" role="note">
        {t("disclaimerNote")}
      </p>
    </Page>
  );
}
