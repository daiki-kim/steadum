"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { useArrivalMark } from "@/client/arrival-mark";
import type { QueueSnapshot } from "@/client/mutation-queue";
import { takePendingStart } from "@/client/pending-start";
import { useMutationQueue } from "@/client/provider";
import { useDayText } from "@/client/use-day-text";
import { useOwnerToday } from "@/client/use-owner-today";
import { BodyRecordForm, BodyRefusedChanges, bodyDayKey, bodyEntrySlot, fetchBodyDay, formatBodyFat, withBodyUnit } from "@/features/body";
import { BodyGoalPanel } from "@/features/goals";
import { ContributionMaps } from "@/features/heatmap";
import { DaySummary, MEALS_HREF, mealsHref, PendingExpansionRow, useFoodDay, usePendingExpansions } from "@/features/meals";
import { MENU_EXPAND_SLOT_PREFIX, MenuAddDialog } from "@/features/menus";
import { useFirstRecordsCardShown } from "@/features/onboarding";
import { MetaParts, sessionHref, sessionStats, START_SLOT, StartConflict, startTrigger, TemplateList, useActiveSession, useCardioTimeText, useRecordCounts, useStart } from "@/features/workouts/session";
import type { MenuExpansion } from "@/shared/menus";
import { Button, Card, DashboardLayout, EmptyState, FirstRecordMark, FrameNotices, List, Loading, Section, Unavailable, useDialogPresence } from "@/ui";
import { PageError, SaveStatus } from "@/ui/save";

import { mealStatuses } from "./model";

import "./today.css";

const NO_JOBS: QueueSnapshot = { jobs: [], saved: {} };

/**
 * Whether a change made on the Today screen for `day` is still in the save
 * queue (unsent, failed or refused): its body record entry for `day`, a menu
 * expansion (pinned to the day it was made for), or a session start (and its
 * discard-and-start). While one is, the screen stays on its day (lessons:
 * no day change under an unsent or failed change). Changes of other screens
 * do not hold it (as the meals screen's own check).
 */
function useUnsentOnScreen(day: string): boolean {
  const queue = useMutationQueue();
  const snapshot = useSyncExternalStore(queue.subscribe, () => queue.snapshot(), () => NO_JOBS);
  const body = bodyEntrySlot(day);
  return snapshot.jobs.some((job) => job.slot === body || job.slot.startsWith(MENU_EXPAND_SLOT_PREFIX) || job.slot.startsWith(START_SLOT));
}

type StartApi = ReturnType<typeof useStart>;

/**
 * The session in progress, or how to start one: from a template here, empty from the primary action.
 * While a session is in progress the card only shows it (FIX-28): the header's 「セッションを再開」 is its action,
 * and starting another one is not offered here.
 */
function WorkoutCard({ start, onStart, busy }: { start: StartApi["start"]; onStart: (templateId: string | null) => void; busy: boolean }) {
  const t = useTranslations("today");
  const ts = useTranslations("workouts.start");
  const tSession = useTranslations("workouts.session");
  const format = useFormatter();
  const counts = useRecordCounts();
  const cardioTime = useCardioTimeText();
  const active = useActiveSession();
  const session = active.data ?? null;
  const cardioSeconds = session ? sessionStats(session).cardioSeconds : 0;

  return (
    <Card title={t("workout.title")} headingLevel={3} region className="td-workout ui-area--workout" data-testid="today-workout">
      {active.isPending ? (
        <Loading />
      ) : active.isError && !active.data ? (
        <Unavailable headingLevel={4} onRetry={() => void active.refetch()} />
      ) : session ? (
        <div className="td-active">
          <p className="td-eyebrow">{t("workout.activeLabel")}</p>
          <p className="td-active__name">{session.name || tSession("untitled")}</p>
          <p className="td-muted td-active__meta" data-testid="today-workout-meta">
            {/* The recorded sets and entries, and the cardio time so far (WK-5); it breaks only between them. */}
            <MetaParts
              parts={[
                t("workout.activeStarted", { time: format.dateTime(new Date(session.startedAt), { timeStyle: "short" }) }),
                ...counts(session),
                cardioSeconds > 0 ? cardioTime(cardioSeconds) : null,
              ]}
            />
          </p>
          <p className="td-muted">{t("workout.activeHint")}</p>
        </div>
      ) : (
        <EmptyState title={t("workout.none")} headingLevel={4} />
      )}
      {start.pageError === null ? <SaveStatus state={start.state} label={ts("label")} reason={start.reason} onRetry={start.retry} onDiscard={start.discard} /> : null}
      {session || active.isPending ? null : (
        <>
          <h4 className="td-subtitle">{ts("templatesTitle")}</h4>
          <TemplateList onStart={(template) => onStart(template.id)} busy={busy} headingLevel={5} />
        </>
      )}
    </Card>
  );
}

