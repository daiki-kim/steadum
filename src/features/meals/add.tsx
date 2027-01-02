"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { useMutationQueue } from "@/client/provider";
import { useSaveField } from "@/client/use-save-field";
import type { QueueSnapshot } from "@/client/mutation-queue";
import type { FoodBaseUnit } from "@/shared/foods";
import { MEALS, type FoodEntry, type Meal } from "@/shared/nutrition";
import { Dialog, ListRow, Loading, SegmentedControl, useToast } from "@/ui";
import { SaveStatus } from "@/ui/save";

import { FoodPicker, foodName, newFoodHref, useFood, type Food } from "../foods";
import { ENTRIES_API, ENTRY_INVALIDATES } from "./queries";

/**
 * What an add holds in the save queue: the request's values plus what the screen shows while it is unsent.
 * `servingId` is the candidate the amount came from; `portionEstimate` that it is an estimated portion's
 * grams, shown with 約 while unsent (FOOD-14; the server decides the saved mark).
 */
export type AddDraft = {
  foodId: string;
  name: string;
  nameEn: string | null;
  unit: FoodBaseUnit;
  quantity: number;
  meal: Meal;
  localDate: string;
  servingId?: string;
  portionEstimate?: boolean;
};

/** `POST /api/v1/food-entries` for an add. */
function addBody(draft: AddDraft) {
  const body = { foodId: draft.foodId, localDate: draft.localDate, meal: draft.meal, quantity: draft.quantity };
  return draft.servingId === undefined ? body : { ...body, servingId: draft.servingId };
}

/** Each add gets its own slot, so two foods added offline to the same meal stay two records (not a restated POST). */
export const ADD_SLOT_PREFIX = "meals:add:";
export const newAddSlot = () => `${ADD_SLOT_PREFIX}${crypto.randomUUID()}`;

/** The save state of one add (its slot in the queue): state, field error, retry and discard. */
function useAddField(slot: string, label: string) {
  const t = useTranslations("meals");
  const tFoods = useTranslations("foods");
  return useSaveField<AddDraft | null>({
    slot,
    label,
    value: null,
    // Never sent from here (the dialog queues each add itself); this only reads and resends the slot's job.
    validate: (draft) => (draft === null ? tFoods("form.errors.amount.required") : null),
    toRequest: (draft) => ({ method: "POST", path: ENTRIES_API, body: addBody(draft!) }),
    fieldError: (fields) => (fields.localDate ? t("edit.errors.dateFuture") : t("edit.errors.server")),
    invalidates: ENTRY_INVALIDATES,
  });
}

/** Whether two adds are the same input (resending it must not make a second record). */
const sameAdd = (a: unknown, b: AddDraft) => JSON.stringify(a) === JSON.stringify(b);

/** The food to start on (just created from this dialog, UX-3): read from the cache the create filled; not found → the search. */
function InitialFood({ id, children }: { id: string; children: (food: Food | undefined) => ReactNode }) {
  const food = useFood(id);
  if (food.isPending) return <Loading />;
  return <>{children(food.data ?? undefined)}</>;
}

/**
 * "Add food" (spec 7.3, 7.4): the slot, then FoodPicker (search, candidate
 * or g/ml, the seven nutrients scaled to it). Each confirm is logged under a
 * new save slot, so picking another food after a failed add adds it instead
 * of restating (and silently replacing) the first one; confirming the same
 * input again resends the failed one under its key. The dialog closes once
 * the server has the latest add. Adds that could not be sent stay listed
 * under their meal with retry and discard.
 */
