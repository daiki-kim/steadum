"use client";

import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { useRef } from "react";

import { useDayText } from "@/client/use-day-text";

import { addDays } from "@/shared/time";
import { Button, Card, EmptyState, Loading, Unavailable } from "@/ui";
import { PageError, SaveStatus } from "@/ui/save";

import { START_SLOT, useJobs } from "./jobs";
import { sessionStats, startConflictOf, type WorkoutSession } from "./model";
import { useActiveSession, useDaySessions } from "./queries";
import { sessionHref, WORKOUTS_HREF, workoutDayHref } from "./routes";
import { StartConflict, startTrigger, TemplateList, useStart } from "./start";
import { useToday } from "./time";

import "./session.css";

function SessionRow({ session }: { session: WorkoutSession }) {
  const t = useTranslations("workouts.day");
  const ts = useTranslations("workouts.session");
  const format = useFormatter();
  const stats = sessionStats(session);
  const name = session.name || ts("untitled");
  return (
    <li>
      <Link className="wk-day-row" href={sessionHref(session.id)}>
        <span className="wk-day-row__name">{name}</span>
        <span className="wk-day-row__meta">
          <span className={["wk-badge", session.status === "active" && "wk-badge--live"].filter(Boolean).join(" ")}>
            {session.status === "active" ? ts("status.active") : ts("status.completed")}
          </span>
          {format.dateTime(new Date(session.startedAt), { timeStyle: "short" })}
          {session.durationSeconds !== null ? ` · ${ts("summary.minutes", { minutes: Math.floor(session.durationSeconds / 60) })}` : ""}
        </span>
        <span className="wk-day-row__meta">
          {t("rowStats", { exercises: stats.exercises, sets: stats.workingSets })}
          {stats.volumeKg > 0 ? ` · ${format.number(stats.volumeKg)} kg` : ""}
          {stats.bodyweightReps > 0 ? ` · ${ts("summary.reps", { reps: stats.bodyweightReps })}` : ""}
        </span>
        <span className="wk-day-row__action">{session.status === "active" ? t("resume") : t("open")}</span>
      </Link>
    </li>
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
  const format = useFormatter();
  const dayText = useDayText();
  const startJobs = useJobs(START_SLOT);
  const today = useToday(serverToday, startJobs.length > 0);
  const date = fixedDate ?? today;
  const isToday = date === today;
  const sessions = useDaySessions(date);
  const active = useActiveSession();
  const { start, run, returnFocus } = useStart();
  const lastTemplate = useRef<string | null>(null);
  const startWith = (templateId: string | null) => {
    lastTemplate.current = templateId;
    run(templateId);
  };
  const conflict = startConflictOf(startJobs, START_SLOT);
  const busy = start.state === "saving" || start.state === "retrying";
  const dateLabel = dayText(date);
  const activeSession = active.data ?? null;

  const primary = !isToday ? null : activeSession ? (
    <Link className="ui-button ui-button--primary wk-primary" href={sessionHref(activeSession.id)}>
      {t("resumeActive")}
    </Link>
  ) : (
    <Button className="wk-primary" busy={busy} data-start-trigger={startTrigger(null)} onClick={() => startWith(null)}>
      {ts("empty")}
    </Button>
  );

  return (
    <div className={["wk-page", isToday && "wk-page--floating-action"].filter(Boolean).join(" ")}>
      <div className="wk-header">
        <div>
          <h1 className="ui-page-title wk-title">{t("title")}</h1>
          <p className="wk-date">
            <span className="wk-eyebrow">{isToday ? t("today") : t("otherDay")}</span> {dateLabel}
          </p>
          <nav className="wk-day-nav" aria-label={t("dayNav")}>
            <Link className="wk-day-nav__link" href={workoutDayHref(addDays(date, -1))}>
              <span aria-hidden="true">←</span> {t("previous")}
            </Link>
            {isToday ? null : (
              <Link className="wk-day-nav__link" href={WORKOUTS_HREF}>
                {t("backToToday")}
              </Link>
            )}
            {isToday ? null : (
              <Link className="wk-day-nav__link" href={workoutDayHref(addDays(date, 1))}>
                {t("next")} <span aria-hidden="true">→</span>
              </Link>
            )}
          </nav>
        </div>
        {primary}
      </div>

      {start.pageError && !conflict ? <PageError kind={start.pageError} onDismiss={start.discard} /> : null}

      <div className="wk-day">
        {isToday ? (
          <Card title={ts("title")} region feature className="wk-day__start">
            {activeSession ? (
              <div className="wk-active">
                <p className="wk-active__label">{t("activeLabel")}</p>
                <p className="wk-active__name">{activeSession.name || format.dateTime(new Date(activeSession.startedAt), { dateStyle: "medium", timeStyle: "short" })}</p>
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
            <TemplateList onStart={(template) => startWith(template.id)} busy={busy} />
          </Card>
        ) : null}

        <Card title={t("listTitle")} region className="wk-day__list">
          {sessions.isPending ? (
            <Loading />
          ) : sessions.isError ? (
            <Unavailable description={t("unavailableBody")} onRetry={() => void sessions.refetch()} />
          ) : sessions.data.length === 0 ? (
            <EmptyState title={t("emptyTitle")} headingLevel={3} />
          ) : (
            <ol className="wk-day-list" aria-label={t("listTitle")}>
              {sessions.data.map((session) => (
                <SessionRow key={session.id} session={session} />
              ))}
            </ol>
          )}
        </Card>
      </div>

      <StartConflict start={start} onStart={() => run(lastTemplate.current)} returnFocus={returnFocus} />
    </div>
  );
}
