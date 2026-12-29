"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

import { useMutationQueue } from "@/client/provider";
import { useQueueSuccess } from "@/client/use-queue-success";
import { useSaveAction } from "@/client/use-save-field";
import { useExerciseCatalog } from "@/features/exercises";
import type { RecordMode } from "@/shared/exercises";
import { formatDay, toLocalDate } from "@/shared/time";
import { Badge, Button, ListItem, useListPresence } from "@/ui";
import { ConfirmDialog, ConflictNotice, SaveStatus } from "@/ui/save";

import { cardioText } from "./cardio-row";
import { isUnsettled, sessionSlots, useJobs } from "./jobs";
import { copyBody, inputGuidance, moveId, SETS_PER_EXERCISE_MAX, type ExerciseTarget, type SessionExercise, type TargetSet, type WorkoutSession, type WorkoutSet } from "./model";
import { entryPath, EXERCISES_INVALIDATES, SESSION_INVALIDATES, sessionKey, setsPath } from "./queries";
import { SetRow, usePutSet } from "./set-row";
import { useUserTimeZone } from "./time";

/** A figure and its unit, joined by a no-break space so they never part at a line end (FIX-32). */
const withUnit = (value: number, unit: string) => `${value}\u00a0${unit}`;

/** "60 kg × 8 reps", "10 reps · added 5 kg", "30:00 · 5 km": a target set in words; it breaks only between figures. */
function useTargetText() {
  const t = useTranslations("workouts.session");
  return (target: TargetSet, recordMode: RecordMode) => {
    if (recordMode === "cardio") return cardioText(target);
    const reps = target.reps === null ? "—" : withUnit(target.reps, t("set.repsUnit"));
    // The × goes with the reps, so a narrow row breaks as "60 kg" / "× 8 reps", never leaving "60 kg ×" alone.
    if (recordMode === "weighted") return `${target.weightKg === null ? "—" : withUnit(target.weightKg, "kg")} ×\u00a0${reps}`;
    if (target.addedWeightKg !== null) return `${reps} · ${t("set.loadModes.added")} ${withUnit(target.addedWeightKg, "kg")}`;
    if (target.assistanceWeightKg !== null) return `${reps} · ${t("set.loadModes.assistance")} ${withUnit(target.assistanceWeightKg, "kg")}`;
    return reps;
  };
}

function TargetRow({ session, entry, entryLabel, target, index }: { session: WorkoutSession; entry: SessionExercise; entryLabel: string; target: TargetSet; index: number }) {
  const t = useTranslations("workouts.session");
  const text = useTargetText();
  const putSet = usePutSet(session.id);
  const number = index + 1;
  const copy = useSaveAction({
    slot: sessionSlots(session.id).copySet(entry.id, index),
    label: t("targets.copyLabel", { exercise: entryLabel, number }),
    request: { method: "POST", path: setsPath(session.id, entry.id), body: copyBody(target, entry.recordMode) },
    invalidates: SESSION_INVALIDATES,
    onSaved: (data) => putSet(entry.id, data as WorkoutSet),
  });
  return (
    <li className="wk-target">
      <span className="wk-target__number" aria-hidden="true">
        {number}
      </span>
      <span className="wk-target__value">{text(target, entry.recordMode)}</span>
      <Button variant="secondary" className="wk-target__copy" aria-label={t("targets.copy", { exercise: entryLabel, number })} busy={copy.state === "saving" || copy.state === "retrying"} onClick={copy.run}>
        {t("targets.copyShort")}
      </Button>
      {copy.state !== "idle" && copy.pageError === null ? (
        <SaveStatus state={copy.state} label={t("targets.copyLabel", { exercise: entryLabel, number })} reason={copy.reason} onRetry={copy.retry} onDiscard={copy.discard} className="wk-target__status" />
      ) : null}
    </li>
  );
}

/**
 * The target column (spec 6.5): last time's working sets, each copied into the
 * results with one tap (a new set with the target's values; the target stays
 * as it is), or all at once. Shown for sessions started from a template; an
 * exercise without a previous result shows an empty target, not zeros.
 */
