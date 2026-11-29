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
export const sessionSlots = (sessionId: string) => {
  const prefix = `workout-session:${sessionId}:`;
  const entry = (entryId: string) => `${prefix}exercise:${entryId}:`;
  return {
    prefix,
    name: `${prefix}name`,
    note: `${prefix}note`,
    complete: `${prefix}complete`,
    remove: `${prefix}delete`,
    exerciseOrder: `${prefix}exercise-order`,
    addExercise: (exerciseId: string) => `${prefix}exercises:add:${exerciseId}`,
    addExercisePrefix: `${prefix}exercises:add:`,
    entry,
    removeEntry: (entryId: string) => `${entry(entryId)}delete`,
    setOrder: (entryId: string) => `${entry(entryId)}set-order`,
    /** Creates of sets (add and copies) share this prefix. */
    newSetPrefix: (entryId: string) => `${entry(entryId)}sets:`,
    addSet: (entryId: string) => `${entry(entryId)}sets:add`,
    copySet: (entryId: string, index: number) => `${entry(entryId)}sets:copy:${index}`,
    set: (entryId: string, setId: string) => `${entry(entryId)}set:${setId}:`,
  };
};
