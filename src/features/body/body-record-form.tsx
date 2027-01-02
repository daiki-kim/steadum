"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { useArrivalMark, withoutFirstOfKind } from "@/client/arrival-mark";
import type { SaveState } from "@/client/save-state";
import { useSaveField } from "@/client/use-save-field";
import type { BodyRecord } from "@/shared/body";
import { compareDate, isValidLocalDate } from "@/shared/time";
import { Button, FirstRecordMark } from "@/ui";
import { ConfirmDialog, ConflictNotice, SaveStatus } from "@/ui/save";

import { BodyFields, useBodyDraftValidator, useBodyFieldErrors } from "./body-fields";
import { checkDraft, EMPTY_DRAFT, toBody, toDraft, type BodyDraft } from "./draft";
import { useBodyFormat } from "./format";
import { BODY_API, BODY_QUERY_KEY, bodyDayKey, bodyEntrySlot, fetchBodyDay, storeSavedRecord } from "./queries";

import "./body.css";

const PENDING_STATES: ReadonlySet<SaveState> = new Set(["saving", "retrying"]);

export type BodyRecordFormProps = {
  /** Today in the owner's time zone (`GET /api/v1/body-records` returns it); later days cannot be chosen. */
  today: string;
  /**
   * Records this day only and hides the date input (the Today screen's quick
   * input, B-042). Without it, a date input defaults to `today`.
   */
  date?: string;
  /**
   * Told when the overwrite confirmation opens and closes, so a screen that
   * follows the clock (the Today screen, B-042) can hold its day meanwhile.
   */
  onConfirmingChange?: (open: boolean) => void;
  /**
   * Whether a save answered as the owner's first body record shows the first-record mark under the form
   * (MOTION-3, default true). Today turns it off while its 最初の記録 card is up.
   */
  markFirstRecord?: boolean;
};

/**
 * Records one day's body composition (spec 8.1): weight required, body fat optional. When
 * the day already has a record, saving asks before overwriting it; the
 * request then names that record's version, so a record changed meanwhile is
 * a conflict rather than a silent overwrite.
 *
 * Refusals no field can show (404 when the record was deleted meanwhile, …)
 * are page errors (spec 13): a screen that uses this form on its own (the
 * Today screen, B-042) also renders `<BodyRefusedChanges />` near its top.
 */
