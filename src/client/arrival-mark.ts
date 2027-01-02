"use client";

import { useEffect, useState } from "react";

import type { QueueJob } from "./mutation-queue";
import { useMutationQueue } from "./provider";
import { useQueueSuccess } from "./use-queue-success";

/*
 * The first-record mark (MOTION-3, DESIGN.md Motion > Moments E4): a save the server answered with
 * `firstOfKind: true` (the owner's first completed session, food entry or body record) is marked once, right
 * after the save, where it was made. The mark lives in memory only (this module and the marking part's state):
 * never in the address or in storage, so a reload, another tab or a later visit never shows it, and a save that
 * lands after its screen was left (a queued send) shows nothing.
 */

/** Whether a save's answer says it is the owner's first record of its kind (the server computes it in the create). */
export function firstOfKindOf(data: unknown): boolean {
  return typeof data === "object" && data !== null && (data as { firstOfKind?: unknown }).firstOfKind === true;
}

/** The answer without its `firstOfKind` flag: the record as the caches hold it. */
export function withoutFirstOfKind<T extends object>(data: T): Omit<T, "firstOfKind"> {
  const record = { ...data } as Record<string, unknown>;
  delete record.firstOfKind;
  return record as Omit<T, "firstOfKind">;
}

export type ArrivalMarkOptions = {
  /** A later save of the part (`keyOf` not null) that is not the first takes the mark down (a form saving again). */
  clearOnLaterSave?: boolean;
};

/**
 * The key of the record the calling part's user just saved as the first of its kind (by `keyOf`), or null. Only
 * a job queued while the part is mounted counts: a job already in the queue when it mounted was made on another
 * screen (or an earlier mount), even one that shares its slot (a menu add on Meals and on Today, the body form on
 * Today and on the body screen), so its answer marks nothing here. The mark stays for as long as the part does.
 */
export function useArrivalMark(keyOf: (job: QueueJob, data: unknown) => string | null, options: ArrivalMarkOptions = {}): string | null {
  const queue = useMutationQueue();
  // Job ids are never reused: any job not here at the first render was queued while this part was mounted.
  const [before] = useState(() => new Set(queue.jobs().map((job) => job.id)));
  const [mark, setMark] = useState<string | null>(null);
  useQueueSuccess((job, data) => {
    if (before.has(job.id)) return;
    const key = keyOf(job, data);
    if (key === null) return;
    if (firstOfKindOf(data)) setMark(key);
    else if (options.clearOnLaterSave) setMark(null);
  });
  return mark;
}

/**
 * How long a handed session mark waits for the workout day screen to take it: the navigation the completion
 * started, never a later visit.
 */
export const SESSION_ARRIVAL_HOLD_MS = 10_000;

let handed: { id: string; at: number } | null = null;

/** The session screen completed session `id` as the first of its kind and is about to open its day. */
export function handSessionArrival(id: string, now: number = Date.now()): void {
  handed = { id, at: now };
}

/** The session a completion just handed over, if it was handed within SESSION_ARRIVAL_HOLD_MS; read without taking it. */
export function peekSessionArrival(now: number = Date.now()): string | null {
  if (handed === null) return null;
  if (now - handed.at > SESSION_ARRIVAL_HOLD_MS) {
    handed = null;
    return null;
  }
  return handed.id;
}

/** Lets go of the handed mark of session `id` (the day screen took it). */
export function dropSessionArrival(id: string): void {
  if (handed?.id === id) handed = null;
}

/**
 * On the workout day screen: the session whose completion was handed over by the navigation that opened the
 * screen, or null. Taken on the first render and let go of at once, so a remount, Back or a revisit shows nothing.
 */
export function useSessionArrival(): string | null {
  const [id] = useState(() => peekSessionArrival());
  useEffect(() => {
    if (id !== null) dropSessionArrival(id);
  }, [id]);
  return id;
}
