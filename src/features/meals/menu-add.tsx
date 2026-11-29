"use client";

import { useTranslations } from "next-intl";
import { useMemo, useState, useSyncExternalStore } from "react";

import type { QueueSnapshot } from "@/client/mutation-queue";
import { useMutationQueue } from "@/client/provider";
import { useSaveAction } from "@/client/use-save-field";
import { MENU_EXPAND_SLOT_PREFIX, MenuAdder } from "@/features/menus";
import { MEALS, type Meal } from "@/shared/nutrition";
import { Dialog } from "@/ui";
import { SaveStatus } from "@/ui/save";

import "./meals.css";

/**
 * "Add from a menu" on the day screen (spec 7.5, 2.2): B-023's `MenuAdder`
 * in a dialog for the shown day, fixed when it opens (crossing midnight while
 * it is open does not move the foods to another day). `initialMeal` is the
 * meal whose "From a menu" opened it; otherwise the adder picks one from the
 * hour. It closes once the server has the foods.
 */
export function MenuAddDialog({ date: openedOn, dateText: openedOnText, initialMeal, onClose }: { date: string; dateText: string; initialMeal?: Meal; onClose: () => void }) {
  const t = useTranslations("menus");
  const tMeals = useTranslations("mealMenus");
  const [{ date, dateText }] = useState({ date: openedOn, dateText: openedOnText });
  return (
    <Dialog open onClose={onClose} title={t("adder.title")} className="ml-dialog">
      <div className="ml-add">
        <p className="ml-add__date">{tMeals("dialog.date", { date: dateText })}</p>
        <MenuAdder date={date} initialMeal={initialMeal} onAdded={onClose} headingLevel={3} />
      </div>
    </Dialog>
  );
}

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
    <li className="ml-entry ml-entry--pending" data-pending-expansion={expansion.slot}>
      <p className="ml-entry__name">{t("pending", { label: expansion.label })}</p>
      <SaveStatus state={action.state} label={expansion.label} reason={action.reason} onRetry={action.retry} onDiscard={action.discard} />
      {action.state === "validationError" || action.state === "conflict" ? (
        <p className="ui-field__error">
          {t("refused")}{" "}
          <button type="button" className="ui-save-status__action" aria-label={`${t("discard")} ${expansion.label}`} onClick={action.discard}>
            {t("discard")}
          </button>
        </p>
      ) : null}
    </li>
  );
}
