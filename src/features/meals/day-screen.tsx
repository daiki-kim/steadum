"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useMemo, useState, useSyncExternalStore } from "react";

import type { QueueSnapshot } from "@/client/mutation-queue";
import { useMutationQueue } from "@/client/provider";
import { useDayText } from "@/client/use-day-text";
import { useOwnerToday, useUserTimeZone } from "@/client/use-owner-today";
import { useRefusedChanges } from "@/client/use-save-field";
import { defaultMealFor, type FoodDay, type Meal } from "@/shared/nutrition";
import { Button, EmptyState, Loading, Unavailable } from "@/ui";
import { PageError } from "@/ui/save";

import { FOODS_HREF, withoutResumeAdd } from "../foods";
import { MENU_EXPAND_SLOT_PREFIX, MENUS_HREF } from "../menus";
import { AddDialog, PendingAddRow, useOtherDayPendingAdds, usePendingAdds, type AddDraft } from "./add";
import { DayHoldContext } from "./day-hold";
import { DaySummary, TotalValue } from "./day-summary";
import { EntryRow } from "./entry-row";
import { MenuAddDialog, PendingExpansionRow, usePendingExpansions, type PendingExpansion } from "./menu-add";
import { dayNavigation, mealsHref, TARGETS_HREF } from "./model";
import { FOOD_DAYS_KEY, useFoodDay } from "./queries";

import "./meals.css";

/**
 * Changes of this screen the server refused for a reason no input can show
 * (404: the record was deleted elsewhere), once at the top (spec 13). The day
 * is read again so the stale row goes away (lessons).
 */
function RefusedChanges() {
  const refused = useRefusedChanges("meals:");
  const queryClient = useQueryClient();
  const count = refused.length;
  useEffect(() => {
    if (count > 0) void queryClient.invalidateQueries({ queryKey: FOOD_DAYS_KEY });
  }, [count, queryClient]);
  return (
    <>
      {refused.map((change) => (
        <PageError key={change.slot} kind={change.kind} onDismiss={change.discard} />
      ))}
    </>
  );
}

