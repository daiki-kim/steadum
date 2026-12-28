"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, type FocusEvent } from "react";

import { useSaveAction, useSaveField, type SaveField } from "@/client/use-save-field";
import { clockText } from "@/features/workouts/history";
import { Button, ListItem, NumberField } from "@/ui";
import { ConfirmDialog, ConflictNotice, SaveStatus } from "@/ui/save";

import { useGateField } from "./gate";
import { sessionSlots } from "./jobs";
import { distanceText, durationDraftOf, durationProblems, paceOf, parseDistance, parseDuration, sameDuration, setRowState, type DurationDraft, type WorkoutSet } from "./model";
import { SESSION_INVALIDATES, setPath } from "./queries";
import { FieldConflict, FieldStatus, SET_AUTOSAVE_MS, useDropSet, usePutSet, useProblemText, type SetRowProps } from "./set-row";

/** A number and its "km", never broken apart (a no-break space, U+00A0). */
export const kmText = (km: string) => `${km}\u{a0}km`;

/** "30:00 · 5.25 km", "30:00", or "—" for an entry with no time yet. */
export function cardioText(values: Pick<WorkoutSet, "durationSeconds" | "distanceM">): string {
  const time = values.durationSeconds === null ? "—" : clockText(values.durationSeconds);
  return values.distanceM === null ? time : `${time} · ${kmText(distanceText(values.distanceM))}`;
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

type EntryKey = "durationSeconds" | "distanceM";

/**
 * One value of a cardio entry, saved on its own on top of the entry as the
 * input showed it (FIX-9). The entry has one version and every save is a
 * partial PATCH, so a 409 says only that the entry changed: when the latest
 * entry still holds this value as it was shown (the other value changed
 * elsewhere), the change is resent on the latest version at once with no
 * conflict shown; a change to this very value made elsewhere and not yet
 * read shows the conflict choice. Once saved, the input lets go
 * (`clearOnSaved`), so the next edit starts from the entry as it is then.
 */
function useEntryField<V>(
  set: WorkoutSet,
  key: EntryKey,
  options: {
    slot: string;
    path: string;
    label: string;
    value: V;
    toValue: (draft: V) => number | null;
    fromSet: (set: WorkoutSet) => V;
    validate: (draft: V) => string | null;
    equals?: (a: V, b: V) => boolean;
    fieldError: () => string;
    onSaved: (data: unknown) => void;
  },
): SaveField<V, WorkoutSet> {
  const field = useSaveField<V, WorkoutSet>({
    slot: options.slot,
    label: options.label,
    value: options.value,
    record: set,
    recordOf: (representation) => representation as WorkoutSet,
    autosaveMs: SET_AUTOSAVE_MS,
    validate: options.validate,
    equals: options.equals,
    toRequest: (draft, base) => ({ method: "PATCH", path: options.path, body: { version: base.version, [key]: options.toValue(draft) } }),
    fromCurrent: (current) => options.fromSet(current as WorkoutSet),
    fieldError: options.fieldError,
    invalidates: SESSION_INVALIDATES,
    clearOnSaved: true,
    onSaved: options.onSaved,
  });
  const conflict = field.conflict;
  const latest = conflict?.current === undefined ? undefined : (conflict.current as WorkoutSet);
  // Only a change sent on the very entry this value shows, refused although this value is unchanged since.
  const notThisValue = latest !== undefined && conflict?.sentVersion === field.record.version && latest[key] === field.record[key];
  const keepMine = useRef(conflict?.keepMine);
  useEffect(() => {
    keepMine.current = conflict?.keepMine;
  });
  // Keyed on the conflicting answer (the version it reports), not on a boolean: a second hidden conflict
  // right after the first (the entry moved on again before the resend landed) is resent too.
  const hiddenConflict = notThisValue ? `${conflict?.sentVersion}:${latest.version}` : null;
  useEffect(() => {
    if (hiddenConflict !== null) keepMine.current?.();
  }, [hiddenConflict]);
  return notThisValue ? { ...field, conflict: null, state: "saving" } : field;
}

/**
 * One cardio entry (spec 6.2 有酸素): its time in minutes and seconds and an
 * optional distance in km, with the pace (min/km) once both are entered; move
 * and delete. Always a working set, so it has no warm-up toggle. The time is
 * one autosaved value (both inputs), saved when typing rests or when focus
 * leaves the pair, so moving from minutes to seconds does not save a half
 * time; the distance is its own value, both on the entry's path (the queue
 * carries the version from one save to the next).
 */
export function CardioSetRow({ session, entry, entryLabel, set, index, onMove, moving, autoFocus, entered, leaving }: SetRowProps) {
  const t = useTranslations("workouts.session");
  const slots = sessionSlots(session.id);
  const base = slots.set(entry.id, set.id);
  const path = setPath(session.id, entry.id, set.id);
  const putSet = usePutSet(session.id);
  const dropSet = useDropSet(session.id);
  const problemText = useProblemText();
  const number = index + 1;
  const label = (what: string) => t("cardio.fieldLabel", { exercise: entryLabel, number, field: what });

  const latest = useRef(set);
  useEffect(() => {
    latest.current = set;
  });
  const onSaved = (data: unknown) => putSet(entry.id, data as WorkoutSet);

  const duration = useEntryField<DurationDraft>(set, "durationSeconds", {
    slot: `${base}durationSeconds`,
    path,
    label: label(t("cardio.duration")),
    value: durationDraftOf(set.durationSeconds),
    toValue: secondsOf,
    fromSet: (current) => durationDraftOf(current.durationSeconds),
    validate: (draft) => {
      const parsed = parseDuration(draft);
      return parsed.ok ? null : problemText(parsed.problem);
    },
    equals: sameDuration,
    fieldError: () => t("errors.server"),
    onSaved,
  });

  const distance = useEntryField<string>(set, "distanceM", {
    slot: `${base}distanceM`,
    path,
    label: label(t("cardio.distance")),
    value: distanceText(set.distanceM),
    toValue: metresOf,
    fromSet: (current) => distanceText(current.distanceM),
    validate: (draft) => {
      const parsed = parseDistance(draft);
      return parsed.ok ? null : problemText(parsed.problem);
    },
    fieldError: () => t("errors.server"),
    onSaved,
  });

  const remove = useSaveAction({
    slot: slots.removeSet(entry.id, set.id),
    label: label(t("set.removeTarget")),
    request: () => ({ method: "DELETE", path, body: { version: latest.current.version } }),
    confirm: true,
    invalidates: SESSION_INVALIDATES,
    onSaved: () => dropSet(entry.id, set.id),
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
  // Each error sits under the box that caused it (spec 13); a whole-time problem or the server's under the minutes.
  const problems = duration.error === null ? {} : durationProblems(duration.draft);
  const minutesError = problems.minutes ? problemText(problems.minutes) : duration.error !== null && !problems.seconds ? duration.error : undefined;
  const secondsError = problems.seconds ? problemText(problems.seconds) : undefined;
  const pace = paceOf(secondsOf(duration.draft), metresOf(distance.draft));

  const timeText = (value: DurationDraft | undefined) => {
    const seconds = value ? secondsOf(value) : null;
    return seconds === null ? t("set.empty") : clockText(seconds);
  };
  const distanceShown = (value: string | undefined) => (value ? kmText(value) : t("set.empty"));

  return (
    <ListItem className="wk-set" aria-label={rowLabel} entered={entered} leaving={leaving}>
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
            error={minutesError}
            aria-label={label(t("cardio.minutesField"))}
            autoFocus={autoFocus}
            onChange={(event) => duration.setDraft({ ...duration.draft, minutes: event.target.value })}
            className="wk-set__field"
          />
          <NumberField
            label={t("cardio.seconds")}
            inputMode="numeric"
            value={duration.draft.seconds}
            error={secondsError}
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
          {/* Both values refused locally: one 「入力内容を確認してください」 line; the reasons sit under their boxes. */}
          {duration.state === "validationError" && distance.state === "validationError" ? null : <FieldStatus field={distance} label={label(t("cardio.distance"))} />}
        </div>
      ) : null}
      <FieldConflict field={duration} label={label(t("cardio.duration"))} show={timeText} />
      <FieldConflict field={distance} label={label(t("cardio.distance"))} show={distanceShown} />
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
    </ListItem>
  );
}
