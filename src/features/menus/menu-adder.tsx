"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useLocale, useNow, useTimeZone, useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { useMutationQueue } from "@/client/provider";
import { readUnavailable } from "@/client/read-state";
import { useDayText } from "@/client/use-day-text";
import { useOwnerToday } from "@/client/use-owner-today";
import { useSaveAction } from "@/client/use-save-field";
import { foodName } from "@/features/foods/model";
import type { MenuExpansion } from "@/shared/menus";
import { defaultMealFor, ENTRY_QUANTITY_DECIMALS, ENTRY_QUANTITY_MAX, MEALS, type Meal } from "@/shared/nutrition";
import { compareDate } from "@/shared/time";
import { Button, DescribedOnly, EmptyState, List, ListRow, Loading, Notice, NumberField, SegmentedControl, Unavailable, useToast } from "@/ui";
import { PageError, SaveStatus } from "@/ui/save";

import { adjustedItems, expandPath, isAdjusted, menuExpandSlot, type Adjustments, type Menu } from "./model";
import { MenuTotals } from "./parts";
import { expansionInvalidates, MENUS_KEY, useMenus } from "./queries";
import { NEW_MENU_HREF } from "./routes";

import "@/features/foods/foods.css";
import "./menus.css";

export type MenuAdderProps = {
  /** The day the foods are logged to (YYYY-MM-DD). A day after today is refused, so the add button is off. */
  date: string;
  /** Start on the amounts step for this menu (the menu screens' "Add to meals"). */
  initialMenuId?: string;
  /** The slot chosen at first; otherwise one from the hour of the user's day. */
  initialMeal?: Meal;
  /** Called with the created entries once the server has them (e.g. to close the dialog). */
  onAdded?: (expansion: MenuExpansion) => void;
  /** Level of the step headings, under the screen's or dialog's title. */
  headingLevel?: 2 | 3;
};

type UnsentExpansion = { localDate: string; meal: Meal; settled: boolean };

/**
 * The expansion job in `slot` whose outcome is unknown (queued, sending,
 * failed): the server may have it, so only that exact request may go out under
 * its key. `settled` is true once a send has failed (or waits for a retry),
 * not while the first send is on its way. `null` when there is none (a refused
 * job applied nothing and is replaced by the next add).
 */
function useUnsentExpansion(slot: string): UnsentExpansion | null {
  const queue = useMutationQueue();
  const snapshot = useSyncExternalStore(
    queue.subscribe,
    () => queue.snapshot(),
    () => null,
  );
  const job = snapshot?.jobs.find((candidate) => candidate.slot === slot && (candidate.status === "queued" || candidate.status === "sending" || candidate.status === "failed"));
  const body = job?.request.body as { localDate?: unknown; meal?: unknown } | undefined;
  if (!job || typeof body?.localDate !== "string" || !MEALS.includes(body.meal as Meal)) return null;
  const settled = job.status === "failed" || (job.status === "queued" && job.attempts > 0) || (job.status === "sending" && job.attempts > 1);
  return { localDate: body.localDate, meal: body.meal as Meal, settled };
}

/** One menu as a choice: name, foods, and its totals at the default amounts. */
function MenuChoice({ menu, onSelect }: { menu: Menu; onSelect: (menu: Menu) => void }) {
  const t = useTranslations("menus");
  const countId = useId();
  const totalsId = useId();
  // The totals sit next to the button (a <dl> is not phrasing content) and describe it.
  return (
    <ListRow
      title={menu.name}
      meta={<span id={countId}>{t("foodCount", { count: menu.items.length })}</span>}
      onSelect={() => onSelect(menu)}
      targetLabel={t("adder.select", { name: menu.name })}
      targetDescribedBy={`${countId} ${totalsId}`}
      body={
        // No label of its own: as the button's description its values are read, not a name.
        <div id={totalsId}>
          <MenuTotals totals={menu.totals} />
        </div>
      }
    />
  );
}