export function BodyRecordForm({ today, date: fixedDate, onConfirmingChange, markFirstRecord = true }: BodyRecordFormProps) {
  const t = useTranslations("body");
  const fmt = useBodyFormat();
  const queryClient = useQueryClient();
  const formId = useId();
  const [chosen, setChosen] = useState(today);
  const date = fixedDate ?? chosen;
  const dateProblem = date === "" || !isValidLocalDate(date) ? "dateRequired" : compareDate(date, today) > 0 ? "dateFuture" : null;

  const day = useQuery({ queryKey: bodyDayKey(date), queryFn: () => fetchBodyDay(date), enabled: dateProblem === null });
  const existing: BodyRecord | null = dateProblem === null ? (day.data ?? null) : null;
  // Read when the request is built, so it names the version the user confirmed.
  const existingRef = useRef(existing);
  useEffect(() => {
    existingRef.current = existing;
  });

  const [checked, setChecked] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // The last save this form sent was the owner's first body record (MOTION-3): the mark under the form while it
  // stays. A save of the same slot sent from another screen's form (Today and the body screen share it) marks nothing.
  const firstRecord = useArrivalMark((job) => (markFirstRecord && job.slot === bodyEntrySlot(date) ? "body" : null), { clearOnLaterSave: true }) !== null;
  const tFirst = useTranslations("firstRecord");
  useEffect(() => {
    onConfirmingChange?.(confirming);
  }, [confirming, onConfirmingChange]);
  const validate = useBodyDraftValidator();
  const label = dateProblem === null ? t("entry.labelOn", { date: fmt.date(date) }) : t("entry.label");

  const field = useSaveField<BodyDraft>({
    slot: bodyEntrySlot(date),
    label,
    value: EMPTY_DRAFT,
    clearOnSaved: true,
    validate,
    toRequest: (draft) => ({ method: "PUT", path: `${BODY_API}/${date}`, body: toBody(draft, existingRef.current?.version ?? null) }),
    fromCurrent: (current) => toDraft(current as BodyRecord),
    fieldError: () => t("errors.server"),
    invalidates: [[...BODY_QUERY_KEY]],
    onSaved: (saved) => {
      setChecked(false);
      // The saved record (with its new version) is the day's record at once, so
      // an immediate second entry asks before overwriting it instead of conflicting.
      storeSavedRecord(queryClient, withoutFirstOfKind(saved as BodyRecord & { firstOfKind?: boolean }));
    },
  });
  const errors = useBodyFieldErrors(field.draft, checked, field.fieldErrors);
  const dateError = (checked || fixedDate !== undefined) && dateProblem ? t(`errors.${dateProblem}`) : errors.date;
  // Jobs live in the slot of their date: changing the date while one is unsent
  // would hide it from this form, so the date stays until it is sent or discarded.
  // A server 422 on the date itself (the owner's today moved, e.g. after a
  // time zone change) is fixed by choosing another date, so it does not lock it.
  const serverFieldsBesidesDate = field.fieldErrors !== undefined && Object.keys(field.fieldErrors).some((key) => key !== "date");
  const pending = field.reason !== undefined || field.conflict !== null || serverFieldsBesidesDate || PENDING_STATES.has(field.state);

  const changeDate = (next: string) => {
    if (field.fieldErrors?.date !== undefined) {
      // Drop the refused request of the old date but keep what was typed, for the new date.
      const typed = field.draft;
      field.discard();
      field.setDraft(typed);
    }
    setChosen(next);
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (dateProblem !== null) return;
    if (Object.keys(checkDraft(field.draft)).length > 0 || !existing) {
      // Invalid input is reported by submit (nothing is sent); a new day is saved at once.
      field.submit();
      return;
    }
    setConfirming(true);
  };

  const checking = dateProblem === null && day.isPending;

  return (
    <form className="body-form" onSubmit={onSubmit} aria-label={t("entry.title")} noValidate data-testid="body-record-form">
      {fixedDate === undefined ? (
        <div className="ui-field">
          <label className="ui-field__label" htmlFor={`${formId}-date`}>
            {t("date")}
          </label>
          <div className="ui-field__control">
            <input
              id={`${formId}-date`}
              className="ui-field__input"
              type="date"
              required
              max={today}
              value={chosen}
              disabled={pending}
              aria-invalid={dateError ? true : undefined}
              aria-describedby={[dateError ? `${formId}-date-error` : null, pending ? `${formId}-date-pending` : null].filter(Boolean).join(" ") || undefined}
              onChange={(event) => changeDate(event.target.value)}
            />
          </div>
          {pending ? (
            <p className="ui-field__hint" id={`${formId}-date-pending`}>
              {t("entry.pendingDate")}
            </p>
          ) : null}
          {dateError ? (
            <p className="ui-field__error" id={`${formId}-date-error`}>
              {dateError}
            </p>
          ) : null}
        </div>
      ) : dateError ? (
        // A fixed date (quick input) has no date input to put the error under: it heads the form.
        <p className="ui-field__error" role="alert">
          {dateError}
        </p>
      ) : null}
      {/* A fixed phrase (FIX-28): the values are the card's own (Today) or the list's, and the overwrite dialog names them. */}
      {existing ? <p className="body-form__existing">{t("entry.existing")}</p> : null}
      <BodyFields idPrefix={formId} draft={field.draft} onChange={field.setDraft} errors={errors} />
      <SaveStatus state={confirming ? "confirming" : field.state} label={label} reason={field.reason} onRetry={field.retry} onDiscard={field.discard} />
      {pending ? (
        // SaveStatus offers discard only for refused changes; an unsent one (offline) must be
        // discardable here too, or the date stays locked for as long as the network is down.
        <Button variant="ghost" onClick={field.discard}>
          {t("entry.discard")}
        </Button>
      ) : null}
      {field.conflict ? (
        <ConflictNotice
          label={label}
          latest={field.conflict.latest ? fmt.draftSummary(field.conflict.latest) : null}
          mine={fmt.draftSummary(field.conflict.mine)}
          onUseLatest={field.conflict.useLatest}
          onKeepMine={field.conflict.keepMine}
        />
      ) : null}
      <Button type="submit" block busy={checking}>
        {checking ? t("entry.checking") : t("entry.submit")}
      </Button>
      {firstRecord ? <FirstRecordMark>{tFirst("body")}</FirstRecordMark> : null}
      <ConfirmDialog
        open={confirming}
        title={t("entry.overwriteTitle", { date: fmt.date(date) })}
        description={existing ? t("entry.overwriteBody", { current: fmt.summary(existing), next: fmt.draftSummary(field.draft) }) : undefined}
        confirmLabel={t("entry.overwriteConfirm")}
        onConfirm={() => {
          setConfirming(false);
          field.submit();
        }}
        onCancel={() => setConfirming(false)}
      />
    </form>
  );
}
