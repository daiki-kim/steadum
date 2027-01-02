"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ChangeEvent, type ReactNode } from "react";

import { useMutationQueue } from "@/client/provider";
import { firstOfKindOf, handSessionArrival } from "@/client/arrival-mark";
import { useQueueSuccess } from "@/client/use-queue-success";
import { useRefusedChanges, useSaveAction, useSaveField } from "@/client/use-save-field";
import { ExercisePicker, NEW_EXERCISE_HREF, type Exercise } from "@/features/exercises";
import { clockText, useDurationText } from "@/features/workouts/history";
import { formatDayWithWeekday, localDateTimeToInstant, toLocalDate } from "@/shared/time";
import { FUTURE_TIME_MESSAGE } from "@/shared/workouts";
import { ActionBar, ActionBarState, BackLink, Button, Card, Dialog, EmptyState, FrameNotices, Notice, NumberField, ResourceView, TextField, useListPresence, useToast } from "@/ui";
import { ConfirmDialog, ConflictNotice, PageError, SaveStatus } from "@/ui/save";

import { ExerciseCard } from "./exercise-card";
import { FieldStore, FieldStoreContext, useGateField } from "./gate";
import { isUnsettled, sessionSlots, useJobs } from "./jobs";
import { useCountRows } from "./counts";
import {
  completionGate,
  enteredDuration,
  isCardioOnly,
  minutesText,
  moveId,
  parseDurationMinutes,
  parseStart,
  recordedCounts,
  recordedWorkingSets,
  recordKind,
  SESSION_EXERCISES_MAX,
  SESSION_NAME_MAX,
  SESSION_NOTE_MAX,
  sessionDuration,
  sessionStats,
  startDraftOf,
  type SessionExercise,
  type StartDraft,
  type WorkoutSession,
} from "./model";
import { EXERCISES_INVALIDATES, SESSION_DELETE_INVALIDATES, SESSION_INVALIDATES, sessionKey, sessionPath, useSession, useTargets } from "./queries";
import { WORKOUTS_HREF, workoutDayHref } from "./routes";
import { useUserTimeZone } from "./time";

import "./session.css";

/** How long typing in the name or the note rests before it is saved. */
const TEXT_AUTOSAVE_MS = 800;

/** Changes of this session the server refused for a reason no input can show (404, 403...), once at the top (spec 13). */
function RefusedChanges({ prefix, sessionId }: { prefix: string; sessionId: string }) {
  const refused = useRefusedChanges(prefix);
  const queryClient = useQueryClient();
  // A refused change (deleted or changed elsewhere): show the latest session so the same failure is not repeated.
  const count = refused.length;
  useEffect(() => {
    if (count > 0) void queryClient.invalidateQueries({ queryKey: sessionKey(sessionId) });
  }, [count, queryClient, sessionId]);
  return (
    <>
      {refused.map((change) => (
        <PageError key={change.slot} kind={change.kind} onDismiss={change.discard} />
      ))}
    </>
  );
}

const entryKey = (entry: SessionExercise) => entry.id;

/** Exercises chosen while offline (or still on their way): shown until the server has them, with retry and discard. */
function PendingExercise({ slot, label }: { slot: string; label: string }) {
  const action = useSaveAction({ slot, label, request: { method: "POST", path: "" } });
  if (action.state === "idle" || action.state === "saved" || action.pageError !== null) return null;
  return (
    <li className="wk-pending">
      <span>{label}</span>
      <SaveStatus state={action.state} label={label} reason={action.reason} onRetry={action.retry} onDiscard={action.discard} />
    </li>
  );
}