function MealSection({
  section,
  date,
  today,
  pending,
  expansions,
  canAdd,
  onAdd,
  onAddMenu,
}: {
  section: FoodDay["meals"][number];
  date: string;
  today: string;
  pending: { slot: string; draft: AddDraft }[];
  expansions: PendingExpansion[];
  canAdd: boolean;
  onAdd: (meal: Meal) => void;
  onAddMenu: (meal: Meal) => void;
}) {
  const t = useTranslations("meals");
  const tMenus = useTranslations("mealMenus");
  const tFoods = useTranslations("foods");
  const meal = t(`meal.${section.meal}`);
  const headingId = `ml-meal-${section.meal}-${date}`;
  return (
    <section className="ml-meal" aria-labelledby={headingId} data-meal={section.meal}>
      <div className="ml-meal__head">
        <h2 className="ml-meal__title" id={headingId}>
          {meal}
        </h2>
        {section.entries.length > 0 ? (
          <dl className="ml-meal__totals" aria-label={t("section.total", { meal })}>
            {(["calories", "proteinG", "fatG", "carbG"] as const).map((key) => (
              <div key={key} data-nutrient={key}>
                <dt>{tFoods(key === "calories" ? "nutrient.calories" : `nutrientShort.${key}`)}</dt>
                <dd>
                  <TotalValue total={section.totals[key]} nutrient={key} />
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>
      {section.entries.length === 0 && pending.length === 0 && expansions.length === 0 ? (
        <p className="ml-meal__empty">{t("section.empty")}</p>
      ) : (
        <ul className="ml-entries" aria-label={t("section.listLabel", { meal })}>
          {section.entries.map((entry) => (
            <EntryRow key={entry.id} entry={entry} today={today} canEdit />
          ))}
          {pending.map((add) => (
            <PendingAddRow key={add.slot} slot={add.slot} draft={add.draft} />
          ))}
          {expansions.map((expansion) => (
            <PendingExpansionRow key={expansion.slot} expansion={expansion} />
          ))}
        </ul>
      )}
      {canAdd ? (
        <div className="ml-meal__adds">
          <Button variant="ghost" className="ml-meal__add" onClick={() => onAdd(section.meal)}>
            <span aria-hidden="true">＋</span> {t("section.add", { meal })}
          </Button>
          <Button variant="ghost" className="ml-meal__add ml-meal__add--menu" aria-label={tMenus("sectionAddLabel", { meal })} onClick={() => onAddMenu(section.meal)}>
            {tMenus("sectionAdd")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

/** "Add from a menu" and "Add food" of the day; the screen places one copy per width (QA-5). */
function AddBar({ place, onMenu, onFood }: { place: "page" | "end"; onMenu: () => void; onFood: () => void }) {
  const t = useTranslations("meals");
  const tMenus = useTranslations("mealMenus");
  return (
    <div className={`ml-add-bar ml-add-bar--${place}`}>
      <Button variant="secondary" className="ml-add-bar__menu" onClick={onMenu}>
        {tMenus("open")}
      </Button>
      <Button className="ml-add-fab" onClick={onFood}>
        <span aria-hidden="true">＋</span> {t("add.open")}
      </Button>
    </div>
  );
}

const NO_JOBS: QueueSnapshot = { jobs: [], saved: {} };

/** Whether a change made on the day screen (add, menu expansion, correction, delete) is still unsent. */
function useUnsentOnScreen(): boolean {
  const queue = useMutationQueue();
  const snapshot = useSyncExternalStore(queue.subscribe, () => queue.snapshot(), () => NO_JOBS);
  // A menu expansion (B-025) is made on this screen too, so an unsent one holds the day like an add does.
  return useMemo(() => snapshot.jobs.some((job) => (job.slot.startsWith("meals:") && !job.slot.startsWith("meals:targets:")) || job.slot.startsWith(MENU_EXPAND_SLOT_PREFIX)), [snapshot]);
}

/**
 * `/meals` and `/meals/[date]` (spec 7.3–7.7): one day's meals. The day is in
 * the URL (DESIGN.md Navigation and URLs); the previous/next links change it,
 * and there is no next link past today (spec 7.4: no future records). A
 * future date in the URL says so and links to today.
 */
export function MealDayScreen({
  date: dated,
  today: initialToday,
  resume: initialResume = null,
}: {
  date?: string;
  today: string;
  /** Open "Add food" for this meal on this food once the day is shown (back from creating it, UX-3). */
  resume?: { foodId: string; meal: Meal } | null;
}) {
  const t = useTranslations("meals");
  const tMenus = useTranslations("mealMenus");
  const timeZone = useUserTimeZone();
  // The live today (the next-day link, the future check); the shown day below may be held on the old one.
  const today = useOwnerToday(initialToday);
  const noFutureId = useId();
  const [adding, setAdding] = useState<{ key: number; meal: Meal; foodId?: string } | null>(null);
  // "Add from a menu": `meal` is the section that opened it (none from the bottom button on today: the adder picks one by the hour).
  const [addingMenu, setAddingMenu] = useState<{ key: number; meal?: Meal } | null>(null);
  const [holds, setHolds] = useState(0);
  const changeHolds = useCallback((delta: 1 | -1) => setHolds((count) => count + delta), []);
  const unsent = useUnsentOnScreen();
  // `/meals` (no date) follows today across midnight, but not while a dialog (food or menu) is open or a
  // change of this screen (menu expansions included) is unsent: the open dialog and the unsent rows stay
  // on the day they were made on.
  const held = holds > 0 || adding !== null || addingMenu !== null || unsent;
  const shown = useOwnerToday(initialToday, { hold: held });
  const date = dated ?? shown;
  const nav = dayNavigation(date, today);
  // A future day is read too: a time zone change can leave records on a day after the new today (spec 7.4, B-021).
  const day = useFoodDay(date);
  const [dialogSlot, setDialogSlot] = useState<string | null>(null);
  const pending = usePendingAdds(date, adding ? dialogSlot : null);
  const otherDays = useOtherDayPendingAdds(date, adding ? dialogSlot : null);
  // Unsent menu expansions: under their meal on their day, otherwise with the other days' adds (the adder pins the same menu to that day).
  const expansions = usePendingExpansions();
  const otherDayExpansions = expansions.filter((expansion) => expansion.localDate !== date);

  // The same words for the day as the menu screens and the menu dialog's "Logging to" (QA-5).
  const dateText = useDayText();
  const startAdd = (meal: Meal) => {
    setDialogSlot(null);
    setAdding({ key: Date.now(), meal });
  };
  const startMenuAdd = (meal?: Meal) => setAddingMenu({ key: Date.now(), meal });
  const canAdd = !nav.isFuture && day.isSuccess;

  // Back from creating a food in "Add food" (UX-3, `resumeAddHref`): once the day is shown, the add goes on for
  // the same meal on the new food. The hand-over is taken out of the URL at once, so a reload or "Back" does not
  // open the dialog again.
  const [resume, setResume] = useState(initialResume);
  useEffect(() => {
    if (!initialResume) return;
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${withoutResumeAdd(window.location.search)}`);
  }, [initialResume]);
  // A day after today takes no records (spec 7.4): the hand-over is dropped, not kept until the day becomes today.
  if (resume && nav.isFuture) setResume(null);
  if (resume && canAdd) {
    setResume(null);
    setDialogSlot(null);
    setAdding({ key: 0, meal: resume.meal, foodId: resume.foodId });
  }
  // The bottom adds: no section chosen, so today's by the hour (a past day: breakfast).
  const addMenuFromBar = () => startMenuAdd(nav.isToday ? undefined : "breakfast");
  const addFoodFromBar = () => startAdd(nav.isToday ? defaultMealFor(new Date(), timeZone) : "breakfast");

  const futureEntries = nav.isFuture && day.data ? day.data.meals.some((section) => section.entries.length > 0) : false;
  let body;
  // Only once the day was read and has no records: still loading → Loading, a first read failed → Unavailable with its retry (below).
  if (nav.isFuture && day.data !== undefined && !futureEntries) {
    body = (
      <EmptyState
        title={t("future.title")}
        description={t("future.body")}
        action={
          <Link className="ui-button ui-button--primary" href={mealsHref()}>
            {t("future.toToday")}
          </Link>
        }
      />
    );
  } else if (day.isPending) {
    body = <Loading />;
  } else if (day.isError && !day.data) {
    body = <Unavailable onRetry={() => void day.refetch()} />;
  } else {
    const data = day.data!;
    body = (
      <>
        {day.isError ? <Unavailable onRetry={() => void day.refetch()} /> : null}
        {nav.isFuture ? (
          // Records logged before a time zone change moved "today" back: shown, correctable and deletable, but nothing new is added.
          <div className="ml-future-note" role="note">
            <p className="ml-future-note__title">{t("future.recordedTitle")}</p>
            <p className="ml-future-note__body">{t("future.recordedBody")}</p>
          </div>
        ) : null}
        <div className="ml-layout">
          <DaySummary day={data} title={t("summary.title")} />
          <div className="ml-meals">
            {data.meals.map((section) => (
              <MealSection
                key={section.meal}
                section={section}
                date={date}
                today={today}
                pending={pending.filter((add) => add.draft.meal === section.meal)}
                expansions={expansions.filter((expansion) => expansion.localDate === date && expansion.meal === section.meal)}
                canAdd={canAdd}
                onAdd={startAdd}
                onAddMenu={startMenuAdd}
              />
            ))}
          </div>
        </div>
        <p className="ml-disclaimer" role="note">
          {t("disclaimerNote")}
        </p>
      </>
    );
  }

  return (
    <DayHoldContext.Provider value={changeHolds}>
      <div className="ml-page">
        <div className="ml-header">
          <h1 className="ui-page-title ml-header__title">{t("title")}</h1>
          <div className="ml-links">
            <Link className="ui-button ui-button--ghost" href={FOODS_HREF}>
              {t("links.catalog")}
            </Link>
            <Link className="ui-button ui-button--ghost" href={MENUS_HREF}>
              {tMenus("link")}
            </Link>
            <Link className="ui-button ui-button--ghost" href={TARGETS_HREF}>
              {t("links.targets")}
            </Link>
          </div>
        </div>
        <div className="ml-daynav" role="navigation" aria-label={t("dayNav.label")}>
          <Link className="ui-button ui-button--secondary ml-daynav__step" href={mealsHref(nav.previous)} aria-label={t("dayNav.previousLabel", { date: dateText(nav.previous) })}>
            <span aria-hidden="true">←</span> {t("dayNav.previous")}
          </Link>
          <p className="ml-daynav__date">
            <time dateTime={date}>{dateText(date)}</time>
            {nav.isToday ? <span className="ml-badge">{t("todayBadge")}</span> : null}
          </p>
          {nav.next ? (
            <Link className="ui-button ui-button--secondary ml-daynav__step" href={mealsHref(nav.next)} aria-label={t("dayNav.nextLabel", { date: dateText(nav.next) })}>
              {t("dayNav.next")} <span aria-hidden="true">→</span>
            </Link>
          ) : (
            <>
              <Button variant="secondary" className="ml-daynav__step" disabled aria-describedby={noFutureId}>
                {t("dayNav.next")} <span aria-hidden="true">→</span>
              </Button>
              <span className="sr-only" id={noFutureId}>
                {t("dayNav.noFuture")}
              </span>
            </>
          )}
        </div>
        {!nav.isToday ? (
          <p className="ml-today-link">
            {/* `/meals` kept on an earlier day (a dialog or unsent change holds it): say why, and link to today's own URL. */}
            {dated === undefined ? <span className="ml-today-link__why">{t("dayNav.held")}</span> : null}
            <Link className="ui-button ui-button--secondary" href={mealsHref(dated === undefined ? today : undefined)}>
              {t("dayNav.toToday")}
            </Link>
          </p>
        ) : null}
        {/* The adds, where they are seen in the order of the page (QA-5): on a PC in the page right after the day
            navigation (a fixed bar would cover the meal cards on the right, QA-3); on a phone fixed above the bottom
            navigation (thumb reach), so placed after the day's content below. CSS shows one of the two, and the hidden
            one (display: none) is out of the Tab and reading order. */}
        {canAdd ? <AddBar place="page" onMenu={addMenuFromBar} onFood={addFoodFromBar} /> : null}
        <RefusedChanges />
        {otherDays.length + otherDayExpansions.length > 0 ? (
          <section className="ml-meal ml-other-days" aria-labelledby={`${noFutureId}-other`}>
            <h2 className="ml-meal__title" id={`${noFutureId}-other`}>
              {t("otherDays.title")}
            </h2>
            <ul className="ml-entries">
              {otherDays.map((add) => (
                <li key={add.slot} className="ml-other-days__item">
                  <p className="ml-entry__meta">{t("otherDays.where", { date: dateText(add.draft.localDate), meal: t(`meal.${add.draft.meal}`) })}</p>
                  <ul className="ml-entries">
                    <PendingAddRow slot={add.slot} draft={add.draft} />
                  </ul>
                </li>
              ))}
              {otherDayExpansions.map((expansion) => (
                <li key={expansion.slot} className="ml-other-days__item">
                  <p className="ml-entry__meta">{t("otherDays.where", { date: dateText(expansion.localDate), meal: t(`meal.${expansion.meal}`) })}</p>
                  <ul className="ml-entries">
                    <PendingExpansionRow expansion={expansion} />
                  </ul>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {body}
        {canAdd ? <AddBar place="end" onMenu={addMenuFromBar} onFood={addFoodFromBar} /> : null}
        {addingMenu ? <MenuAddDialog key={addingMenu.key} date={date} dateText={dateText(date)} initialMeal={addingMenu.meal} onClose={() => setAddingMenu(null)} /> : null}
        {adding ? <AddDialog key={adding.key} date={date} dateText={dateText(date)} initialMeal={adding.meal} initialFoodId={adding.foodId} onClose={() => setAdding(null)} onSlotChange={setDialogSlot} /> : null}
      </div>
    </DayHoldContext.Provider>
  );
}