/** The amounts step: slot, each food's amount (defaults, adjustable), the recalculated totals, and add. */
function MenuAmounts({
  menu,
  date,
  initialMeal,
  onBack,
  onAdded,
  Heading,
}: {
  menu: Menu;
  date: string;
  initialMeal: Meal;
  onBack?: () => void;
  onAdded?: (expansion: MenuExpansion) => void;
  Heading: "h2" | "h3";
}) {
  const t = useTranslations("menus");
  const tUnsent = useTranslations("menuAdder");
  // The meals are named as the Meals screen names them, in the slot choice, the add and the notices (QA-6, FIX-30).
  const tMeals = useTranslations("meals");
  const tAmounts = useTranslations("menuAmounts");
  const tFoods = useTranslations("foods");
  const locale = useLocale();
  // Follows the clock (src/client), so a day that becomes today (past midnight) is no longer refused.
  const today = useOwnerToday();
  const toast = useToast();
  const queryClient = useQueryClient();
  const titleId = useId();
  const [meal, setMeal] = useState<Meal>(initialMeal);
  // Kept across re-reads of the menu (no remount): the slot as chosen, typed amounts by food.
  const [adjustments, setAdjustments] = useState<Adjustments>({});
  const [showErrors, setShowErrors] = useState(false);
  const { errors, totals, body } = adjustedItems(menu, adjustments);
  // While an expansion of this menu may have reached the server (queued, sending, failed), the adder
  // stays on the day that expansion was made for, and once a send has failed it offers only that
  // expansion's retry and discard: anything else (another day, slot or amount) would go out under the
  // same key and be refused, or log the foods a second time (e.g. after midnight, or on another screen).
  const slot = menuExpandSlot(menu.id);
  const unsent = useUnsentExpansion(slot);
  const day = unsent?.localDate ?? date;
  const pinned = unsent !== null && unsent.settled;
  const dateText = useDayText();
  const future = compareDate(day, today) > 0;
  const adjusted = isAdjusted(menu, adjustments);
  const discardHintId = useId();
  const amountsHintId = useId();

  // Pinning removes the add button (and the inputs) the user just pressed: move focus to the notice that says
  // what happened and offers discard, ahead of the retry (lessons: where focus goes after a button disappears). Only when focus was
  // on the adder or lost with the button, never pulled from elsewhere on the page.
  const groupRef = useRef<HTMLDivElement>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const wasPinned = useRef(pinned);
  useEffect(() => {
    const became = pinned && !wasPinned.current;
    wasPinned.current = pinned;
    if (!became) return;
    const focused = document.activeElement;
    if (focused === null || focused === document.body || groupRef.current?.contains(focused)) noticeRef.current?.focus();
  }, [pinned]);

  // The request is built when the action runs, from what is on screen then.
  const latest = useRef({ meal, body, menu, day });
  useEffect(() => {
    latest.current = { meal, body, menu, day };
  });
  const action = useSaveAction({
    slot,
    label: t("adder.saveLabel", { name: menu.name }),
    request: () => ({ method: "POST", path: expandPath(menu.id), body: { localDate: latest.current.day, meal: latest.current.meal, items: latest.current.body ?? [] } }),
    invalidates: expansionInvalidates(day),
    onSaved: (data) => {
      const expansion = data as MenuExpansion;
      toast.show(t("adder.added", { name: latest.current.menu.name, meal: tMeals(`meal.${expansion.meal}`), count: expansion.entries.length }));
      onAdded?.(expansion);
    },
  });

  // Refused (the menu changed or is gone): re-read the menus so the step shows the latest foods (lessons).
  const refused = action.pageError;
  useEffect(() => {
    if (refused) void queryClient.invalidateQueries({ queryKey: MENUS_KEY });
  }, [refused, queryClient]);

  const add = () => {
    if (future || pinned) return;
    if (body === null) {
      setShowErrors(true);
      return;
    }
    action.run();
  };

  return (
    <div ref={groupRef} className="mn-amounts" role="group" aria-labelledby={titleId}>
      <div className="fd-portion__head">
        <div>
          <p className="fd-eyebrow">{t("adder.selected")}</p>
          <Heading className="fd-portion__name" id={titleId}>
            {menu.name}
          </Heading>
          {menu.note ? <p className="fd-meta">{menu.note}</p> : null}
        </div>
        {onBack ? (
          <Button variant="secondary" onClick={onBack}>
            {t("adder.change")}
          </Button>
        ) : null}
      </div>
      {refused ? (
        <PageError kind={refused} description={refused === "conflict" ? t("adder.changed") : refused === "not_found" ? t("adder.gone") : undefined} onDismiss={action.discard} />
      ) : null}
      {pinned ? (
        <Notice
          ref={noticeRef}
          tabIndex={-1}
          role="note"
          action={
            <Button variant="secondary" aria-describedby={discardHintId} onClick={action.discard}>
              {tUnsent("discard")}
            </Button>
          }
        >
          <p>{tUnsent("unsent", { date: dateText(unsent.localDate), meal: tMeals(`meal.${unsent.meal}`), name: menu.name })}</p>
          <p id={discardHintId}>{tUnsent("discardHint")}</p>
        </Notice>
      ) : null}
      <div hidden={pinned} className="mn-amounts__inputs">
        <SegmentedControl label={t("adder.meal")} options={MEALS.map((value) => ({ value, label: tMeals(`meal.${value}`) }))} value={meal} onChange={setMeal} />
        {/* "For this time only" describes the amounts, never a standing line (DESIGN.md Copy, FIX-30). */}
        <fieldset className="fd-fieldset" aria-describedby={amountsHintId}>
          <legend className="ui-field__label">{t("adder.amounts")}</legend>
          <DescribedOnly id={amountsHintId}>{t("adder.amountsHint")}</DescribedOnly>
          <ul className="mn-amount-list">
            {menu.items.map((item) => {
              const unit = tFoods(`unit.${item.unit}`);
              const error = showErrors ? errors[item.id] : undefined;
              return (
                <li key={item.id}>
                  <NumberField
                    // The visible label is the food; the input is named apart from the menu form's on the detail screen (QA-3).
                    // "Cooked white rice, amount this time" / its Japanese equivalent: the separator is the language's (QA-5).
                    label={tAmounts.rich("adderFieldName", { food: foodName(item, locale), sr: (chunks) => <span className="sr-only">{chunks}</span> })}
                    unit={unit}
                    value={adjustments[item.foodId] ?? String(item.quantity)}
                    error={error ? tFoods(`form.errors.amount.${error}`, { max: ENTRY_QUANTITY_MAX, places: ENTRY_QUANTITY_DECIMALS }) : undefined}
                    // The unit next to the input is already part of the description: shown with it, read without it (QA-3).
                    hint={
                      <>
                        <span aria-hidden="true">{t("adder.defaultAmount", { quantity: item.quantity, unit })}</span>
                        <span className="sr-only">{tAmounts("adderDefault", { quantity: item.quantity })}</span>
                      </>
                    }
                    onChange={(event) => {
                      setAdjustments({ ...adjustments, [item.foodId]: event.target.value });
                      setShowErrors(false);
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                      event.preventDefault();
                      add();
                    }}
                  />
                </li>
              );
            })}
          </ul>
        </fieldset>
        <div className="mn-amounts__totals">
          <p className="ui-field__label">{adjusted ? t("adder.totalsAdjusted") : t("adder.totals")}</p>
          <MenuTotals totals={totals} label={adjusted ? t("adder.totalsAdjusted") : t("adder.totals")} />
        </div>
        {future ? <Notice>{t("adder.future")}</Notice> : null}
      </div>
      <div className="fd-actions">
        {pinned ? null : (
          <Button onClick={add} busy={action.state === "saving" || action.state === "retrying"} disabled={future}>
            {t("adder.add", { meal: tMeals(`meal.${meal}`) })}
          </Button>
        )}
        <SaveStatus state={action.state} label={t("adder.saveLabel", { name: menu.name })} reason={action.reason} onRetry={action.retry} onDiscard={action.discard} />
      </div>
    </div>
  );
}