function SessionInfo({ session }: { session: WorkoutSession }) {
  const t = useTranslations("workouts.session");
  const slots = sessionSlots(session.id);
  const noteId = useId();
  const latest = useRef(session);
  useEffect(() => {
    latest.current = session;
  });
  const patch = (values: Record<string, unknown>) => ({ method: "PATCH" as const, path: sessionPath(session.id), body: { version: latest.current.version, ...values } });
  const name = useSaveField<string>({
    slot: slots.name,
    label: t("info.name"),
    value: session.name,
    autosaveMs: TEXT_AUTOSAVE_MS,
    validate: (draft) => (draft.trim().length > SESSION_NAME_MAX ? t("errors.nameMax", { max: SESSION_NAME_MAX }) : null),
    toRequest: (draft) => patch({ name: draft.trim() }),
    fromCurrent: (current) => (current as WorkoutSession).name,
    fieldError: () => t("errors.server"),
    invalidates: SESSION_INVALIDATES,
  });
  const note = useSaveField<string>({
    slot: slots.note,
    label: t("info.note"),
    value: session.note,
    autosaveMs: TEXT_AUTOSAVE_MS,
    validate: (draft) => (draft.length > SESSION_NOTE_MAX ? t("errors.noteMax", { max: SESSION_NOTE_MAX }) : null),
    toRequest: (draft) => patch({ note: draft }),
    fromCurrent: (current) => (current as WorkoutSession).note,
    fieldError: () => t("errors.server"),
    invalidates: SESSION_INVALIDATES,
  });
  useGateField(slots.name, name.state, name.submit);
  useGateField(slots.note, note.state, note.submit);
  return (
    <div className="wk-info">
      <div>
        <TextField label={t("info.name")} placeholder={t("untitled")} value={name.draft} maxLength={SESSION_NAME_MAX} error={name.error ?? undefined} onChange={(event) => name.setDraft(event.target.value)} onBlur={name.submit} />
        <SaveStatus state={name.state} label={t("info.name")} reason={name.reason} onRetry={name.retry} onDiscard={name.discard} />
        {name.conflict ? (
          <ConflictNotice label={t("info.name")} latest={name.conflict.latest || t("untitled")} mine={name.conflict.mine || t("untitled")} onUseLatest={name.conflict.useLatest} onKeepMine={name.conflict.keepMine} />
        ) : null}
      </div>
      <StartField session={session} patch={patch} />
      <DurationField session={session} patch={patch} />
      <div className="ui-field">
        <label className="ui-field__label" htmlFor={noteId}>
          {t("info.note")}
        </label>
        <textarea
          id={noteId}
          className="ui-field__input wk-note-field"
          rows={3}
          value={note.draft}
          aria-invalid={note.error ? true : undefined}
          aria-describedby={note.error ? `${noteId}-error` : undefined}
          onChange={(event) => note.setDraft(event.target.value)}
          onBlur={note.submit}
        />
        {note.error ? (
          <p className="ui-field__error" id={`${noteId}-error`}>
            {note.error}
          </p>
        ) : null}
        <SaveStatus state={note.state} label={t("info.note")} reason={note.reason} onRetry={note.retry} onDiscard={note.discard} />
        {note.conflict ? <ConflictNotice label={t("info.note")} latest={note.conflict.latest || "—"} mine={note.conflict.mine || "—"} onUseLatest={note.conflict.useLatest} onKeepMine={note.conflict.keepMine} /> : null}
      </div>
    </div>
  );
}

type PatchOf = (values: Record<string, unknown>) => { method: "PATCH"; path: string; body: Record<string, unknown> };

/** "! message": a field error with its mark (DESIGN-7: state never by color alone). */
/**
 * 開始 (WK-6, DESIGN-7 2.3): a date and a time input, one value in the user's
 * time-zone setting (never the device's), saved when focus leaves the pair
 * or after the rest the name and note use. Editing sets the seconds to 0.
 */
