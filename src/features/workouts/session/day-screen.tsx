"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRef } from "react";

import { useSessionArrival } from "@/client/arrival-mark";
import { useDurationText } from "@/features/workouts/history";
import { compareDate, dayNavigation } from "@/shared/time";
import { Badge, Button, Card, DayNav, EmptyState, FirstRecordMark, FloatingAction, FrameNotices, List, ListRow, Loading, LogLayout, Unavailable } from "@/ui";
import { PageError, SaveStatus } from "@/ui/save";

import { useCardioTimeText, useRecordCounts } from "./counts";
import { MetaParts } from "./meta-parts";
import { START_SLOT, useJobs } from "./jobs";
import { sessionDuration, sessionStats, startConflictOf, type WorkoutSession } from "./model";
import { useActiveSession, useDaySessions } from "./queries";
import { sessionHref, WORKOUTS_HREF, workoutDayHref } from "./routes";
import { StartConflict, startTrigger, TemplateList, useStart, useStartedText } from "./start";
import { useToday } from "./time";

import "./session.css";

function SessionRow({ session, firstRecord = false }: { session: WorkoutSession; firstRecord?: boolean }) {
  const t = useTranslations("workouts.day");
  const tFirst = useTranslations("firstRecord");
  const ts = useTranslations("workouts.session");
  const format = useFormatter();
  const stats = sessionStats(session);
  const counts = useRecordCounts();
  const cardioTime = useCardioTimeText();
  const duration = useDurationText();
  const shownDuration = sessionDuration(session);
  const name = session.name || ts("untitled");
  return (
    <ListRow
      href={sessionHref(session.id)}
      title={name}
      aside={session.status === "active" ? t("resume") : t("open")}
      asideAction
      meta={[
        // The start time, then the duration as history writes it (FIX-29), each kept whole.
        <MetaParts
          key="time"
          parts={[format.dateTime(new Date(session.startedAt), { timeStyle: "short" }), shownDuration !== null ? duration(shownDuration.seconds) : null]}
        />,
        // The counts, volume, reps and labelled cardio time; the line breaks only between them (WK-5).
        <MetaParts
          key="stats"
          parts={[
            t("rowExercises", { exercises: stats.exercises }),
            ...counts(session),
            stats.volumeKg > 0 ? `${format.number(stats.volumeKg)} kg` : null,
            stats.bodyweightReps > 0 ? ts("summary.reps", { reps: stats.bodyweightReps }) : null,
            stats.cardioSeconds > 0 ? cardioTime(stats.cardioSeconds) : null,
          ]}
        />,
      ]}
      badges={<Badge tone={session.status === "active" ? "accent" : undefined}>{session.status === "active" ? ts("status.active") : ts("status.completed")}</Badge>}
    >
      {firstRecord ? <FirstRecordMark reveal>{tFirst("session")}</FirstRecordMark> : null}
    </ListRow>
  );
}

/**
 * `/workouts` (today) and `/workouts/[date]`: one day's sessions in the user's
 * time zone, each opening the session screen (view, correct, delete). On
 * today it also offers starting (empty or from a template) and resuming the
 * session in progress, which survives closing the screen (spec 6.4, 17.1).
 *
 * "Today" follows the clock: `/workouts` left open past midnight moves to the
 * new day, unless a start is unsent, refused or being decided in its dialog
 * (the screen stays on its day until that is settled).
 */
