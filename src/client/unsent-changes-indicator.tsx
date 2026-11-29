"use client";

import { useMemo, useSyncExternalStore } from "react";

import { UnsentChanges, type UnsentAttention, type UnsentItem } from "@/ui/save/unsent-changes";

import { countsAsUnsent, type MutationQueue, type QueueJob, type QueueSnapshot } from "./mutation-queue";
import { useMutationQueue } from "./provider";
import { deriveSaveState, type SaveState } from "./save-state";

const EMPTY: QueueSnapshot = { jobs: [], saved: {} };

function attentionOf(jobs: readonly QueueJob[], state: SaveState, queue: MutationQueue): UnsentAttention {
  if (jobs.some((job) => job.status === "rejected")) return "refused";
  if (state === "conflict" || state === "validationError") return "choice";
  if (jobs.some((job) => job.status === "failed" && queue.isStale(job))) return "stale";
  return "network";
}

/** Slot states that mean "the server has not taken this, and the user should know". */
const UNSENT = new Set(["networkError", "retrying", "validationError", "conflict"]);

/**
 * The app-wide unsent notice, connected to the queue. Rendered by the `(app)`
 * layout above every screen, so a change that failed on one screen stays
 * visible on all of them (spec 5.2). A first attempt still in flight is not
 * listed: it is only "saving", shown next to its field.
 */
export function UnsentChangesIndicator() {
  const queue = useMutationQueue();
  const snapshot = useSyncExternalStore(
    queue.subscribe,
    () => queue.snapshot(),
    () => EMPTY,
  );
  const items = useMemo(() => {
    const slots = new Map<string, UnsentItem>();
    // A refusal its screen is asking about (QA-6) is that question, not an unsent change.
    const jobs = snapshot.jobs.filter(countsAsUnsent);
    for (const job of jobs) {
      if (slots.has(job.slot)) continue;
      const ofSlot = jobs.filter((other) => other.slot === job.slot);
      const state = deriveSaveState({ jobs: ofSlot });
      if (!UNSENT.has(state)) continue;
      slots.set(job.slot, { slot: job.slot, label: job.label ?? job.slot, state, attention: attentionOf(ofSlot, state, queue), href: ofSlot.at(-1)?.href ?? job.href });
    }
    return [...slots.values()];
  }, [snapshot, queue]);
  return <UnsentChanges items={items} onRetryAll={() => queue.retry()} />;
}
