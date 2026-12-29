"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useRef } from "react";

import { useSaveAction, useSaveField, type SaveField } from "@/client/use-save-field";
import type { SetKind } from "@/shared/workouts";
import { setVolume } from "@/shared/workouts";
import { Button, Chip, ListItem, NumberField, SegmentedControl } from "@/ui";
import { ConfirmDialog, ConflictNotice, SaveStatus } from "@/ui/save";

import { CardioSetRow } from "./cardio-row";
import { useGateField } from "./gate";
import { sessionSlots } from "./jobs";
import { loadBody, loadOf, numberText, ROW_STATES, setRowState, parseReps, parseWeight, type LoadDraft, type LoadMode, type ParseProblem, type SessionExercise, type WorkoutSession, type WorkoutSet } from "./model";
import { SESSION_INVALIDATES, sessionKey, setPath } from "./queries";

/** How long typing rests before a set value is saved (blur saves at once). */
export const SET_AUTOSAVE_MS = 800;

/** Replaces one set in the cached session with the server's answer (its new version shows at once). */
export function usePutSet(sessionId: string) {
  const queryClient = useQueryClient();
  return (entryId: string, set: WorkoutSet) =>
    queryClient.setQueryData<WorkoutSession | null>(sessionKey(sessionId), (session) => {
      if (!session) return session;
      return {
        ...session,
        exercises: session.exercises.map((entry) => {
          if (entry.id !== entryId) return entry;
          const exists = entry.sets.some((candidate) => candidate.id === set.id);
          return { ...entry, sets: exists ? entry.sets.map((candidate) => (candidate.id === set.id ? set : candidate)) : [...entry.sets, set] };
        }),
      };
    });
}

/**
 * Drops one set from the cached session once the server has deleted it, without waiting for the re-read:
 * until then the row would stay a normal, editable row whose changes could only go to a set that no
 * longer exists (FIX-31). The list keeps it on screen, inert, for its exit (useListPresence).
 */
export function useDropSet(sessionId: string) {
  const queryClient = useQueryClient();
  return (entryId: string, setId: string) =>
    queryClient.setQueryData<WorkoutSession | null>(sessionKey(sessionId), (session) => {
      if (!session) return session;
      return {
        ...session,
        exercises: session.exercises.map((entry) => (entry.id === entryId ? { ...entry, sets: entry.sets.filter((candidate) => candidate.id !== setId) } : entry)),
      };
    });
}

export function useProblemText() {
  const t = useTranslations("workouts.session.errors");
  return (problem: ParseProblem) => t(problem);
}

/**
 * The status of one value of a set: it shows what needs the user (failed,
 * invalid, retrying) with its action, and stays empty while the row sums up
 * plain progress (`setRowState`). It is in place from the value's first
 * change, so a failure fills a live region that is already there rather than
 * inserting one with its text (screen readers may skip that, lessons).
 */
export function FieldStatus<V, R = undefined>({ field, label }: { field: SaveField<V, R>; label: string }) {
  if (field.state === "idle" || field.pageError !== null) return null;
  const state = ROW_STATES.includes(field.state) ? "idle" : field.state;
  return <SaveStatus state={state} label={label} reason={field.reason} onRetry={field.retry} onDiscard={field.discard} className="wk-set__status wk-set__field-status" />;
}

/** The choice between the latest value and mine, when a value was changed elsewhere. */
export function FieldConflict<V, R = undefined>({ field, label, show }: { field: SaveField<V, R>; label: string; show: (value: V | undefined) => string }) {
  if (!field.conflict) return null;
  return <ConflictNotice label={label} latest={show(field.conflict.latest)} mine={show(field.conflict.mine)} onUseLatest={field.conflict.useLatest} onKeepMine={field.conflict.keepMine} />;
}

export type SetRowProps = {
  session: WorkoutSession;
  entry: SessionExercise;
  entryLabel: string;
  set: WorkoutSet;
  index: number;
  onMove: (setId: string, delta: -1 | 1) => void;
  moving: boolean;
  autoFocus: boolean;
  /** Added or removed by the user in this tab (DESIGN.md Motion, `useListPresence`). */
  entered?: boolean;
  leaving?: boolean;
};