export function WorkoutDayScreen({ date: fixedDate, today: serverToday }: { date?: string; today: string }) {
  const t = useTranslations("workouts.day");
  const ts = useTranslations("workouts.start");
  const startedText = useStartedText();
  const startJobs = useJobs(START_SLOT);
  const today = useToday(serverToday, startJobs.length > 0);
  const date = fixedDate ?? today;
  const nav = dayNavigation(date, today);
  const isToday = nav.isToday;
  // A past day logs a session dated that day (WK-6, DESIGN-7 2.5); a future day offers no start.
  const isPast = compareDate(date, today) < 0;
  const sessions = useDaySessions(date);
  const active = useActiveSession();
  const { start, run, returnFocus } = useStart();
  // The last start, resent as it was by the dialog's "discard and start" (the same template and day).
  const lastStart = useRef<{ templateId: string | null; startedOn?: string }>({ templateId: null });
  const startWith = (templateId: string | null) => {
    lastStart.current = isPast ? { templateId, startedOn: date } : { templateId };
    run(lastStart.current.templateId, lastStart.current.startedOn);
  };
  const conflict = startConflictOf(startJobs, START_SLOT);
  const busy = start.state === "saving" || start.state === "retrying";
  const activeSession = active.data ?? null;
  // The session whose completion opened this screen, when it was the owner's first (MOTION-3): marked under its row.
  const arrival = useSessionArrival();

  const primary = isPast ? (
    // The job of a past day's screen is logging that day, with or without a session in progress.
    <FloatingAction busy={busy} data-start-trigger={startTrigger(null)} onClick={() => startWith(null)}>
      {ts("pastPrimary")}
    </FloatingAction>
  ) : !isToday ? null : activeSession ? (
    <FloatingAction href={sessionHref(activeSession.id)}>{t("resumeActive")}</FloatingAction>
  ) : (
    <FloatingAction busy={busy} data-start-trigger={startTrigger(null)} onClick={() => startWith(null)}>
      {ts("empty")}
    </FloatingAction>
  );

  return (
    <div className="wk-page">
      <div className="wk-day-head">
        <h1 className="ui-page-title wk-title">{t("title")}</h1>
        {/* The Meals form of the day navigation (UX-11); `/workouts` is today's own URL. */}
        <DayNav date={date} previous={nav.previous} next={nav.next} isToday={isToday} href={workoutDayHref} todayHref={isToday ? null : WORKOUTS_HREF} />
        <FrameNotices />
      </div>
      {/* As the adds of the Meals day: on a PC right below the day navigation, right-aligned (a taller button beside
          the heading would push the navigation down from where Meals has it); on a phone fixed at the bottom. */}
      {primary ? <div className="wk-day-actions">{primary}</div> : null}

      {start.pageError && !conflict ? <PageError kind={start.pageError} onDismiss={start.discard} /> : null}

      <LogLayout
        side={
          isPast ? (
            <Card title={ts("pastTitle")} region className="wk-day__start">
              {activeSession ? (
                <div className="wk-active">
                  <p className="wk-active__label">{t("activeLabel")}</p>
                  <p className="wk-active__name">{activeSession.name || startedText(activeSession.startedAt)}</p>
                </div>
              ) : null}
              {start.pageError === null ? (
                <div className="wk-start">
                  <SaveStatus state={start.state} label={ts("label")} reason={start.reason} onRetry={start.retry} onDiscard={start.discard} />
                </div>
              ) : null}
              <h3 className="wk-subtitle">{ts("pastTemplatesTitle")}</h3>
              <TemplateList onStart={(template) => startWith(template.id)} busy={busy} headingLevel={4} pastDay />
            </Card>
          ) : isToday ? (
            <Card title={ts("title")} region className="wk-day__start">
              {activeSession ? (
                <div className="wk-active">
                  <p className="wk-active__label">{t("activeLabel")}</p>
                  <p className="wk-active__name">{activeSession.name || startedText(activeSession.startedAt)}</p>
                </div>
              ) : null}
              <div className="wk-start">
                {activeSession ? (
                  <Button variant="secondary" busy={busy} data-start-trigger={startTrigger(null)} onClick={() => startWith(null)}>
                    {ts("empty")}
                  </Button>
                ) : null}
                {start.pageError === null ? <SaveStatus state={start.state} label={ts("label")} reason={start.reason} onRetry={start.retry} onDiscard={start.discard} /> : null}
              </div>
              <h3 className="wk-subtitle">{ts("templatesTitle")}</h3>
              <TemplateList onStart={(template) => startWith(template.id)} busy={busy} headingLevel={4} />
            </Card>
          ) : null
        }
      >
        <Card title={t("listTitle")} region className="wk-day__list">
          {sessions.isPending ? (
            <Loading />
          ) : sessions.isError ? (
            <Unavailable headingLevel={3} onRetry={() => void sessions.refetch()} />
          ) : sessions.data.length === 0 ? (
            <EmptyState title={t("emptyTitle")} headingLevel={3} />
          ) : (
            <List ordered aria-label={t("listTitle")}>
              {sessions.data.map((session) => (
                <SessionRow key={session.id} session={session} firstRecord={session.id === arrival} />
              ))}
            </List>
          )}
        </Card>
      </LogLayout>

      <StartConflict start={start} onStart={() => run(lastStart.current.templateId, lastStart.current.startedOn)} returnFocus={returnFocus} />
    </div>
  );
}