function StartField({ session, patch }: { session: WorkoutSession; patch: PatchOf }) {
  const t = useTranslations("workouts.session");
  const format = useFormatter();
  const locale = useLocale();
  const timeZone = useUserTimeZone();
  const slots = sessionSlots(session.id);
  const groupId = useId();
  const errorId = `${groupId}-error`;
  const start = useSaveField<StartDraft>({
    slot: slots.startedAt,
    label: t("info.started"),
    value: startDraftOf(session.startedAt, timeZone),
    autosaveMs: TEXT_AUTOSAVE_MS,
    validate: (draft) => {
      const parsed = parseStart(draft, timeZone);
      return parsed.ok ? null : t(`errors.${parsed.problem}`);
    },
    toRequest: (draft) => {
      const parsed = parseStart(draft, timeZone);
      // `validate` ran first: only a valid start is sent.
      return patch({ startedAt: parsed.ok ? parsed.value : session.startedAt });
    },
    fromCurrent: (current) => startDraftOf((current as WorkoutSession).startedAt, timeZone),
    fieldError: (fields) => (fields.startedAt === FUTURE_TIME_MESSAGE ? t("errors.startFuture") : t("errors.server")),
    invalidates: SESSION_INVALIDATES,
  });
  useGateField(slots.startedAt, start.state, start.submit);
  const parsed = start.error ? parseStart(start.draft, timeZone) : null;
  // The parts the error is about (an empty one), else both.
  const invalid = new Set(parsed && !parsed.ok ? parsed.parts : start.error ? ["date", "time"] : []);
  // As the summary's 開始 row: the day with its weekday, then the short time (the conflict notice's two values).
  const startText = (draft: StartDraft) => {
    try {
      return `${formatDayWithWeekday(draft.date, locale)} ${format.dateTime(localDateTimeToInstant(draft.date, draft.time, timeZone), { timeStyle: "short" })}`;
    } catch {
      return `${draft.date} ${draft.time}`.trim() || "—";
    }
  };
  const set = (part: keyof StartDraft) => (event: ChangeEvent<HTMLInputElement>) => start.setDraft({ ...start.draft, [part]: event.target.value });
  return (
    <div className="ui-field">
      <span className="ui-field__label" id={`${groupId}-label`}>
        {t("info.started")}
      </span>
      <div
        className="wk-start-pair"
        role="group"
        aria-labelledby={`${groupId}-label`}
        data-testid="session-start"
        // One value: leaving one input for the other is not leaving the pair.
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) start.submit();
        }}
      >
        <input
          type="date"
          className="ui-field__input wk-start-pair__date"
          aria-label={t("info.startDate")}
          value={start.draft.date}
          aria-invalid={invalid.has("date") ? true : undefined}
          aria-describedby={start.error ? errorId : undefined}
          onChange={set("date")}
        />
        <input
          type="time"
          className="ui-field__input wk-start-pair__time"
          aria-label={t("info.startTime")}
          value={start.draft.time}
          aria-invalid={invalid.has("time") ? true : undefined}
          aria-describedby={start.error ? errorId : undefined}
          onChange={set("time")}
        />
      </div>
      {start.error ? (
        <p className="ui-field__error" id={errorId}>
          {start.error}
        </p>
      ) : null}
      <SaveStatus state={start.state} label={t("info.started")} reason={start.reason} onRetry={start.retry} onDiscard={start.discard} />
      {start.conflict ? (
        <ConflictNotice
          label={t("info.started")}
          latest={start.conflict.latest ? startText(start.conflict.latest) : "—"}
          mine={startText(start.conflict.mine)}
          onUseLatest={start.conflict.useLatest}
          onKeepMine={start.conflict.keepMine}
        />
      ) : null}
    </div>
  );
}

/**
 * 所要時間(分) (WK-6, DESIGN-7 2.3): optional whole minutes 1–1440, autosaved
 * like the name. With nothing entered, a cardio-only session shows its cardio
 * total in the field with the muted 「有酸素の合計」, following the entries;
 * clearing the field and saving goes back to it.
 */
