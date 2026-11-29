"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { useRefusedChanges, useSaveField } from "@/client/use-save-field";
import type { DayTarget } from "@/shared/nutrition";
import { compareDate } from "@/shared/time";
import { Button, Card, EmptyState, Loading, NumberField, Unavailable, useToast } from "@/ui";
import { ConflictNotice, PageError, SaveStatus } from "@/ui/save";

import { BackLink, formatNutrient } from "../foods";
import {
  MEALS_HREF,
  TARGET_CALORIES_MAX,
  TARGET_CALORIES_MIN,
  TARGET_GRAMS_MAX,
  TARGET_KEYS,
  targetBody,
  targetDraftOf,
  todaysSetVersion,
  validateTargetDraft,
  type TargetDraft,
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

function useDateText() {
  const locale = useLocale();
  return (date: string) => new Intl.DateTimeFormat(locale === "en" ? "en-US" : "ja-JP", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
}

/** The set in force today: the newest one that started on or before today. */
const currentOf = (history: TargetHistory) => history.items.find((set) => compareDate(set.effectiveFrom, today(history)) <= 0) ?? null;
const today = (history: TargetHistory) => history.today;

/**
 * The four daily targets (spec 7.6). A save always starts on today (the
 * server decides, B-024) and sends the version of the set that starts today,
 * if any, so a save made elsewhere first is a conflict, not overwritten.
 */
function TargetForm({ history }: { history: TargetHistory }) {
  const t = useTranslations("meals");
  const tCurrent = useTranslations("nutritionTargets");
  const tSave = useTranslations("save");
  const toast = useToast();
  const queryClient = useQueryClient();
  const summary = useTargetSummary();
  const dateText = useDateText();
  const current = currentOf(history);
  const latest = useRef(history);
  useEffect(() => {
    latest.current = history;
  });

  const field = useSaveField<TargetDraft>({
    slot: SLOT,
    label: t("targets.formLabel"),
    value: targetDraftOf(current),
    validate: (draft) => (Object.keys(validateTargetDraft(draft)).length > 0 ? t("targets.errors.server") : null),
    toRequest: (draft) => ({ method: "POST", path: TARGETS_API, body: targetBody(draft, todaysSetVersion(latest.current.items, latest.current.today)) }),
    fromCurrent: (value) => targetDraftOf(value as DayTarget),
    fieldError: () => t("targets.errors.server"),
    invalidates: [[...TARGETS_KEY], [...FOOD_DAYS_KEY]],
    onSaved: (data) => {
      const saved = data as DayTarget;
      // The next save must carry this version even before the history is read again.
      queryClient.setQueryData<TargetHistory>(TARGET_HISTORY_KEY, (old) =>
        old && { ...old, items: [saved, ...old.items.filter((item) => item.id !== saved.id && item.effectiveFrom !== saved.effectiveFrom)].sort((a, b) => compareDate(b.effectiveFrom, a.effectiveFrom)) },
      );
      toast.show(t("targets.saved"));
    },
  });

  const draft = field.draft;
  const [showErrors, setShowErrors] = useState(false);
  const errors = showErrors || field.state === "validationError" ? validateTargetDraft(draft) : {};
  const formRef = useRef<HTMLFormElement>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  useEffect(() => {
    if (focusRequest > 0) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [focusRequest]);

  const message = (key: TargetKey, error: TargetError | undefined) => {
    if (!error) return field.fieldErrors?.[key] ? t("targets.errors.server") : undefined;
    if (error === "decimals") return key === "calories" ? t("targets.errors.decimalsNone") : t("targets.errors.decimals", { places: 1 });
    if (error === "min") return t("targets.errors.min", { min: TARGET_CALORIES_MIN });
    if (error === "max") return t("targets.errors.max", { max: key === "calories" ? TARGET_CALORIES_MAX : TARGET_GRAMS_MAX });
    return t(`targets.errors.${error}`);
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const invalid = Object.keys(validateTargetDraft(draft)).length > 0;
    setShowErrors(invalid);
    field.submit();
    if (invalid) setFocusRequest((n) => n + 1);
  };

  const toSummary = (value: TargetDraft) => {
    const body = targetBody(value, null);
    return summary(body);
  };

  return (
    <form ref={formRef} className="ml-form" onSubmit={onSubmit} noValidate aria-label={t("targets.formLabel")}>
      {/* What is in force now, next to the inputs that edit it (QA-4). */}
      <p data-testid="current-target">
        {current ? tCurrent("current", { summary: summary(current) }) : tCurrent("currentNone")}
      </p>
      <p className="ui-field__hint">{t("targets.effective", { date: dateText(history.today) })}</p>
      <div className="ml-target-grid">
        {TARGET_KEYS.map((key) => (
          <NumberField
            key={key}
            label={t(`targets.field.${key}`)}
            unit={key === "calories" ? "kcal" : "g"}
            hint={key === "calories" ? t("targets.hint.calories") : t("targets.hint.grams")}
            inputMode={key === "calories" ? "numeric" : "decimal"}
            value={draft[key]}
            error={message(key, errors[key])}
            onChange={(event) => {
              setShowErrors(false);
              field.setDraft({ ...draft, [key]: event.target.value });
            }}
          />
        ))}
      </div>
      {field.conflict ? (
        <ConflictNotice
          label={t("targets.formLabel")}
          latest={field.conflict.latest ? toSummary(field.conflict.latest) : "—"}
          mine={toSummary(field.conflict.mine)}
          onUseLatest={field.conflict.useLatest}
          onKeepMine={field.conflict.keepMine}
        />
      ) : null}
      <div className="ml-form__feedback">
        <SaveStatus state={field.state} label={t("targets.formLabel")} reason={field.reason} onRetry={field.retry} onDiscard={field.discard} />
      </div>
      <div className="ml-form__submit">
        <Button type="submit" busy={field.state === "saving" || field.state === "retrying"}>
          {t("targets.save")}
        </Button>
        {field.state === "idle" ? null : (
          <span className="ml-form__state" aria-hidden="true" data-state={field.state}>
            {tSave(`state.${field.state}`)}
          </span>
        )}
      </div>
    </form>
  );
}

function TargetHistoryList({ history }: { history: TargetHistory }) {
  const t = useTranslations("meals");
  const summary = useTargetSummary();
  const dateText = useDateText();
  const current = currentOf(history);
  if (history.items.length === 0) return <EmptyState headingLevel={3} title={t("targets.historyEmpty")} />;
  return (
    <ol className="ml-history" aria-label={t("targets.historyLabel")}>
      {history.items.map((set) => (
        <li key={set.id} className="ml-history__item">
          <p className="ml-history__from">
            <time dateTime={set.effectiveFrom}>{t("targets.from", { date: dateText(set.effectiveFrom) })}</time>
            {set.id === current?.id ? <span className="ml-badge">{t("targets.current")}</span> : null}
            {compareDate(set.effectiveFrom, history.today) > 0 ? <span className="ml-badge">{t("targets.upcoming")}</span> : null}
          </p>
          <p className="ml-history__values">{summary(set)}</p>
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
  let body;
  if (history.isPending) body = <Loading />;
  else if (history.isError && !history.data) body = <Unavailable onRetry={() => void history.refetch()} />;
  else {
    body = (
      <div className="ml-targets">
        <Card title={t("targets.formTitle")} region feature>
          <TargetForm history={history.data!} />
        </Card>
        <Card title={t("targets.historyTitle")} region>
          <TargetHistoryList history={history.data!} />
        </Card>
      </div>
    );
  }
  return (
    <>
      <BackLink href={MEALS_HREF}>{t("targets.back")}</BackLink>
      <h1 className="ui-page-title">{t("targets.title")}</h1>
      {refused.map((change) => (
        <PageError key={change.slot} kind={change.kind} onDismiss={change.discard} />
      ))}
      {body}
      <p className="ml-disclaimer" role="note">
        {t("disclaimerNote")}
      </p>
    </>
  );
}
