"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useMemo, useState, useSyncExternalStore } from "react";

import { useArrivalMark } from "@/client/arrival-mark";
import type { QueueSnapshot } from "@/client/mutation-queue";
import { useMutationQueue } from "@/client/provider";
import { useDayText } from "@/client/use-day-text";
import { useOwnerToday, useUserTimeZone } from "@/client/use-owner-today";
import { useQueueSuccess } from "@/client/use-queue-success";
import { useRefusedChanges } from "@/client/use-save-field";
import { citesTables } from "@/shared/foods";
import type { MenuExpansion } from "@/shared/menus";
import { defaultMealFor, type FoodDay, type FoodEntry, type Meal } from "@/shared/nutrition";
import { dayNavigation } from "@/shared/time";
import { Button, DayNav, EmptyState, FrameNotices, List, Loading, LogLayout, Notice, Unavailable, useDialogPresence, useListPresence, type PresenceRow } from "@/ui";
import { PageError } from "@/ui/save";

import { TableSource, withoutResumeAdd } from "../foods";
import { MENU_EXPAND_SLOT_PREFIX, MenuAddDialog } from "../menus";
import { ADD_SLOT_PREFIX, AddDialog, PendingAddRow, useOtherDayPendingAdds, usePendingAdds, type AddDraft } from "./add";
import { deletedEntryOf } from "./entry-slots";
import { DayHoldContext } from "./day-hold";
import { DaySummary, TotalValue } from "./day-summary";
import { EntryRow } from "./entry-row";
import { PendingExpansionRow, usePendingExpansions, type PendingExpansion } from "./menu-add";
import { mealsHref } from "./model";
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

const NO_ENTRIES: readonly FoodEntry[] = [];

/** The entry a food save of this screen marks as the first record (an add's entry, or a menu's last one). */
function firstFoodRecordOf(job: { slot: string }, data: unknown): string | null {
  if (job.slot.startsWith(ADD_SLOT_PREFIX)) return (data as FoodEntry).id;
  if (job.slot.startsWith(MENU_EXPAND_SLOT_PREFIX)) return (data as MenuExpansion).entries.at(-1)?.id ?? null;
  return null;
}
const entryKey = (entry: FoodEntry) => entry.id;

