"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, type FocusEvent } from "react";

import { useSaveAction, useSaveField } from "@/client/use-save-field";
import { clockText } from "@/features/workouts/history";
import { Button, NumberField } from "@/ui";
import { ConfirmDialog, ConflictNotice, SaveStatus } from "@/ui/save";

import { useGateField } from "./gate";
import { sessionSlots } from "./jobs";
import { distanceText, durationDraftOf, paceOf, parseDistance, parseDuration, setRowState, type DurationDraft, type WorkoutSet } from "./model";
import { SESSION_INVALIDATES, setPath } from "./queries";
import { FieldConflict, FieldStatus, SET_AUTOSAVE_MS, usePutSet, useProblemText, type SetRowProps } from "./set-row";

/** "30:00 · 5.25 km", "30:00", or "—" for an entry with no time yet. */
export function cardioText(values: Pick<WorkoutSet, "durationSeconds" | "distanceM">): string {
  const time = values.durationSeconds === null ? "—" : clockText(values.durationSeconds);
  return values.distanceM === null ? time : `${time} · ${distanceText(values.distanceM)} km`;
}

/** The value of a time input, ignoring what does not parse (the field error says why). */
const secondsOf = (draft: DurationDraft) => {
  const parsed = parseDuration(draft);
  return parsed.ok ? parsed.value : null;
};
const metresOf = (text: string) => {
  const parsed = parseDistance(text);
  return parsed.ok ? parsed.value : null;
};

/**
 * One cardio entry (spec 6.2 有酸素): its time in minutes and seconds and an
 * optional distance in km, with the pace (min/km) once both are entered; move
 * and delete. Always a working set, so it has no warm-up toggle. The time is
 * one autosaved value (both inputs), saved when typing rests or when focus
 * leaves the pair, so moving from minutes to seconds does not save a half
 * time; the distance is its own value, both on the entry's path (the queue
 * carries the version from one save to the next).
 */