function Targets({ session, entry, entryLabel, target, loading }: { session: WorkoutSession; entry: SessionExercise; entryLabel: string; target: ExerciseTarget | undefined; loading: boolean }) {
  const t = useTranslations("workouts.session");
  const timeZone = useUserTimeZone();
  const queue = useMutationQueue();
  const slots = sessionSlots(session.id);
  const sets = target?.sets ?? [];
  const full = entry.sets.length + sets.length > SETS_PER_EXERCISE_MAX;

  const copyAll = () => {
    sets.forEach((set, index) => {
      const slot = slots.copySet(entry.id, index);
      // A copy already on its way is not sent twice.
      if (queue.jobs().some((job) => job.slot === slot && (job.status === "queued" || job.status === "sending"))) return;
      queue.enqueue(
        slot,
        { method: "POST", path: setsPath(session.id, entry.id), body: copyBody(set, entry.recordMode) },
        { label: t("targets.copyLabel", { exercise: entryLabel, number: index + 1 }), invalidates: SESSION_INVALIDATES, href: `${window.location.pathname}${window.location.search}` },
      );
    });
  };

  return (
    <section className="wk-targets" aria-label={t("targets.title", { exercise: entryLabel })}>
      <div className="wk-targets__head">
        <h4 className="wk-subtitle">
          {entry.recordMode === "cardio" ? t("cardio.targetsHeading") : t("targets.heading")}
          {target?.source ? <span className="wk-targets__source">{t("targets.source", { date: formatDay(toLocalDate(new Date(target.source.startedAt), timeZone)) })}</span> : null}
        </h4>
        {sets.length > 1 ? (
          <Button variant="secondary" aria-label={t("targets.copyAll", { exercise: entryLabel })} disabled={full} onClick={copyAll}>
            {t("targets.copyAllShort")}
          </Button>
        ) : null}
      </div>
      {loading ? (
        <p className="wk-muted">{t("targets.loading")}</p>
      ) : sets.length === 0 ? (
        <p className="wk-muted">{target ? t("targets.none") : t("targets.unavailable")}</p>
      ) : (
        <ol className="wk-target-list">
          {sets.map((set, index) => (
            <TargetRow key={index} session={session} entry={entry} entryLabel={entryLabel} target={set} index={index} />
          ))}
        </ol>
      )}
    </section>
  );
}

export type ExerciseCardProps = {
  session: WorkoutSession;
  entry: SessionExercise;
  index: number;
  /** Targets are shown for a session started from a template (B-013). */
  showTargets: boolean;
  target: ExerciseTarget | undefined;
  targetsLoading: boolean;
  onMove: (entryId: string, delta: -1 | 1) => void;
  moving: boolean;
  /** Added or removed by the user in this tab (DESIGN.md Motion, `useListPresence`). */
  entered?: boolean;
  leaving?: boolean;
};

const setKey = (set: WorkoutSet) => set.id;

/**
 * One exercise of the session: its targets, its result sets (add, edit, move,
 * delete) and its own move and delete. A set order sends every id of the
 * exercise, so it waits while an add or delete of its sets may still reach
 * the server (lessons: a reorder sends the whole list).
 */