function DurationField({ session, patch }: { session: WorkoutSession; patch: PatchOf }) {
  const t = useTranslations("workouts.session");
  const slots = sessionSlots(session.id);
  const duration = useSaveField<string>({
    slot: slots.duration,
    label: t("info.duration"),
    value: minutesText(enteredDuration(session)),
    autosaveMs: TEXT_AUTOSAVE_MS,
    validate: (draft) => (parseDurationMinutes(draft).ok ? null : t("errors.durationRange")),
    toRequest: (draft) => {
      const parsed = parseDurationMinutes(draft);
      return patch({ durationSeconds: parsed.ok ? parsed.value : null });
    },
    fromCurrent: (current) => minutesText(enteredDuration(current as WorkoutSession)),
    fieldError: () => t("errors.durationRange"),
    invalidates: SESSION_INVALIDATES,
    equals: (a, b) => a.trim() === b.trim(),
  });
  useGateField(slots.duration, duration.state, duration.submit);
  // Typed into since it last showed the cardio total: an emptied field stays empty while it is being edited.
  const [typing, setTyping] = useState(false);
  const shown = sessionDuration(session);
  const fromCardio = duration.draft.trim() === "" && !typing && shown?.source === "cardio";
  return (
    <div>
      <NumberField
        className="wk-duration-field"
        label={t("info.duration")}
        unit={t("info.minutes")}
        inputMode="numeric"
        hint={fromCardio ? t("info.durationFromCardio") : undefined}
        value={fromCardio ? minutesText(shown.seconds) : duration.draft}
        error={duration.error ?? undefined}
        onChange={(event) => {
          setTyping(true);
          duration.setDraft(event.target.value);
        }}
        onBlur={() => {
          duration.submit();
          setTyping(false);
        }}
        data-testid="session-duration"
      />
      <SaveStatus state={duration.state} label={t("info.duration")} reason={duration.reason} onRetry={duration.retry} onDiscard={duration.discard} />
      {duration.conflict ? (
        <ConflictNotice
          label={t("info.duration")}
          latest={duration.conflict.latest || "—"}
          mine={duration.conflict.mine || "—"}
          onUseLatest={duration.conflict.useLatest}
          onKeepMine={duration.conflict.keepMine}
        />
      ) : null}
    </div>
  );
}

