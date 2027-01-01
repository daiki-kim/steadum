"use client";

import { useMemo, useSyncExternalStore } from "react";

import type { QueueJob, QueueSnapshot } from "@/client/mutation-queue";
import { useMutationQueue } from "@/client/provider";

const EMPTY: QueueSnapshot = { jobs: [], saved: {} };

/** The queue's jobs whose slot starts with `prefix`, re-rendered on every queue change. */
export function useJobs(prefix: string): readonly QueueJob[] {
  const queue = useMutationQueue();
  const snapshot = useSyncExternalStore(
    queue.subscribe,
    () => queue.snapshot(),
    () => EMPTY,
  );
  return useMemo(() => snapshot.jobs.filter((job) => job.slot.startsWith(prefix)), [snapshot, prefix]);
}

/** A change that may still reach the server: queued, sending, or failed and waiting to be resent. */
export const isUnsettled = (job: QueueJob) => job.status === "queued" || job.status === "sending" || job.status === "failed";

/** Slot names. One prefix per session, so its changes can be found (completion gate, page errors). */
export const START_SLOT = "workout-start";
export const DISCARD_ACTIVE_SLOT = "workout-start-discard-active";
/** The id a slot names between `start` and `end` (one id: no `:` in it), or null when the slot is not that kind. */
const idBetween = (slot: string, start: string, end: string): string | null => {
  if (!slot.startsWith(start) || !slot.endsWith(end) || slot.length <= start.length + end.length) return null;
  const id = slot.slice(start.length, -end.length);
  return id.includes(":") ? null : id;
};

export const sessionSlots = (sessionId: string) => {
  const prefix = `workout-session:${sessionId}:`;
  const entry = (entryId: string) => `${prefix}exercise:${entryId}:`;
  const set = (entryId: string, setId: string) => `${entry(entryId)}set:${setId}:`;
  return {
    prefix,
    name: `${prefix}name`,
    note: `${prefix}note`,
    startedAt: `${prefix}started-at`,
    duration: `${prefix}duration`,
    complete: `${prefix}complete`,
    remove: `${prefix}delete`,
    exerciseOrder: `${prefix}exercise-order`,
    addExercise: (exerciseId: string) => `${prefix}exercises:add:${exerciseId}`,
    addExercisePrefix: `${prefix}exercises:add:`,
    entry,
    removeEntry: (entryId: string) => `${entry(entryId)}delete`,
    /** The exercise entry a `removeEntry` slot deletes, or null for any other slot. */
    removedEntryOf: (slot: string) => idBetween(slot, `${prefix}exercise:`, ":delete"),
    setOrder: (entryId: string) => `${entry(entryId)}set-order`,
    /** Creates of sets (add and copies) share this prefix. */
    newSetPrefix: (entryId: string) => `${entry(entryId)}sets:`,
    addSet: (entryId: string) => `${entry(entryId)}sets:add`,
    copySet: (entryId: string, index: number) => `${entry(entryId)}sets:copy:${index}`,
    set,
    removeSet: (entryId: string, setId: string) => `${set(entryId, setId)}delete`,
    /** The set of this entry a `removeSet` slot deletes, or null for any other slot. */
    removedSetOf: (entryId: string, slot: string) => idBetween(slot, `${entry(entryId)}set:`, ":delete"),
  };
};