export function ExerciseCard({ session, entry, index, showTargets, target, targetsLoading, onMove, moving, entered, leaving }: ExerciseCardProps) {
  const t = useTranslations("workouts.session");
  const queryClient = useQueryClient();
  const slots = sessionSlots(session.id);
  const label = entry.name;
  const putSet = usePutSet(session.id);
  const [focusSet, setFocusSet] = useState<string | null>(null);
  // The equipment is the catalog row's (archived included); the hint waits for the catalog.
  const catalog = useExerciseCatalog();
  const equipment = catalog.data?.find((exercise) => exercise.id === entry.exerciseId)?.equipment ?? null;
  const guidance = inputGuidance(entry, equipment);

  const latest = useRef(entry);
  useEffect(() => {
    latest.current = entry;
  });
  // A cardio entry is one "記録" (entry), not a set (spec 6.2): the same actions in its words.
  const cardio = entry.recordMode === "cardio";
  const words = {
    empty: cardio ? t("cardio.empty") : t("sets.empty"),
    addShort: cardio ? t("cardio.addShort") : t("sets.addShort"),
    add: cardio ? t("cardio.add", { exercise: label }) : t("sets.add", { exercise: label }),
    addLabel: cardio ? t("cardio.addLabel", { exercise: label }) : t("sets.addLabel", { exercise: label }),
    orderLabel: cardio ? t("cardio.orderLabel", { exercise: label }) : t("sets.orderLabel", { exercise: label }),
    orderChanged: cardio ? t("cardio.orderChanged") : t("sets.orderChanged"),
    limit: cardio ? t("cardio.limit", { max: SETS_PER_EXERCISE_MAX }) : t("sets.limit", { max: SETS_PER_EXERCISE_MAX }),
    deleteBody: cardio ? t("cardio.deleteExerciseBody", { count: entry.sets.length }) : t("exercise.deleteBody", { count: entry.sets.length }),
  };

  const add = useSaveAction({
    slot: slots.addSet(entry.id),
    label: words.addLabel,
    request: { method: "POST", path: setsPath(session.id, entry.id), body: {} },
    invalidates: SESSION_INVALIDATES,
    onSaved: (data) => {
      putSet(entry.id, data as WorkoutSet);
      setFocusSet((data as WorkoutSet).id);
    },
  });

  const nextOrder = useRef<string[]>([]);
  const order = useSaveAction({
    slot: slots.setOrder(entry.id),
    label: words.orderLabel,
    request: () => ({ method: "PATCH", path: entryPath(session.id, entry.id), body: { version: latest.current.version, setOrder: nextOrder.current } }),
    invalidates: SESSION_INVALIDATES,
    onSaved: (data) =>
      queryClient.setQueryData<WorkoutSession | null>(sessionKey(session.id), (current) =>
        current ? { ...current, exercises: current.exercises.map((candidate) => (candidate.id === entry.id ? (data as SessionExercise) : candidate)) } : current,
      ),
  });
  const entryJobs = useJobs(slots.entry(entry.id));
  const setsChanging = entryJobs.some((job) => isUnsettled(job) && (job.slot.startsWith(slots.newSetPrefix(entry.id)) || job.slot.endsWith(":delete")));
  const ordering = order.state === "saving" || order.state === "retrying" || setsChanging;
  const onMoveSet = (setId: string, delta: -1 | 1) => {
    const ids = moveId(
      entry.sets.map((set) => set.id),
      setId,
      delta,
    );
    if (!ids) return;
    nextOrder.current = ids;
    order.run();
  };
  // Refused (a set was added or removed elsewhere): show the latest list; the page error says why.
  useEffect(() => {
    if (order.pageError !== null) void queryClient.invalidateQueries({ queryKey: sessionKey(session.id) });
  }, [order.pageError, queryClient, session.id]);

  const remove = useSaveAction({
    slot: slots.removeEntry(entry.id),
    label: t("exercise.removeLabel", { exercise: label }),
    request: () => ({ method: "DELETE", path: entryPath(session.id, entry.id), body: { version: latest.current.version } }),
    confirm: true,
    invalidates: EXERCISES_INVALIDATES,
    // Dropped from the cached session as soon as the server has deleted it, without waiting for the re-read: until
    // then its card would stay a normal one whose sets could still be edited, for an exercise that no longer
    // exists (FIX-32, as useDropSet for a set, FIX-31). The list keeps it on screen, inert, for its exit.
    onSaved: () =>
      queryClient.setQueryData<WorkoutSession | null>(sessionKey(session.id), (current) =>
        current ? { ...current, exercises: current.exercises.filter((candidate) => candidate.id !== entry.id) } : current,
      ),
  });

  // A set the user adds or copies enters; one they delete fades out, then leaves (DESIGN.md Motion, M6).
  const sets = useListPresence(entry.sets, setKey);
  useQueueSuccess((job, data) => {
    if (job.slot.startsWith(slots.newSetPrefix(entry.id))) return sets.markAdded((data as WorkoutSet).id);
    const removed = slots.removedSetOf(entry.id, job.slot);
    if (removed) sets.markRemoved(removed);
  });

  const full = entry.sets.length >= SETS_PER_EXERCISE_MAX;
  const headingId = `wk-entry-${entry.id}`;

  return (
    <ListItem className="wk-entry" entered={entered} leaving={leaving}>
      <article className="ui-card wk-entry__card" aria-labelledby={headingId}>
        <div className="wk-entry__head">
          <div>
            <h3 className="wk-entry__title" id={headingId}>
              {label}
            </h3>
            <span className="ui-badges">
              {entry.recordMode === "bodyweight" ? <Badge>{t("exercise.bodyweight")}</Badge> : null}
              {cardio ? <Badge>{t("cardio.badge")}</Badge> : null}
              {entry.sideMultiplier === 2 ? <Badge>{t("exercise.perSide")}</Badge> : null}
            </span>
          </div>
          <div className="wk-entry__tools">
            <Button variant="ghost" className="wk-icon-button" aria-label={t("exercise.moveUp", { exercise: label })} disabled={index === 0 || moving} onClick={() => onMove(entry.id, -1)}>
              <span aria-hidden="true">↑</span>
            </Button>
            <Button
              variant="ghost"
              className="wk-icon-button"
              aria-label={t("exercise.moveDown", { exercise: label })}
              disabled={index === session.exercises.length - 1 || moving}
              onClick={() => onMove(entry.id, 1)}
            >
              <span aria-hidden="true">↓</span>
            </Button>
            <Button variant="ghost" aria-label={t("exercise.remove", { exercise: label })} busy={remove.state === "saving" || remove.state === "retrying"} onClick={remove.run}>
              {t("exercise.removeShort")}
            </Button>
          </div>
        </div>
        {remove.state !== "idle" && remove.state !== "saved" && remove.state !== "confirming" && remove.pageError === null ? (
          <SaveStatus state={remove.state} label={t("exercise.removeLabel", { exercise: label })} reason={remove.reason} onRetry={remove.retry} onDiscard={remove.discard} />
        ) : null}
        {remove.conflict ? (
          <ConflictNotice
            label={t("exercise.removeLabel", { exercise: label })}
            latest={t("exercise.changedElsewhere")}
            mine={t("exercise.mineDelete")}
            onUseLatest={remove.conflict.useLatest}
            onKeepMine={remove.conflict.keepMine ?? undefined}
          />
        ) : null}

        {showTargets ? <Targets session={session} entry={entry} entryLabel={label} target={target} loading={targetsLoading} /> : null}

        <section className="wk-results" aria-label={t("sets.title", { exercise: label })}>
          <h4 className="wk-subtitle">{t("sets.heading")}</h4>
          {guidance.map((hint) => (
            <p key={hint} className="ui-field__hint wk-results__guide">
              {t(`sets.${hint}`)}
            </p>
          ))}
          {sets.rows.length === 0 ? (
            <p className="wk-muted">{showTargets && (target?.sets.length ?? 0) > 0 ? t("sets.emptyWithTarget") : words.empty}</p>
          ) : (
            <ol className="wk-set-list" aria-label={t("sets.title", { exercise: label })}>
              {sets.rows.map(({ key, item: set, index: setIndex, entered: setEntered, leaving: setLeaving }) => (
                <SetRow
                  key={key}
                  session={session}
                  entry={entry}
                  entryLabel={label}
                  set={set}
                  index={setIndex}
                  onMove={onMoveSet}
                  moving={ordering}
                  autoFocus={focusSet === set.id}
                  entered={setEntered}
                  leaving={setLeaving}
                />
              ))}
            </ol>
          )}
          {setsChanging && entry.sets.length > 1 ? <p className="ui-field__hint">{t("sets.waitPending")}</p> : null}
          {order.state !== "idle" && order.state !== "saved" && order.pageError === null ? (
            <SaveStatus state={order.state} label={words.orderLabel} reason={order.reason} onRetry={order.retry} onDiscard={order.discard} />
          ) : null}
          {order.conflict ? (
            <ConflictNotice
              label={words.orderLabel}
              latest={words.orderChanged}
              mine={t("sets.orderMine")}
              onUseLatest={order.conflict.useLatest}
              onKeepMine={order.conflict.keepMine ?? undefined}
            />
          ) : null}
          <div className="wk-results__add">
            <Button variant="secondary" aria-label={words.add} disabled={full} busy={add.state === "saving" || add.state === "retrying"} onClick={add.run}>
              <span aria-hidden="true">+</span> {words.addShort}
            </Button>
            {full ? <p className="ui-field__hint">{words.limit}</p> : null}
            {add.state !== "idle" && add.pageError === null ? <SaveStatus state={add.state} label={words.addLabel} reason={add.reason} onRetry={add.retry} onDiscard={add.discard} /> : null}
          </div>
        </section>

        <ConfirmDialog
          open={remove.confirming}
          title={t("exercise.deleteTitle", { exercise: label })}
          description={words.deleteBody}
          confirmLabel={t("exercise.deleteConfirm")}
          onConfirm={remove.confirm}
          onCancel={remove.cancel}
        />
      </article>
    </ListItem>
  );
}
