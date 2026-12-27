"use client";

import { useEffect, useRef } from "react";

import type { QueueJob } from "./mutation-queue";
import { useMutationQueue } from "./provider";

/**
 * Calls `listener` with each change of the save queue the server accepted (its job and answer), for as
 * long as the calling part is mounted: what a screen does once the user's own change has landed (a
 * list marking the row they added or removed, DESIGN.md Motion).
 */
export function useQueueSuccess(listener: (job: QueueJob, data: unknown) => void): void {
  const queue = useMutationQueue();
  const latest = useRef(listener);
  useEffect(() => {
    latest.current = listener;
  });
  useEffect(() => queue.onSuccess((job, data) => latest.current(job, data)), [queue]);
}