function MealSection({
  section,
  rows,
  date,
  today,
  pending,
  expansions,
  canAdd,
  onAdd,
  onAddMenu,
  firstRecord,
}: {
  section: FoodDay["meals"][number];
  /** The section's entries, with those the user just added or removed marked (DESIGN.md Motion). */
  rows: PresenceRow<FoodEntry>[];
  date: string;
  today: string;
  pending: { slot: string; draft: AddDraft }[];
  expansions: PendingExpansion[];
  canAdd: boolean;
  onAdd: (meal: Meal) => void;
  onAddMenu: (meal: Meal) => void;
  /** The entry under which the first-record mark shows (MOTION-3), or null. */
  firstRecord: string | null;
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
      {rows.length === 0 && pending.length === 0 && expansions.length === 0 ? (
        <p className="ml-meal__empty">{t("section.empty")}</p>
      ) : (
        <List aria-label={t("section.listLabel", { meal })}>
          {rows.map(({ key, item, entered, leaving }) => (
            <EntryRow key={key} entry={item} today={today} canEdit entered={entered} leaving={leaving} firstRecord={key === firstRecord} />
          ))}
          {pending.map((add) => (
            <PendingAddRow key={add.slot} slot={add.slot} draft={add.draft} />
          ))}
          {expansions.map((expansion) => (
            <PendingExpansionRow key={expansion.slot} expansion={expansion} />
          ))}
        </List>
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
  const timeZone = useUserTimeZone();
  // The live today (the next-day link, the future check); the shown day below may be held on the old one.
  const today = useOwnerToday(initialToday);
  const otherDaysId = useId();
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
  // Entries the user logs (an add, a menu) enter; one they delete fades out, then leaves (DESIGN.md Motion, M6).
  const entries = useMemo(() => day.data?.meals.flatMap((section) => section.entries) ?? NO_ENTRIES, [day.data]);
  const presence = useListPresence(entries, entryKey);
  useQueueSuccess((job, data) => {
    if (job.slot.startsWith(ADD_SLOT_PREFIX)) presence.markAdded((data as FoodEntry).id);
    else if (job.slot.startsWith(MENU_EXPAND_SLOT_PREFIX)) for (const entry of (data as { entries: FoodEntry[] }).entries) presence.markAdded(entry.id);
    else {
      const deleted = deletedEntryOf(job.slot);
      if (deleted) presence.markRemoved(deleted);
    }
  });
  // The owner's first food record, made on this screen while it is shown: marked under its row, or under the last
  // row of a menu's entries (MOTION-3). A save that lands after the screen was left marks nothing.
  const firstRecord = useArrivalMark(firstFoodRecordOf);
  const [dialogSlot, setDialogSlot] = useState<string | null>(null);
  // The dialogs stay mounted while they leave, so they run their exit (DESIGN.md Motion).
  const addPresence = useDialogPresence(adding);
  const menuPresence = useDialogPresence(addingMenu);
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
    body = <EmptyState title={t("future.title")} action={{ label: t("future.toToday"), href: mealsHref() }} />;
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
          <Notice className="ml-future-note" role="note" title={t("future.recordedTitle")}>
            {t("future.recordedBody")}
          </Notice>
        ) : null}
        <LogLayout side={<DaySummary day={data} title={t("summary.title")} />}>
          <div className="ml-meals">
            {data.meals.map((section) => (
              <MealSection
                key={section.meal}
                section={section}
                rows={presence.rows.filter((row) => row.item.meal === section.meal)}
                date={date}
                today={today}
                pending={pending.filter((add) => add.draft.meal === section.meal)}
                expansions={expansions.filter((expansion) => expansion.localDate === date && expansion.meal === section.meal)}
                canAdd={canAdd}
                onAdd={startAdd}
                onAddMenu={startMenuAdd}
                firstRecord={firstRecord}
              />
            ))}
          </div>
        </LogLayout>
        {/* One citation for the day's entries and totals when any entry's values rest on the tables (FOOD-15). */}
        {data.meals.some((section) => section.entries.some((entry) => citesTables(entry.sources))) ? <TableSource /> : null}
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
        </div>
        <DayNav
          date={date}
          previous={nav.previous}
          next={nav.next}
          isToday={nav.isToday}
          href={mealsHref}
          // A past or future day leads to today's own URL; `/meals` kept on an earlier day (a dialog or unsent change holds it) says why.
          todayHref={nav.isToday ? null : mealsHref(dated === undefined ? today : undefined)}
          note={dated === undefined ? t("dayNav.held") : undefined}
        />
        <FrameNotices />
        {/* The adds, where they are seen in the order of the page (QA-5): on a PC in the page right after the day
            navigation (a fixed bar would cover the meal cards on the right, QA-3); on a phone fixed above the bottom
            navigation (thumb reach), so placed after the day's content below. CSS shows one of the two, and the hidden
            one (display: none) is out of the Tab and reading order. */}
        {canAdd ? <AddBar place="page" onMenu={addMenuFromBar} onFood={addFoodFromBar} /> : null}
        <RefusedChanges />
        {otherDays.length + otherDayExpansions.length > 0 ? (
          <section className="ml-meal ml-other-days" aria-labelledby={`${otherDaysId}-other`}>
            <h2 className="ml-meal__title" id={`${otherDaysId}-other`}>
              {t("otherDays.title")}
            </h2>
            <List>
              {otherDays.map((add) => (
                <li key={add.slot} className="ml-other-days__item">
                  <p className="ml-other-days__where">{t("otherDays.where", { date: dateText(add.draft.localDate), meal: t(`meal.${add.draft.meal}`) })}</p>
                  <List>
                    <PendingAddRow slot={add.slot} draft={add.draft} />
                  </List>
                </li>
              ))}
              {otherDayExpansions.map((expansion) => (
                <li key={expansion.slot} className="ml-other-days__item">
                  <p className="ml-other-days__where">{t("otherDays.where", { date: dateText(expansion.localDate), meal: t(`meal.${expansion.meal}`) })}</p>
                  <List>
                    <PendingExpansionRow expansion={expansion} />
                  </List>
                </li>
              ))}
            </List>
          </section>
        ) : null}
        {body}
        {canAdd ? <AddBar place="end" onMenu={addMenuFromBar} onFood={addFoodFromBar} /> : null}
        {menuPresence.shown ? (
          <MenuAddDialog
            key={menuPresence.shown.key}
            open={menuPresence.open}
            onExited={menuPresence.onExited}
            date={date}
            initialMeal={menuPresence.shown.meal}
            onClose={() => setAddingMenu(null)}
          />
        ) : null}
        {addPresence.shown ? (
          <AddDialog
            key={addPresence.shown.key}
            open={addPresence.open}
            onExited={addPresence.onExited}
            date={date}
            dateText={dateText(date)}
            initialMeal={addPresence.shown.meal}
            initialFoodId={addPresence.shown.foodId}
            onClose={() => setAdding(null)}
            onSlotChange={setDialogSlot}
          />
        ) : null}
      </div>
    </DayHoldContext.Provider>
  );
}