function Summary({ session }: { session: WorkoutSession }) {
  const t = useTranslations("workouts.session");
  const format = useFormatter();
  const locale = useLocale();
  const timeZone = useUserTimeZone();
  const stats = sessionStats(session);
  const countRows = useCountRows();
  const duration = useDurationText();
  const cardioOnly = isCardioOnly(session);
  const shownDuration = sessionDuration(session);
  const started = new Date(session.startedAt);
  const items: Array<[string, ReactNode]> = [
    [
      t("summary.started"),
      // Date and time apart, each kept whole: at 390px "Jun 15, / 2026, 6:40 / PM" broke inside both (FIX-7).
      // The day is the owner's, with its weekday (UI-1).
      <time key="started" className="wk-summary__started" dateTime={session.startedAt} data-testid="session-started">
        <span className="wk-summary__part">{formatDayWithWeekday(toLocalDate(started, timeZone), locale)}</span>{" "}
        <span className="wk-summary__part">{format.dateTime(started, { timeStyle: "short" })}</span>
      </time>,
    ],
    // Entered, else a cardio-only session's cardio total; none otherwise (WK-6: never start to completion).
    ...(shownDuration !== null ? ([[t("summary.duration"), duration(shownDuration.seconds)]] as Array<[string, ReactNode]>) : []),
    // Working sets and cardio entries apart: an entry is not a 本番セット in the copy (WK-5).
    ...countRows(session),
    // A session of cardio alone has no volume to show (not "0 kg").
    ...(cardioOnly ? [] : ([[t("summary.volume"), `${format.number(stats.volumeKg)} kg`]] as Array<[string, ReactNode]>)),
    ...(stats.bodyweightReps > 0 ? ([[t("summary.bodyweightReps"), t("summary.reps", { reps: stats.bodyweightReps })]] as Array<[string, ReactNode]>) : []),
    ...(stats.cardioSeconds > 0 ? ([[t("summary.cardioTime"), clockText(stats.cardioSeconds)]] as Array<[string, ReactNode]>) : []),
    ...(stats.cardioDistanceM !== null ? ([[t("summary.cardioDistance"), t("summary.km", { value: format.number(stats.cardioDistanceM / 1000) })]] as Array<[string, ReactNode]>) : []),
  ];
  return (
    <dl className="wk-summary">
      {items.map(([term, value], index) => (
        <div key={term} className={index === 0 ? "wk-summary__start" : undefined /* the start is always first */}>
          <dt>{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The session's body: exercises (add, move, delete), their targets and sets,
 * completion and deletion. Completing is refused while one of its changes
 * waits for the user (spec 6.6, 13); a session without a recorded working set
 * is offered for deletion instead of being completed or kept as history.
 */
function SessionBody({ session }: { session: WorkoutSession }) {
  const t = useTranslations("workouts.session");
  const timeZone = useUserTimeZone();
  const router = useRouter();
  const toast = useToast();
  const queue = useMutationQueue();
  const queryClient = useQueryClient();
  const slots = sessionSlots(session.id);
  const date = toLocalDate(new Date(session.startedAt), timeZone);
  const completed = session.status === "completed";
  const fromTemplate = session.templateId !== null;
  const targets = useTargets(session.id, fromTemplate);
  const [picking, setPicking] = useState(false);
  const [emptyAsk, setEmptyAsk] = useState(false);
  const [blockedAsk, setBlockedAsk] = useState(false);
  const blockedRef = useRef<HTMLDivElement>(null);

  const latest = useRef(session);
  useEffect(() => {
    latest.current = session;
  });

  const jobs = useJobs(slots.prefix);
  const [fieldStore] = useState(() => new FieldStore());
  const fields = useSyncExternalStore(fieldStore.subscribe, fieldStore.list, fieldStore.list);
  const gate = completionGate(jobs, slots.prefix, slots.complete, fields);
  const recorded = recordedWorkingSets(session);
  const [waiting, setWaiting] = useState(false);

  const complete = useSaveAction({
    slot: slots.complete,
    label: t("complete.label"),
    request: () => ({ method: "PATCH", path: sessionPath(session.id), body: { version: latest.current.version, status: "completed" } }),
    invalidates: SESSION_INVALIDATES,
    onSaved: (data) => {
      // The owner's first completed session: the day it opens marks its row (MOTION-3), handed over in memory.
      if (firstOfKindOf(data)) handSessionArrival(session.id);
      toast.show(t("complete.done"));
      router.push(workoutDayHref(date));
    },
  });
  // The server found no recorded working set (the screen's copy was older): ask, as for an empty session.
  const refusedEmpty = jobs.some((job) => job.slot === slots.complete && job.status === "invalid" && job.error?.code === "no_recorded_sets");
  useEffect(() => {
    if (refusedEmpty) void queryClient.invalidateQueries({ queryKey: sessionKey(session.id) });
  }, [refusedEmpty, queryClient, session.id]);
  const emptyOpen = emptyAsk || refusedEmpty;
  const closeEmpty = () => {
    setEmptyAsk(false);
    if (refusedEmpty) complete.discard();
  };

  // A deleted session's own read is not invalidated (it would only be a 404, QA-4); once the
  // screen is left it is dropped from the cache, so Back does not show it for a moment.
  const removedRef = useRef(false);
  const remove = useSaveAction({
    slot: slots.remove,
    label: t("remove.label"),
    request: () => ({ method: "DELETE", path: sessionPath(session.id), body: { version: latest.current.version } }),
    confirm: true,
    invalidates: SESSION_DELETE_INVALIDATES,
    onSaved: () => {
      removedRef.current = true;
      toast.show(t("remove.done"));
      router.push(workoutDayHref(date));
    },
  });

  useEffect(() => {
    const key = sessionKey(session.id);
    return () => {
      if (removedRef.current) queryClient.removeQueries({ queryKey: key, exact: true });
    };
  }, [queryClient, session.id]);
  // A delete refused as changed elsewhere re-reads the session at once, so "delete with this device's version"
  // is chosen seeing the other change (lessons: re-read after a 404/409 refusal).
  const removeConflicted = remove.conflict !== null;
  useEffect(() => {
    if (removeConflicted) void queryClient.invalidateQueries({ queryKey: sessionKey(session.id) });
  }, [removeConflicted, queryClient, session.id]);

  /*
   * Completing is decided right before it is sent (spec 6.6, 13): typing not
   * yet autosaved is saved first, and every earlier change of the session is
   * waited for. Only when none of them was refused, failed or has a field
   * error is the completion sent; otherwise the gate says what to do.
   */
  const stopWaiting = useRef<(() => void) | null>(null);
  const decideRef = useRef<() => void>(() => undefined);
  const decide = (initial = false) => {
    const current = completionGate(
      queue.snapshot().jobs.filter((job) => job.slot.startsWith(slots.prefix)),
      slots.prefix,
      slots.complete,
      fieldStore.list(),
    );
    const finish = () => {
      stopWaiting.current?.();
      stopWaiting.current = null;
      setWaiting(false);
    };
    if (current.blocking > 0) {
      finish();
      setBlockedAsk(true);
      requestAnimationFrame(() => blockedRef.current?.focus());
      return;
    }
    // On the click, typing not yet autosaved is saved at once. Typing while waiting is not cut short:
    // that input is sent by its own autosave (or blur), and completing waits until it has been.
    if (initial) for (const field of current.dirty) field.submit();
    if (current.dirty.length > 0 || current.inFlight > 0) {
      if (!stopWaiting.current) {
        const offQueue = queue.subscribe(() => decideRef.current());
        const offFields = fieldStore.subscribe(() => decideRef.current());
        stopWaiting.current = () => {
          offQueue();
          offFields();
        };
        setWaiting(true);
      }
      return;
    }
    finish();
    // The cache holds every acknowledged change (the screen's props may be a render behind).
    const latestSession = queryClient.getQueryData<WorkoutSession | null>(sessionKey(session.id)) ?? latest.current;
    if (recordedWorkingSets(latestSession) === 0) {
      setEmptyAsk(true);
      return;
    }
    complete.run();
  };
  useEffect(() => {
    decideRef.current = decide;
  });
  useEffect(() => () => stopWaiting.current?.(), []);
  const onComplete = () => {
    if (stopWaiting.current) return;
    setBlockedAsk(false);
    decide(true);
  };
  const retryUnsent = () => {
    for (const slot of new Set(jobs.filter((job) => job.status === "failed").map((job) => job.slot))) queue.retry(slot, { confirmedStale: true });
  };

  const nextOrder = useRef<string[]>([]);
  const order = useSaveAction({
    slot: slots.exerciseOrder,
    label: t("exercise.orderLabel"),
    request: () => ({ method: "PATCH", path: sessionPath(session.id), body: { version: latest.current.version, exerciseOrder: nextOrder.current } }),
    invalidates: EXERCISES_INVALIDATES,
    onSaved: (data) => queryClient.setQueryData(sessionKey(session.id), data),
  });
  const exercisesChanging = jobs.some((job) => isUnsettled(job) && (job.slot.startsWith(slots.addExercisePrefix) || /:exercise:[^:]+:delete$/.test(job.slot)));
  const ordering = order.state === "saving" || order.state === "retrying" || exercisesChanging;
  const onMove = (entryId: string, delta: -1 | 1) => {
    const ids = moveId(
      session.exercises.map((entry) => entry.id),
      entryId,
      delta,
    );
    if (!ids) return;
    nextOrder.current = ids;
    order.run();
  };
  useEffect(() => {
    if (order.pageError !== null) void queryClient.invalidateQueries({ queryKey: sessionKey(session.id) });
  }, [order.pageError, queryClient, session.id]);

  const full = session.exercises.length >= SESSION_EXERCISES_MAX;
  const onPick = (exercise: Exercise) => {
    setPicking(false);
    queue.enqueue(
      slots.addExercise(exercise.id),
      { method: "POST", path: `${sessionPath(session.id)}/exercises`, body: { exerciseId: exercise.id } },
      { label: t("exercise.addLabel", { exercise: exercise.name }), invalidates: EXERCISES_INVALIDATES, href: `${window.location.pathname}${window.location.search}` },
    );
  };
  const pendingAdds = jobs.filter((job) => job.slot.startsWith(slots.addExercisePrefix));
  // An exercise the user adds enters; one they delete fades out, then leaves (DESIGN.md Motion, M6).
  const exercises = useListPresence(session.exercises, entryKey);
  useQueueSuccess((job, data) => {
    if (job.slot.startsWith(slots.addExercisePrefix)) return exercises.markAdded((data as SessionExercise).id);
    const removed = slots.removedEntryOf(job.slot);
    if (removed) exercises.markRemoved(removed);
  });

  const targetOf = (entryId: string) => targets.data?.find((item) => item.sessionExerciseId === entryId);

  return (
    <FieldStoreContext.Provider value={fieldStore}>
      <RefusedChanges prefix={slots.prefix} sessionId={session.id} />
      <div className="wk-session">
        <Summary session={session} />

        <section className="wk-session__exercises" aria-labelledby="wk-exercises-title">
          <h2 className="wk-section-title" id="wk-exercises-title">
            {t("exercise.title")}
          </h2>
          {fromTemplate && targets.isError ? (
            <p className="wk-muted" role="status">
              {t("targets.loadFailed")}{" "}
              <button type="button" className="wk-link-button" onClick={() => void targets.refetch()}>
                {t("targets.reload")}
              </button>
            </p>
          ) : null}
          {exercises.rows.length === 0 ? (
            <EmptyState title={t("exercise.emptyTitle")} headingLevel={3} />
          ) : (
            <ol className="wk-entry-list" aria-label={t("exercise.title")}>
              {exercises.rows.map(({ key, item: entry, index, entered, leaving }) => (
                <ExerciseCard
                  key={key}
                  entered={entered}
                  leaving={leaving}
                  session={session}
                  entry={entry}
                  index={index}
                  showTargets={fromTemplate}
                  target={targetOf(entry.id)}
                  targetsLoading={targets.isPending && fromTemplate}
                  onMove={onMove}
                  moving={ordering}
                />
              ))}
            </ol>
          )}
          {exercisesChanging && session.exercises.length > 1 ? <p className="ui-field__hint">{t("exercise.waitPending")}</p> : null}
          {order.state !== "idle" && order.state !== "saved" && order.pageError === null ? (
            <SaveStatus state={order.state} label={t("exercise.orderLabel")} reason={order.reason} onRetry={order.retry} onDiscard={order.discard} />
          ) : null}
          {order.conflict ? (
            <ConflictNotice label={t("exercise.orderLabel")} latest={t("exercise.orderChanged")} mine={t("exercise.orderMine")} onUseLatest={order.conflict.useLatest} onKeepMine={order.conflict.keepMine ?? undefined} />
          ) : null}
          {pendingAdds.length > 0 ? (
            <ul className="wk-pending-list" aria-label={t("exercise.pendingTitle")}>
              {pendingAdds.map((job) => (
                <PendingExercise key={job.slot} slot={job.slot} label={job.label ?? ""} />
              ))}
            </ul>
          ) : null}
          {full ? <p className="ui-field__hint">{t("exercise.limit", { max: SESSION_EXERCISES_MAX })}</p> : null}
        </section>

        {/* Name and note after the exercises: on a phone the sets come first (DESIGN.md Layout). */}
        <Card title={t("info.title")} region headingLevel={2} className="wk-session__info">
          <SessionInfo session={session} />
        </Card>

        {completed && recorded === 0 ? (
          <Notice
            role="status"
            title={isCardioOnly(session) ? t("emptyCompleted.cardioTitle") : t("emptyCompleted.title")}
            action={
              <Button variant="danger" onClick={remove.run}>
                {t("remove.action")}
              </Button>
            }
          >
            {isCardioOnly(session) ? t("emptyCompleted.cardioBody") : t("emptyCompleted.body")}
          </Notice>
        ) : null}

        {!completed && gate.blocking > 0 ? (
          <Notice
            tone={blockedAsk ? "alert" : undefined}
            role={blockedAsk ? "alert" : "status"}
            tabIndex={-1}
            ref={blockedRef}
            title={t("complete.blockedTitle", { count: gate.blocking })}
            action={
              jobs.some((job) => job.status === "failed") ? (
                <Button variant="secondary" onClick={retryUnsent}>
                  {t("complete.retryUnsent")}
                </Button>
              ) : undefined
            }
          >
            {t("complete.blockedBody")}
          </Notice>
        ) : null}

        <div className="wk-session__danger">
          <Button variant="danger" onClick={remove.run} busy={remove.state === "saving" || remove.state === "retrying"}>
            {completed ? t("remove.action") : t("remove.discardAction")}
          </Button>
          {remove.state !== "idle" && remove.state !== "saved" && remove.state !== "confirming" && remove.pageError === null ? (
            <SaveStatus state={remove.state} label={t("remove.label")} reason={remove.reason} onRetry={remove.retry} onDiscard={remove.discard} />
          ) : null}
          {remove.conflict ? (
            <ConflictNotice label={t("remove.label")} latest={t("remove.changedElsewhere")} mine={t("remove.mine")} onUseLatest={remove.conflict.useLatest} onKeepMine={remove.conflict.keepMine ?? undefined} />
          ) : null}
          {complete.state === "networkError" || complete.state === "retrying" || complete.conflict ? (
            <SaveStatus state={complete.state} label={t("complete.label")} reason={complete.reason} onRetry={complete.retry} onDiscard={complete.discard} />
          ) : null}
          {complete.conflict ? (
            <ConflictNotice label={t("complete.label")} latest={t("complete.changedElsewhere")} mine={t("complete.mine")} onUseLatest={complete.conflict.useLatest} onKeepMine={complete.conflict.keepMine ?? undefined} />
          ) : null}
        </div>

        {/* Mobile: kept just above the bottom navigation (thumb reach). Only buttons and a one-line state. */}
        <ActionBar>
          <Button variant="secondary" disabled={full} onClick={() => setPicking(true)}>
            <span aria-hidden="true">+</span> {t("exercise.add")}
          </Button>
          {completed ? (
            <ActionBarState>{t("complete.completedState")}</ActionBarState>
          ) : (
            <>
              <ActionBarState state={complete.state} aria-hidden="true">
                {gate.blocking > 0
                  ? t("complete.blockedShort", { count: gate.blocking })
                  : waiting
                    ? t("complete.waiting")
                    : complete.state === "idle"
                      ? ""
                      : t(`complete.state.${complete.state}`)}
              </ActionBarState>
              <Button onClick={onComplete} busy={waiting || complete.state === "saving" || complete.state === "retrying"}>
                {t("complete.action")}
              </Button>
            </>
          )}
        </ActionBar>
      </div>

      <Dialog open={picking} onClose={() => setPicking(false)} title={t("exercise.pickerTitle")} className="wk-picker">
        <ExercisePicker
          onSelect={onPick}
          addedIds={session.exercises.map((entry) => entry.exerciseId).filter((id): id is string => id !== null)}
          emptyAction={{ label: t("exercise.createLink"), href: NEW_EXERCISE_HREF }}
        />
      </Dialog>
      <ConfirmDialog
        open={emptyOpen}
        title={!isCardioOnly(session) ? t("emptyAsk.title") : t("emptyAsk.cardioTitle")}
        description={t("emptyAsk.body")}
        confirmLabel={t("emptyAsk.confirm")}
        onConfirm={() => {
          closeEmpty();
          remove.confirm();
        }}
        onCancel={closeEmpty}
      />
      <ConfirmDialog
        open={remove.confirming}
        title={completed ? t("remove.title") : t("remove.discardTitle")}
        description={t(`remove.body.${recordKind(session)}`, recordedCounts(session))}
        confirmLabel={completed ? t("remove.confirm") : t("remove.discardConfirm")}
        onConfirm={remove.confirm}
        onCancel={remove.cancel}
      />
    </FieldStoreContext.Provider>
  );
}

/**
 * `/workouts/sessions/[id]`: a session in progress (record), or a completed
 * one (view, correct, delete). Its own layout (no area nav, UX-1) with the
 * shared read states (`ResourceView`): loading, unavailable (retry), not
 * found (deleted, unknown or someone else's: the same 404, spec 4.2).
 */
export function SessionScreen({ id }: { id: string }) {
  const t = useTranslations("workouts.session");
  const timeZone = useUserTimeZone();
  const query = useSession(id);
  const session = query.data;
  const back = session ? workoutDayHref(toLocalDate(new Date(session.startedAt), timeZone)) : WORKOUTS_HREF;
  return (
    <div className="wk-page">
      <BackLink href={back}>{t("backToDay")}</BackLink>
      <p className="wk-eyebrow">{session ? (session.status === "active" ? t("status.active") : t("status.completed")) : t("eyebrow")}</p>
      <h1 className="ui-page-title wk-title">{session ? session.name || t("untitled") : t("title")}</h1>
      <FrameNotices />
      <ResourceView query={query} notFound={{ title: t("notFoundTitle"), backHref: WORKOUTS_HREF, backLabel: t("backToWorkouts") }}>
        {(session) => <SessionBody session={session} />}
      </ResourceView>
    </div>
  );
}
