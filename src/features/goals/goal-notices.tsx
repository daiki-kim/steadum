"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useSyncExternalStore } from "react";

import { useMutationQueue } from "@/client/provider";
import { useRefusedChanges } from "@/client/use-save-field";
import { PageError } from "@/ui/save";

import { END_GOAL_SLOT_PREFIX } from "./active-goal";
import { NEW_GOAL_SLOT } from "./goal-form";
import { goalsKey } from "./queries";

type Notice = { slot: string; description: string | undefined; kind: Parameters<typeof PageError>[0]["kind"]; discard: () => void };

/**
 * Goal changes the server refused, at the top of the goal screen (spec 13),
 * each with a discard button:
 *
 * - a start refused because a goal became active meanwhile (409
 *   `active_goal_exists`, e.g. from another tab);
 * - an ending refused because the goal was ended or changed meanwhile (409
 *   `version_conflict`) or is gone (404).
 *
 * Either way the screen re-reads the goals, so it shows the goal that is
 * active now (lessons: a refused one-off action refreshes its target). An
 * ending is not offered again on top of the newer version: an ended goal
 * cannot be ended twice.
 */
export function GoalNotices() {
  const t = useTranslations("goals");
  const queue = useMutationQueue();
  const queryClient = useQueryClient();
  const refused = useRefusedChanges("goal-");
  const snapshot = useSyncExternalStore(queue.subscribe, () => queue.snapshot(), () => null);

  const notices = useMemo<Notice[]>(() => {
    const list: Notice[] = refused.map((change) => ({
      slot: change.slot,
      kind: change.kind,
      description: change.slot === NEW_GOAL_SLOT && change.kind === "conflict" ? t("new.activeExists") : undefined,
      discard: change.discard,
    }));
    const seen = new Set(list.map((notice) => notice.slot));
    for (const job of snapshot?.jobs ?? []) {
      if (job.status !== "conflict" || !job.slot.startsWith(END_GOAL_SLOT_PREFIX) || seen.has(job.slot)) continue;
      seen.add(job.slot);
      list.push({ slot: job.slot, kind: "conflict", description: t("active.endConflict"), discard: () => queue.discard(job.slot) });
    }
    return list;
  }, [refused, snapshot, queue, t]);

  const slots = notices.map((notice) => notice.slot).join(" ");
  useEffect(() => {
    if (slots !== "") void queryClient.invalidateQueries({ queryKey: [...goalsKey] });
  }, [slots, queryClient]);

  return (
    <>
      {notices.map((notice) => (
        <PageError key={notice.slot} kind={notice.kind} description={notice.description} onDismiss={notice.discard} />
      ))}
    </>
  );
}
