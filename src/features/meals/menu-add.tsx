"use client";

import { useTranslations } from "next-intl";
import { useMemo, useSyncExternalStore } from "react";

import type { QueueSnapshot } from "@/client/mutation-queue";
import { useMutationQueue } from "@/client/provider";
import { useSaveAction } from "@/client/use-save-field";
import { MENU_EXPAND_SLOT_PREFIX } from "@/features/menus";
import { MEALS, type Meal } from "@/shared/nutrition";
import { ListRow } from "@/ui";
import { SaveStatus } from "@/ui/save";

import "./meals.css";

/** An expansion the server has not acknowledged yet: its slot, the queue's label (adding menu "…"), day and meal. */
export type PendingExpansion = { slot: string; label: string; localDate: string; meal: Meal };

const EMPTY: QueueSnapshot = { jobs: [], saved: {} };

/** Every unsent menu expansion (queued, sending, failed, refused), whichever screen made it. */
export function usePendingExpansions(): PendingExpansion[] {
  const queue = useMutationQueue();
  const snapshot = useSyncExternalStore(queue.subscribe, () => queue.snapshot(), () => EMPTY);
  return useMemo(() => {
    const seen = new Map<string, PendingExpansion>();
    for (const job of snapshot.jobs) {
      if (!job.slot.startsWith(MENU_EXPAND_SLOT_PREFIX)) continue;
      const body = job.request.body as { localDate?: unknown; meal?: unknown } | undefined;
      if (typeof body?.localDate !== "string" || !MEALS.includes(body.meal as Meal)) continue;
      seen.set(job.slot, { slot: job.slot, label: job.label ?? "", localDate: body.localDate, meal: body.meal as Meal });
    }
    return [...seen.values()];
  }, [snapshot]);
}

/** An unsent expansion as a row: what it is, its state, retry (or discard once refused). Never a dead end. */
export function PendingExpansionRow({ expansion }: { expansion: PendingExpansion }) {
  const t = useTranslations("mealMenus");
  // Only reads, retries and discards the slot's job; never sends a new one from here.
  const action = useSaveAction({ slot: expansion.slot, label: expansion.label, request: { method: "POST", path: "/" } });
  return (
    <ListRow
      tone="pending"
      data-pending-expansion={expansion.slot}
      title={t("pending", { label: expansion.label })}
      status={
        <>
          <SaveStatus state={action.state} label={expansion.label} reason={action.reason} onRetry={action.retry} onDiscard={action.discard} />
          {action.state === "validationError" || action.state === "conflict" ? (
            <p className="ui-field__error">
              {t("refused")}{" "}
              <button type="button" className="ui-save-status__action" aria-label={`${t("discard")} ${expansion.label}`} onClick={action.discard}>
                {t("discard")}
              </button>
            </p>
          ) : null}
        </>
      }
    />
  );
}