export function AddDialog({
  date: openedOn,
  dateText,
  initialMeal,
  initialFoodId,
  onClose,
  onSlotChange,
  open = true,
  onExited,
}: {
  date: string;
  dateText: string;
  initialMeal: Meal;
  /** Open on the amount step of this food (back from creating it, UX-3). */
  initialFoodId?: string;
  onClose: () => void;
  onSlotChange: (slot: string | null) => void;
  /** False while it leaves (`useDialogPresence`): the dialog runs its exit, then calls `onExited`. */
  open?: boolean;
  onExited?: () => void;
}) {
  const t = useTranslations("meals");
  const locale = useLocale();
  const toast = useToast();
  const queue = useMutationQueue();
  const [meal, setMeal] = useState<Meal>(initialMeal);
  // Fixed when the dialog opens: crossing midnight while it is open must not move the record (or make the same input look new).
  const [date] = useState(openedOn);
  const [slot, setSlot] = useState<string | null>(null);
  // Set before the request is queued, so a reply that comes back at once is still recognised.
  const slotRef = useRef<string | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  const label = t("add.labelPending", { meal: t(`meal.${meal}`) });
  // Reopened after creating a food (UX-3), no button opened it: focus goes back to the "Add to {meal}" it started from.
  const [resumedFrom] = useState(() => ({
    get current() {
      return document.querySelector<HTMLElement>(`[data-meal="${initialMeal}"] .ml-meal__add:not(.ml-meal__add--menu)`);
    },
  }));

  useEffect(
    () =>
      queue.onSuccess((job, data) => {
        if (job.slot !== slotRef.current) return;
        const saved = data as FoodEntry;
        toast.show(t("add.done", { name: foodName(saved, locale), meal: t(`meal.${saved.meal}`) }));
        onCloseRef.current();
      }),
    [queue, toast, t, locale],
  );

  const add = (draft: AddDraft) => {
    const current = slotRef.current;
    const previous = current ? queue.jobs().find((job) => job.slot === current) : undefined;
    if (current && previous && sameAdd(previous.draft, draft)) {
      // The same input again: an add whose outcome is unknown is resent under its key (never a second record) ...
      if (previous.status === "failed" || previous.status === "queued" || previous.status === "sending") {
        queue.retry(current, { confirmedStale: true });
        return;
      }
      // ... and one the server refused (not applied) is replaced by the new attempt rather than left behind.
      queue.discard(current);
    }
    const next = newAddSlot();
    slotRef.current = next;
    setSlot(next);
    onSlotChange(next);
    queue.enqueue(
      next,
      { method: "POST", path: ENTRIES_API, body: addBody(draft) },
      { draft, label: t("add.label", { meal: t(`meal.${draft.meal}`), name: foodName(draft, locale) }), invalidates: ENTRY_INVALIDATES, href: `${window.location.pathname}${window.location.search}` },
    );
  };

  const field = useAddField(slot ?? `${ADD_SLOT_PREFIX}none`, label);
  const busy = slot !== null && (field.state === "saving" || field.state === "retrying");
  const picker = (initialFood: Food | undefined) => (
    <FoodPicker
      pickLabel={t("add.save", { meal: t(`meal.${meal}`) })}
      busy={busy}
      initialFood={initialFood}
      onPick={({ food, quantity, servingId }) =>
        add({
          foodId: food.id,
          name: food.name,
          nameEn: food.nameEn,
          unit: food.baseUnit,
          quantity,
          meal,
          localDate: date,
          ...(servingId === undefined ? {} : { servingId, portionEstimate: food.servings.some((serving) => serving.id === servingId && serving.provenance === "estimate") }),
        })
      }
      // Nothing found: create it, with the search text as its name, then come back to this day and meal (UX-3).
      emptyAction={(query) => ({ label: t("add.createFood"), href: newFoodHref({ name: query, returnTo: { date, meal } }) })}
    />
  );
  return (
    <Dialog open={open} onExited={onExited} onClose={onClose} title={t("add.title")} className="ml-dialog" returnFocusTo={initialFoodId ? resumedFrom : undefined}>
      <div className="ml-add">
        <p className="ml-add__date">{t("add.date", { date: dateText })}</p>
        <SegmentedControl label={t("add.meal")} options={MEALS.map((value) => ({ value, label: t(`meal.${value}`) }))} value={meal} onChange={setMeal} />
        {initialFoodId ? <InitialFood id={initialFoodId}>{picker}</InitialFood> : picker(undefined)}
        {slot !== null && field.error ? <p className="ui-field__error">{field.error}</p> : null}
        <SaveStatus state={slot === null ? "idle" : field.state} label={label} reason={field.reason} onRetry={field.retry} onDiscard={field.discard} />
        {slot !== null && field.state === "networkError" && field.reason !== "refused" ? <p className="ui-field__hint">{t("add.retryHint")}</p> : null}
      </div>
    </Dialog>
  );
}