/** One result set, or one cardio entry (time and distance, `CardioSetRow`). */
export function SetRow(props: SetRowProps) {
  return props.entry.recordMode === "cardio" ? <CardioSetRow {...props} /> : <StrengthSetRow {...props} />;
}

/**
 * One strength set: kind (warm-up / working), weight and reps (weighted) or reps
 * and one extra load (bodyweight: none / added / assistance, so both can never
 * be entered), move and delete. Every value is its own autosaved slot on the
 * set's path; the queue carries the set's version from one save to the next,
 * so editing weight and reps while offline does not conflict with itself.
 */
function StrengthSetRow({ session, entry, entryLabel, set, index, onMove, moving, autoFocus, entered, leaving }: SetRowProps) {
  const t = useTranslations("workouts.session");
  const slots = sessionSlots(session.id);
  const base = slots.set(entry.id, set.id);
  const path = setPath(session.id, entry.id, set.id);
  const putSet = usePutSet(session.id);
  const dropSet = useDropSet(session.id);
  const problemText = useProblemText();
  const format = useFormatter();
  const number = index + 1;
  const label = (what: string) => t("set.fieldLabel", { exercise: entryLabel, number, field: what });
  const bodyweight = entry.recordMode === "bodyweight";

  // The request is built when it is sent, from the version on screen then (the queue moves it forward too).
  const latest = useRef(set);
  useEffect(() => {
    latest.current = set;
  });
  const patch = (values: Record<string, unknown>) => ({ method: "PATCH" as const, path, body: { version: latest.current.version, ...values } });
  const onSaved = (data: unknown) => putSet(entry.id, data as WorkoutSet);

  const kind = useSaveField<SetKind>({
    slot: `${base}kind`,
    label: label(t("set.kind")),
    value: set.kind,
    autosaveMs: 0,
    toRequest: (draft) => patch({ kind: draft }),
    fromCurrent: (current) => (current as WorkoutSet).kind,
    invalidates: SESSION_INVALIDATES,
    onSaved,
  });

  const weight = useSaveField<string>({
    slot: `${base}weightKg`,
    label: label(t("set.weight")),
    value: numberText(set.weightKg),
    autosaveMs: SET_AUTOSAVE_MS,
    validate: (draft) => {
      const parsed = parseWeight(draft, "zero");
      return parsed.ok ? null : problemText(parsed.problem);
    },
    toRequest: (draft) => patch({ weightKg: (parseWeight(draft, "zero") as { value: number | null }).value }),
    fromCurrent: (current) => numberText((current as WorkoutSet).weightKg),
    fieldError: () => t("errors.server"),
    invalidates: SESSION_INVALIDATES,
    onSaved,
  });

  const reps = useSaveField<string>({
    slot: `${base}reps`,
    label: label(t("set.reps")),
    value: numberText(set.reps),
    autosaveMs: SET_AUTOSAVE_MS,
    validate: (draft) => {
      const parsed = parseReps(draft);
      return parsed.ok ? null : problemText(parsed.problem);
    },
    toRequest: (draft) => patch({ reps: (parseReps(draft) as { value: number | null }).value }),
    fromCurrent: (current) => numberText((current as WorkoutSet).reps),
    fieldError: () => t("errors.server"),
    invalidates: SESSION_INVALIDATES,
    onSaved,
  });

  const load = useSaveField<LoadDraft>({
    slot: `${base}load`,
    label: label(t("set.load")),
    value: loadOf(set),
    autosaveMs: SET_AUTOSAVE_MS,
    validate: (draft) => {
      const parsed = loadBody(draft);
      return parsed.ok ? null : problemText(parsed.problem);
    },
    toRequest: (draft) => patch((loadBody(draft) as { value: Record<string, unknown> }).value),
    fromCurrent: (current) => loadOf(current as WorkoutSet),
    fieldError: () => t("errors.server"),
    invalidates: SESSION_INVALIDATES,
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

  // The completion gate sees typing not yet saved and field errors (spec 6.6).
  useGateField(`${base}kind`, kind.state, kind.submit);
  useGateField(`${base}weightKg`, weight.state, weight.submit);
  useGateField(`${base}reps`, reps.state, reps.submit);
  useGateField(`${base}load`, load.state, load.submit);

  const valueStates = (bodyweight ? [kind, reps, load] : [kind, weight, reps]).map((field) => field.state);
  const rowState = setRowState(valueStates);

  const kindText = (value: SetKind | undefined) => (value ? t(`set.kinds.${value}`) : "—");
  const loadText = (value: LoadDraft | undefined) => (!value || value.mode === "none" || value.value === "" ? t("set.loadModes.none") : `${t(`set.loadModes.${value.mode}`)} ${value.value} kg`);
  const valueText = (unit: string) => (value: string | undefined) => (value ? `${value} ${unit}` : t("set.empty"));

  const warmup = kind.draft === "warmup";
  const volume = bodyweight ? null : setVolume({ weightKg: set.weightKg, reps: set.reps }, entry.sideMultiplier);
  const loadModes: { value: LoadMode; label: string }[] = [
    { value: "none", label: t("set.loadModes.none") },
    { value: "added", label: t("set.loadModes.added") },
    { value: "assistance", label: t("set.loadModes.assistance") },
  ];
  const rowLabel = t("set.rowLabel", { exercise: entryLabel, number });

  return (
    <ListItem className={["wk-set", warmup && "wk-set--warmup"].filter(Boolean).join(" ")} aria-label={rowLabel} entered={entered} leaving={leaving}>
      <div className="wk-set__head">
        <span className="wk-set__number" aria-hidden="true">
          {number}
        </span>
        <Chip compact tone="state" pressed={warmup} offMark="+" aria-label={t("set.warmupToggle", { exercise: entryLabel, number })} onClick={() => kind.setDraft(warmup ? "working" : "warmup")}>
          {t("set.kinds.warmup")}
        </Chip>
        <div className="wk-set__tools">
          <Button variant="ghost" className="wk-icon-button" aria-label={t("set.moveUp", { exercise: entryLabel, number })} disabled={index === 0 || moving} onClick={() => onMove(set.id, -1)}>
            <span aria-hidden="true">↑</span>
          </Button>
          <Button
            variant="ghost"
            className="wk-icon-button"
            aria-label={t("set.moveDown", { exercise: entryLabel, number })}
            disabled={index === entry.sets.length - 1 || moving}
            onClick={() => onMove(set.id, 1)}
          >
            <span aria-hidden="true">↓</span>
          </Button>
          <Button variant="ghost" className="wk-icon-button" aria-label={t("set.remove", { exercise: entryLabel, number })} busy={remove.state === "saving" || remove.state === "retrying"} onClick={remove.run}>
            <span aria-hidden="true">×</span>
          </Button>
        </div>
      </div>

      <div className="wk-set__values">
        {bodyweight ? null : (
          <NumberField
            label={t("set.weight")}
            unit="kg"
            value={weight.draft}
            error={weight.error ?? undefined}
            aria-label={label(t("set.weight"))}
            autoFocus={autoFocus}
            onChange={(event) => weight.setDraft(event.target.value)}
            onBlur={weight.submit}
            className="wk-set__field"
          />
        )}
        <NumberField
          label={t("set.reps")}
          unit={t("set.repsUnit")}
          inputMode="numeric"
          value={reps.draft}
          error={reps.error ?? undefined}
          aria-label={label(t("set.reps"))}
          autoFocus={autoFocus && bodyweight}
          onChange={(event) => reps.setDraft(event.target.value)}
          onBlur={reps.submit}
          className="wk-set__field"
        />
        {volume !== null ? <p className="wk-set__volume">{t("set.volume", { volume: format.number(volume, { maximumFractionDigits: 3 }) })}</p> : null}
      </div>

      {bodyweight ? (
        <div className="wk-set__load">
          <SegmentedControl
            // Visibly 負荷 / Load (FIX-29); the set it belongs to only in the accessible name, given whole as the other
            // fields of the set are named (「Pull-Up セット1の負荷」, FIX-32).
            label={t("set.load")}
            aria-label={label(t("set.load"))}
            // The three modes share the row as the exercise form's record modes do (FIX-32).
            fill
            options={loadModes}
            value={load.draft.mode}
            // The value is not carried over: 10 kg added is not 10 kg of assistance (QA-4).
            onChange={(mode) => load.setDraft({ mode, value: "" })}
          />
          {load.draft.mode === "none" ? null : (
            <NumberField
              label={t(`set.loadModes.${load.draft.mode}`)}
              unit="kg"
              value={load.draft.value}
              error={load.error ?? undefined}
              aria-label={label(t(`set.loadModes.${load.draft.mode}`))}
              onChange={(event) => load.setDraft({ mode: load.draft.mode, value: event.target.value })}
              onBlur={load.submit}
              className="wk-set__field"
            />
          )}
        </div>
      ) : null}

      {/* Mounted from the first change on, so each live region announces every later state. */}
      {valueStates.some((state) => state !== "idle") ? (
        <div className="wk-set__statuses">
          <SaveStatus state={rowState} label={rowLabel} className="wk-set__status" />
          <FieldStatus field={kind} label={label(t("set.kind"))} />
          {bodyweight ? null : <FieldStatus field={weight} label={label(t("set.weight"))} />}
          <FieldStatus field={reps} label={label(t("set.reps"))} />
          {bodyweight ? <FieldStatus field={load} label={label(t("set.load"))} /> : null}
        </div>
      ) : null}
      <FieldConflict field={kind} label={label(t("set.kind"))} show={kindText} />
      {bodyweight ? null : <FieldConflict field={weight} label={label(t("set.weight"))} show={valueText("kg")} />}
      <FieldConflict field={reps} label={label(t("set.reps"))} show={valueText(t("set.repsUnit"))} />
      {bodyweight ? <FieldConflict field={load} label={label(t("set.load"))} show={loadText} /> : null}
      {remove.state !== "idle" && remove.state !== "saved" && remove.state !== "confirming" && remove.pageError === null ? (
        <SaveStatus state={remove.state} label={label(t("set.removeTarget"))} reason={remove.reason} onRetry={remove.retry} onDiscard={remove.discard} className="wk-set__status" />
      ) : null}
      {remove.conflict ? (
        <ConflictNotice
          label={label(t("set.removeTarget"))}
          latest={t("set.changedElsewhere")}
          mine={t("set.mineDelete")}
          onUseLatest={remove.conflict.useLatest}
          onKeepMine={remove.conflict.keepMine ?? undefined}
        />
      ) : null}
      <ConfirmDialog
        open={remove.confirming}
        title={t("set.deleteTitle", { exercise: entryLabel, number })}
        description={t("set.deleteBody", { values: describeSet(set, entry, t) })}
        confirmLabel={t("set.deleteConfirm")}
        onConfirm={remove.confirm}
        onCancel={remove.cancel}
      />
    </ListItem>
  );
}

type Translate = ReturnType<typeof useTranslations<"workouts.session">>;

/** The values of a set in words, for the delete confirmation (the user sees what is removed). */
export function describeSet(set: WorkoutSet, entry: SessionExercise, t: Translate): string {
  const kind = t(`set.kinds.${set.kind}`);
  const reps = set.reps === null ? "—" : `${set.reps} ${t("set.repsUnit")}`;
  if (entry.recordMode === "bodyweight") {
    const load = loadOf(set);
    return load.mode === "none" ? `${kind} · ${reps}` : `${kind} · ${reps} · ${t(`set.loadModes.${load.mode}`)} ${load.value} kg`;
  }
  return `${kind} · ${set.weightKg === null ? "—" : `${set.weightKg} kg`} × ${reps}`;
}