export function CardioSetRow({ session, entry, entryLabel, set, index, onMove, moving, autoFocus }: SetRowProps) {
  const t = useTranslations("workouts.session");
  const slots = sessionSlots(session.id);
  const base = slots.set(entry.id, set.id);
  const path = setPath(session.id, entry.id, set.id);
  const putSet = usePutSet(session.id);
  const problemText = useProblemText();
  const number = index + 1;
  const label = (what: string) => t("cardio.fieldLabel", { exercise: entryLabel, number, field: what });

  const latest = useRef(set);
  useEffect(() => {
    latest.current = set;
  });
  const patch = (values: Record<string, unknown>) => ({ method: "PATCH" as const, path, body: { version: latest.current.version, ...values } });
  const onSaved = (data: unknown) => putSet(entry.id, data as WorkoutSet);

  const duration = useSaveField<DurationDraft>({
    slot: `${base}durationSeconds`,
    label: label(t("cardio.duration")),
    value: durationDraftOf(set.durationSeconds),
    autosaveMs: SET_AUTOSAVE_MS,
    validate: (draft) => {
      const parsed = parseDuration(draft);
      return parsed.ok ? null : problemText(parsed.problem);
    },
    toRequest: (draft) => patch({ durationSeconds: secondsOf(draft) }),
    fromCurrent: (current) => durationDraftOf((current as WorkoutSet).durationSeconds),
    fieldError: () => t("errors.server"),
    invalidates: SESSION_INVALIDATES,
    onSaved,
  });

  const distance = useSaveField<string>({
    slot: `${base}distanceM`,
    label: label(t("cardio.distance")),
    value: distanceText(set.distanceM),
    autosaveMs: SET_AUTOSAVE_MS,
    validate: (draft) => {
      const parsed = parseDistance(draft);
      return parsed.ok ? null : problemText(parsed.problem);
    },
    toRequest: (draft) => patch({ distanceM: metresOf(draft) }),
    fromCurrent: (current) => distanceText((current as WorkoutSet).distanceM),
    fieldError: () => t("errors.server"),
    invalidates: SESSION_INVALIDATES,
    onSaved,
  });

  const remove = useSaveAction({
    slot: `${base}delete`,
    label: label(t("set.removeTarget")),
    request: () => ({ method: "DELETE", path, body: { version: latest.current.version } }),
    confirm: true,
    invalidates: SESSION_INVALIDATES,
  });

  useGateField(`${base}durationSeconds`, duration.state, duration.submit);
  useGateField(`${base}distanceM`, distance.state, distance.submit);

  const valueStates = [duration.state, distance.state];
  const rowState = setRowState(valueStates);
  const rowLabel = t("cardio.rowLabel", { exercise: entryLabel, number });

  // Saved when focus leaves the pair of time inputs (or typing rests), not between them.
  const onDurationBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) duration.submit();
  };
  // The field error sits under the input it is about: seconds past 59 under the seconds.
  const durationParsed = parseDuration(duration.draft);
  const secondsError = !durationParsed.ok && durationParsed.problem === "seconds";
  const pace = paceOf(secondsOf(duration.draft), metresOf(distance.draft));

  const timeText = (value: DurationDraft | undefined) => {
    const seconds = value ? secondsOf(value) : null;
    return seconds === null ? t("set.empty") : clockText(seconds);
  };
  const kmText = (value: string | undefined) => (value ? `${value} km` : t("set.empty"));

  return (
    <li className="wk-set" aria-label={rowLabel}>
      <div className="wk-set__head">
        <span className="wk-set__number" aria-hidden="true">
          {number}
        </span>
        <div className="wk-set__tools">
          <Button variant="ghost" className="wk-icon-button" aria-label={t("cardio.moveUp", { exercise: entryLabel, number })} disabled={index === 0 || moving} onClick={() => onMove(set.id, -1)}>
            <span aria-hidden="true">↑</span>
          </Button>
          <Button
            variant="ghost"
            className="wk-icon-button"
            aria-label={t("cardio.moveDown", { exercise: entryLabel, number })}
            disabled={index === entry.sets.length - 1 || moving}
            onClick={() => onMove(set.id, 1)}
          >
            <span aria-hidden="true">↓</span>
          </Button>
          <Button variant="ghost" className="wk-icon-button" aria-label={t("cardio.remove", { exercise: entryLabel, number })} busy={remove.state === "saving" || remove.state === "retrying"} onClick={remove.run}>
            <span aria-hidden="true">×</span>
          </Button>
        </div>
      </div>

      <div className="wk-set__values wk-set__values--cardio">
        <div className="wk-set__duration" role="group" aria-label={label(t("cardio.duration"))} onBlur={onDurationBlur}>
          <NumberField
            label={t("cardio.minutes")}
            inputMode="numeric"
            value={duration.draft.minutes}
            error={duration.error && !secondsError ? duration.error : undefined}
            aria-label={label(t("cardio.minutesField"))}
            autoFocus={autoFocus}
            onChange={(event) => duration.setDraft({ ...duration.draft, minutes: event.target.value })}
            className="wk-set__field"
          />
          <NumberField
            label={t("cardio.seconds")}
            inputMode="numeric"
            value={duration.draft.seconds}
            error={duration.error && secondsError ? duration.error : undefined}
            aria-label={label(t("cardio.secondsField"))}
            onChange={(event) => duration.setDraft({ ...duration.draft, seconds: event.target.value })}
            className="wk-set__field"
          />
        </div>
        <NumberField
          label={t("cardio.distance")}
          value={distance.draft}
          error={distance.error ?? undefined}
          aria-label={label(t("cardio.distance"))}
          onChange={(event) => distance.setDraft(event.target.value)}
          onBlur={distance.submit}
          className="wk-set__field"
        />
        {pace !== null ? <p className="wk-set__volume">{t("cardio.pace", { pace: clockText(pace) })}</p> : null}
      </div>

      {/* Mounted from the first change on, so each live region announces every later state. */}
      {valueStates.some((state) => state !== "idle") ? (
        <div className="wk-set__statuses">
          <SaveStatus state={rowState} label={rowLabel} className="wk-set__status" />
          <FieldStatus field={duration} label={label(t("cardio.duration"))} />
          <FieldStatus field={distance} label={label(t("cardio.distance"))} />
        </div>
      ) : null}
      <FieldConflict field={duration} label={label(t("cardio.duration"))} show={timeText} />
      <FieldConflict field={distance} label={label(t("cardio.distance"))} show={kmText} />
      {remove.state !== "idle" && remove.state !== "saved" && remove.state !== "confirming" && remove.pageError === null ? (
        <SaveStatus state={remove.state} label={label(t("set.removeTarget"))} reason={remove.reason} onRetry={remove.retry} onDiscard={remove.discard} className="wk-set__status" />
      ) : null}
      {remove.conflict ? (
        <ConflictNotice
          label={label(t("set.removeTarget"))}
          latest={t("cardio.changedElsewhere")}
          mine={t("set.mineDelete")}
          onUseLatest={remove.conflict.useLatest}
          onKeepMine={remove.conflict.keepMine ?? undefined}
        />
      ) : null}
      <ConfirmDialog
        open={remove.confirming}
        title={t("cardio.deleteTitle", { exercise: entryLabel, number })}
        description={t("cardio.deleteBody", { values: cardioText(set) })}
        confirmLabel={t("set.deleteConfirm")}
        onConfirm={remove.confirm}
        onCancel={remove.cancel}
      />
    </li>
  );
}