const EMPTY: QueueSnapshot = { jobs: [], saved: {} };

/** Adds to `date` the server has not acknowledged yet (offline, refused...), by slot, except the one open in the dialog. */
export function usePendingAdds(date: string, openSlot: string | null): { slot: string; draft: AddDraft }[] {
  const queue = useMutationQueue();
  const snapshot = useSyncExternalStore(queue.subscribe, () => queue.snapshot(), () => EMPTY);
  return useMemo(() => {
    const seen = new Map<string, AddDraft>();
    for (const job of snapshot.jobs) {
      const draft = job.draft as AddDraft | null | undefined;
      if (!job.slot.startsWith(ADD_SLOT_PREFIX) || job.slot === openSlot || !draft || draft.localDate !== date) continue;
      seen.set(job.slot, draft);
    }
    return [...seen].map(([slot, draft]) => ({ slot, draft }));
  }, [snapshot, date, openSlot]);
}

/** Unsent adds made for other days (e.g. before midnight), so they can be retried or discarded from this screen too. */
export function useOtherDayPendingAdds(date: string, openSlot: string | null): { slot: string; draft: AddDraft }[] {
  const queue = useMutationQueue();
  const snapshot = useSyncExternalStore(queue.subscribe, () => queue.snapshot(), () => EMPTY);
  return useMemo(() => {
    const seen = new Map<string, AddDraft>();
    for (const job of snapshot.jobs) {
      const draft = job.draft as AddDraft | null | undefined;
      if (!job.slot.startsWith(ADD_SLOT_PREFIX) || job.slot === openSlot || !draft || draft.localDate === date) continue;
      seen.set(job.slot, draft);
    }
    return [...seen].map(([slot, draft]) => ({ slot, draft }));
  }, [snapshot, date, openSlot]);
}

/** An add waiting under its meal: what it is, its state, retry or discard (never a dead end). */
export function PendingAddRow({ slot, draft }: { slot: string; draft: AddDraft }) {
  const t = useTranslations("meals");
  const tFoods = useTranslations("foods");
  const tPortion = useTranslations("foodPortion");
  const locale = useLocale();
  const name = foodName(draft, locale);
  const label = t("add.label", { meal: t(`meal.${draft.meal}`), name });
  const pending = { name, quantity: new Intl.NumberFormat(locale === "en" ? "en-US" : "ja-JP", { maximumFractionDigits: 3 }).format(draft.quantity), unit: tFoods(`unit.${draft.unit}`) };
  const field = useAddField(slot, label);
  return (
    <ListRow
      tone="pending"
      data-pending-add={slot}
      title={draft.portionEstimate ? tPortion("pending", pending) : t("add.pending", pending)}
      status={
        <>
          <SaveStatus state={field.state} label={label} reason={field.reason} onRetry={field.retry} onDiscard={field.discard} />
          {field.state === "validationError" || field.state === "conflict" ? (
            <p className="ui-field__error">
              {field.error}{" "}
              <button type="button" className="ui-save-status__action" aria-label={t("add.discard") + " " + label} onClick={field.discard}>
                {t("add.discard")}
              </button>
            </p>
          ) : null}
        </>
      }
    />
  );
}