/**
 * "Add from a menu" (spec 7.5, 2.2): choose a live menu → choose the meal
 * slot → check or adjust each food's amount (totals recalculated) → add. The
 * menu is logged as one entry per food (`POST /api/v1/custom-menus/[id]/
 * food-entries`, one request with one Idempotency-Key through the save
 * queue), never as one total. At most three taps from a shown adder: the
 * menu, the slot (none when the preselected one is right), add.
 *
 * It renders no `<form>` and no dialog: put it in a `Dialog` (or inline) and
 * close it from `onAdded`. On success the day (`["food-days", date]`) and
 * `["contributions"]` are invalidated.
 */
export function MenuAdder({ date, initialMenuId, initialMeal, onAdded, headingLevel = 3 }: MenuAdderProps) {
  const t = useTranslations("menus");
  const timeZone = useTimeZone() ?? "Asia/Tokyo";
  const now = useNow();
  const menus = useMenus();
  const [chosenId, setChosenId] = useState<string | null>(initialMenuId ?? null);
  const [defaultMeal] = useState<Meal>(() => initialMeal ?? defaultMealFor(now, timeZone));
  const Heading = `h${headingLevel}` as const;

  let content: ReactNode;
  // Unreadable first (failed, or paused offline before ever loading, QA-4), so it never stays on "Loading".
  if (readUnavailable(menus)) {
    content = <Unavailable onRetry={() => void menus.refetch()} />;
  } else if (menus.isPending) {
    content = <Loading />;
  } else {
    const items = menus.data!;
    const chosen = chosenId === null ? undefined : items.find((menu) => menu.id === chosenId);
    if (chosen) {
      return (
        <MenuAmounts
          key={chosen.id}
          menu={chosen}
          date={date}
          initialMeal={defaultMeal}
          onBack={initialMenuId ? undefined : () => setChosenId(null)}
          onAdded={onAdded}
          Heading={Heading}
        />
      );
    }
    content =
      items.length === 0 ? (
        <EmptyState
          headingLevel={headingLevel}
          title={t("adder.emptyTitle")}
          action={
            <Link className="ui-button ui-button--primary" href={NEW_MENU_HREF}>
              {t("create")}
            </Link>
          }
        />
      ) : (
        <>
          {chosenId !== null ? <Notice>{t("adder.chosenGone")}</Notice> : null}
          <List aria-label={t("adder.listLabel")}>
            {items.map((menu) => (
              <MenuChoice key={menu.id} menu={menu} onSelect={(picked) => setChosenId(picked.id)} />
            ))}
          </List>
        </>
      );
  }
  return (
    <div className="mn-adder">
      <Heading className="sr-only">{t("adder.chooseMenu")}</Heading>
      {content}
    </div>
  );
}