/** Logging state of breakfast, lunch, dinner and snacks (spec 5.1) and the ways to log food today. */
function MealsCard({ date, onAddMenu }: { date: string; onAddMenu: () => void }) {
  const t = useTranslations("today");
  const tMeals = useTranslations("meals");
  const tMenus = useTranslations("mealMenus");
  const tFirst = useTranslations("firstRecord");
  const day = useFoodDay(date);
  const dateText = useDayText();
  // A menu added from this screen's dialog as the owner's first food record (MOTION-3): marked under the meal
  // slots, for the day it was added to. Not while the 最初の記録 card is up: that card is the acknowledgement then.
  const cardShown = useFirstRecordsCardShown();
  const firstRecord = useArrivalMark((job, data) => (cardShown || !job.slot.startsWith(MENU_EXPAND_SLOT_PREFIX) ? null : (data as MenuExpansion).localDate));
  // Menu adds made here (or elsewhere) the server has not taken yet: each with its day, meal, state, retry and discard.
  const expansions = usePendingExpansions();

  let body;
  if (day.isPending) body = <Loading />;
  else if (day.isError && !day.data) body = <Unavailable headingLevel={4} onRetry={() => void day.refetch()} />;
  else {
    const statuses = mealStatuses(day.data!);
    const logged = statuses.some((status) => status.count > 0);
    // One block: the empty state or the four meals, and a refetch failure; td-meals__body keeps them apart (UX-7).
    // Nothing logged says so once: the heading, without four "not logged" tiles under it (FIX-27).
    body = (
      <div className="td-meals__body">
        {logged ? (
          <ul className="td-meal-status" aria-label={t("meals.statusLabel")}>
            {statuses.map((status) => (
              <li key={status.meal} className="td-meal-status__item" data-meal={status.meal} data-logged={status.count > 0}>
                <span className="td-meal-status__name">{tMeals(`meal.${status.meal}`)}</span>
                <span className="td-meal-status__value">{status.count > 0 ? t("meals.logged", { count: status.count }) : t("meals.notLogged")}</span>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title={t("meals.emptyTitle")} headingLevel={4} />
        )}
        {/* One line across the card under the four slots (a half-width slot would wrap the phrase). */}
        {logged && firstRecord === date ? <FirstRecordMark>{tFirst("meal")}</FirstRecordMark> : null}
        {day.isError ? <Unavailable headingLevel={4} onRetry={() => void day.refetch()} /> : null}
      </div>
    );
  }

  return (
    <Card title={t("meals.title")} headingLevel={3} region className="td-meals ui-area--meal" data-testid="today-meals">
      {body}
      {expansions.length > 0 ? (
        <section className="td-pending" aria-labelledby={`td-pending-${date}`}>
          <h4 className="td-subtitle" id={`td-pending-${date}`}>
            {t("meals.pendingTitle")}
          </h4>
          <List>
            {expansions.map((expansion) => (
              <li key={expansion.slot} className="td-pending__item">
                <p className="td-muted">{tMeals("otherDays.where", { date: dateText(expansion.localDate), meal: tMeals(`meal.${expansion.meal}`) })}</p>
                <List>
                  <PendingExpansionRow expansion={expansion} />
                </List>
              </li>
            ))}
          </List>
        </section>
      ) : null}
      <div className="td-card-actions">
        {/* The meals screen of this day (its own date URL): every food, correction and target. */}
        <Link className="ui-button ui-button--secondary" href={mealsHref(date)}>
          {t("meals.open")}
        </Link>
        <Button variant="secondary" onClick={onAddMenu}>
          {tMenus("open")}
        </Button>
      </div>
    </Card>
  );
}

/** Today's weight and body fat % with their input (spec 5.1). */
function BodyCard({ date, onConfirmingChange }: { date: string; onConfirmingChange: (open: boolean) => void }) {
  const t = useTranslations("today");
  // The 最初の記録 card is Today's acknowledgement of a first record while it is up (MOTION-3).
  const cardShown = useFirstRecordsCardShown();
  const format = useFormatter();
  const record = useQuery({ queryKey: bodyDayKey(date), queryFn: () => fetchBodyDay(date) });
  const number = (value: number) => format.number(value, { maximumFractionDigits: 2 });

  return (
    <Card title={t("body.title")} headingLevel={3} region className="td-body" data-testid="today-body">
      {record.isPending ? (
        <Loading />
      ) : record.isError && record.data === undefined ? (
        <Unavailable headingLevel={4} onRetry={() => void record.refetch()} />
      ) : record.data ? (
        <dl className="td-body__values">
          <div>
            <dt>{t("body.weight")}</dt>
            <dd data-testid="today-weight">{withBodyUnit(number(record.data.weightKg), "kg")}</dd>
          </div>
          <div>
            <dt>{t("body.bodyFat")}</dt>
            <dd data-testid="today-body-fat">{record.data.bodyFatPercent === null ? t("body.notEntered") : formatBodyFat(number(record.data.bodyFatPercent))}</dd>
          </div>
        </dl>
      ) : (
        <EmptyState title={t("body.emptyTitle")} headingLevel={4} />
      )}
      <BodyRecordForm today={date} date={date} onConfirmingChange={onConfirmingChange} markFirstRecord={!cardShown} />
    </Card>
  );
}

/**
 * From 1024px (today.css): whether the goal group (its heading and panel) spans
 * both columns instead of sitting under the right column's cards (UX-5). It goes under them when the
 * room the left column leaves there is at least half its height; otherwise it
 * would hang far below the left column (an active goal is tall), so it spans
 * both. Measured, because the card heights depend on the day's data and the
 * language. The goal's height is the one last measured in the right column,
 * so its width change does not flip the choice back and forth. Below 1024px the
 * class has no effect.
 */
function useWideGoal(grid: RefObject<HTMLDivElement | null>): boolean {
  const [wide, setWide] = useState(false);
  const narrowGoalHeight = useRef(0);
  useLayoutEffect(() => {
    const element = grid.current;
    if (!element) return;
    const measure = () => {
      const main = element.querySelector(".td-column--main");
      const goal = element.querySelector(".td-goal");
      if (!main || !goal) return;
      const cards = [...element.querySelectorAll(".td-column--side > *")];
      const gap = parseFloat(getComputedStyle(element).rowGap) || 0;
      const side = cards.reduce((sum, card) => sum + card.getBoundingClientRect().height + gap, 0);
      const goalHeight = goal.getBoundingClientRect().height;
      if (!element.classList.contains("td-grid--wide-goal") || narrowGoalHeight.current === 0) narrowGoalHeight.current = goalHeight;
      // The goal group's top margin (today.css) keeps the groups 32px apart; it is room the goal does not get.
      const margin = parseFloat(getComputedStyle(goal).marginTop) || 0;
      const room = main.getBoundingClientRect().height - side - margin;
      setWide(room < narrowGoalHeight.current / 2);
    };
    const observer = new ResizeObserver(measure);
    for (const child of element.querySelectorAll(".td-column--main, .td-column--side > *, .td-goal")) observer.observe(child);
    measure();
    return () => observer.disconnect();
  }, [grid]);
  return wide;
}

/**
 * `/today` (spec 5): the day at a glance and the quick inputs. Today's
 * nutrition against the target (bars and %, "Known values only"), the four meals'
 * record state, the session in progress or starting one, today's body record and
 * its input, the distance to the active body goal and the consistency maps. The shortcut
 * cards of spec 5.1 are left out (UX-5): the navigation links every area.
 * Unsent changes are listed above every screen by the app layout (spec 5.2).
 *
 * "Today" follows the clock (`useOwnerToday`), but not while a dialog of this
 * screen is open or a change made here is unsent or refused: the open dialog
 * and the unsent change stay on the day they were made on, and the screen
 * says why it still shows that day.
 */
export function TodayScreen({ today: serverToday }: { today: string }) {
  const t = useTranslations("today");
  const tWorkoutDay = useTranslations("workouts.day");
  const ts = useTranslations("workouts.start");
  const dateText = useDayText();
  const [addingMenu, setAddingMenu] = useState<number | null>(null);
  // The dialog stays mounted while it leaves, so it runs its exit (DESIGN.md Motion).
  const menuPresence = useDialogPresence(addingMenu);
  const [bodyConfirming, setBodyConfirming] = useState(false);
  // The day shown last: a held screen keeps it, so its body record entry is the one that holds.
  const [shown, setShown] = useState(serverToday);
  const unsent = useUnsentOnScreen(shown);
  const today = useOwnerToday(serverToday, { hold: unsent || addingMenu !== null || bodyConfirming });
  if (shown !== today) setShown(today);
  const live = useOwnerToday(serverToday);
  // The day a menu dialog adds to is the day it was opened on.
  const [menuDate, setMenuDate] = useState(today);

  const active = useActiveSession();
  const session = active.data ?? null;
  const { start, run, returnFocus } = useStart();
  const lastTemplate = useRef<string | null>(null);
  const startWith = (templateId: string | null) => {
    lastTemplate.current = templateId;
    run(templateId);
  };
  // A start the intro's last step asked for (ONB-4): taken on the first render, in memory only, and run here once
  // the session in progress is known, so the busy state, a failure and the conflict dialog are this screen's
  // own. With a session already in progress the header's resume link shows and nothing starts.
  const pendingStart = useRef<boolean | null>(null);
  useEffect(() => {
    if (pendingStart.current === null) pendingStart.current = takePendingStart();
    if (!pendingStart.current || active.isPending) return;
    pendingStart.current = false;
    if (!active.data) startWith(null);
  });
  const busy = start.state === "saving" || start.state === "retrying";
  const grid = useRef<HTMLDivElement>(null);
  const wideGoal = useWideGoal(grid);

  return (
    <div className="td-page">
      <div className="td-header">
        <div>
          <h1 className="ui-page-title td-title">{t("title")}</h1>
          <p className="td-date">
            <time dateTime={today}>{dateText(today)}</time>
          </p>
        </div>
        {/* The current task's actions: below 1024px a bar above the bottom navigation (thumb reach, DESIGN.md Layout). */}
        <div className="td-actions" role="group" aria-label={t("actions.label")}>
          {session ? (
            // A start refused because a session began elsewhere replaces the pressed start with this link: the
            // conflict dialog returns focus here (it looks for a start trigger), as the start buttons are gone.
            <Link className="ui-button ui-button--secondary td-actions__workout" href={sessionHref(session.id)} data-start-trigger={startTrigger(null)}>
              {tWorkoutDay("resumeActive")}
            </Link>
          ) : (
            <Button
              variant="secondary"
              className="td-actions__workout"
              busy={busy}
              disabled={active.isPending}
              data-start-trigger={startTrigger(null)}
              onClick={() => startWith(null)}
            >
              {ts("empty")}
            </Button>
          )}
          <Link className="ui-button ui-button--secondary td-actions__meal" href={MEALS_HREF}>
            {t("actions.recordMeal")}
          </Link>
        </div>
      </div>
      <FrameNotices />
      {live !== today ? (
        <p className="td-held" role="status">
          {t("held", { date: dateText(today) })}
        </p>
      ) : null}

      <BodyRefusedChanges />
      {start.pageError ? <PageError kind={start.pageError} onDismiss={start.discard} /> : null}

      {/* Three groups (UI-8): today's records, the goal and the maps. Below 1024px one column in this order; from
          1024px the records' two columns side by side, the goal under the right column (or under both while a goal is
          active) and the maps under both. The DOM order stays the reading order. */}
      <DashboardLayout ref={grid} className={wideGoal ? "td-grid td-grid--wide-goal" : "td-grid"}>
        <Section title={t("groups.records")} className="td-records">
          <div className="td-column td-column--main">
            <div className="td-nutrition ui-area--meal">
              <DaySummaryForDay date={today} title={t("nutrition.title")} />
            </div>
            <MealsCard
              date={today}
              onAddMenu={() => {
                setMenuDate(today);
                setAddingMenu(Date.now());
              }}
            />
          </div>
          <div className="td-column td-column--side">
            <WorkoutCard start={start} onStart={startWith} busy={busy} />
            <BodyCard date={today} onConfirmingChange={setBodyConfirming} />
          </div>
        </Section>
        <Section title={t("groups.goal")} className="td-goal">
          <BodyGoalPanel variant="compact" headingLevel={3} />
        </Section>
        <Section title={t("maps.title")} className="td-maps">
          <ContributionMaps headingLevel={3} />
        </Section>
      </DashboardLayout>

      <StartConflict start={start} onStart={() => run(lastTemplate.current)} returnFocus={returnFocus} />
      {menuPresence.shown !== null ? (
        <MenuAddDialog key={menuPresence.shown} open={menuPresence.open} onExited={menuPresence.onExited} date={menuDate} onClose={() => setAddingMenu(null)} />
      ) : null}
    </div>
  );
}

/**
 * Today's totals and target progress (B-022's `DaySummary`), with its loading
 * and unavailable states, and the spec 15 notice under the totals in the
 * meals screen's words (a small line, so the day at a glance keeps the first
 * screen).
 */
function DaySummaryForDay({ date, title }: { date: string; title: string }) {
  const tMeals = useTranslations("meals");
  const day = useFoodDay(date);
  if (day.isPending) return <Loading />;
  if (day.isError && !day.data) return <Unavailable headingLevel={3} onRetry={() => void day.refetch()} />;
  return (
    <>
      <DaySummary day={day.data!} title={title} headingLevel={3} feature={false} />
      {/* A failed refetch keeps the last totals and says so, as the meals card does for the same read. */}
      {day.isError ? <Unavailable headingLevel={3} onRetry={() => void day.refetch()} /> : null}
      <p className="td-disclaimer" role="note">
        {tMeals("disclaimerNote")}
      </p>
    </>
  );
}
