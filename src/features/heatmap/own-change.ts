"use client";

import { partialMatchKey, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import type { MutationQueue, QueueJob } from "@/client/mutation-queue";
import { useMutationQueue } from "@/client/provider";

import { CONTRIBUTIONS_QUERY_KEY } from "./queries";

/**
 * Per queue (one per signed-in tab): the maps read's update count when the user's own save that recounts the maps
 * last landed, or null before any. The next read after it (count + 1) is the one that shows that save.
 */
type OwnSave = { after: number | null };
const owned = new WeakMap<MutationQueue, OwnSave>();

const readCount = (client: QueryClient) => client.getQueryCache().find({ queryKey: CONTRIBUTIONS_QUERY_KEY, exact: true })?.state.dataUpdateCount ?? 0;

/** A save that invalidates the maps read (a workout session or a food entry, spec 11.2–11.3). */
const recountsMaps = (job: QueueJob) => (job.invalidates ?? []).some((key) => partialMatchKey(CONTRIBUTIONS_QUERY_KEY, key));

/**
 * Whether the maps read now on screen is the first one after the user's own save in this tab (spec 11.1-5, M6;
 * GAP-19): only then does today's square fade to its new level. A re-fetch with no save behind it (another
 * device, a new day, a retry) is not. The listener is attached to the app-wide queue the first time a map is
 * shown and stays with that queue, so a save made on another screen (a session completed, a food added) still
 * counts when the user comes back to the kept maps.
 */
export function useOwnChange(): boolean {
  const queue = useMutationQueue();
  const client = useQueryClient();
  useEffect(() => {
    if (owned.has(queue)) return;
    const own: OwnSave = { after: null };
    owned.set(queue, own);
    // Never removed: it lives as long as the queue (the signed-in layout), across screens.
    queue.onSuccess((job) => {
      if (recountsMaps(job)) own.after = readCount(client);
    });
  }, [queue, client]);
  // Read during render from plain module state, not React state: safe because the answer only changes with the
  // contributions read itself (a new dataUpdateCount), and that update is what re-renders the maps. A save success
  // alone changes `after` but not what is shown until its read lands, so no render is missed.
  const after = owned.get(queue)?.after ?? null;
  return after !== null && readCount(client) === after + 1;
}
