"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";

import { exerciseProgressHref } from "@/features/exercises";
import type { HistoryExercise, HistorySession } from "@/shared/workouts/progress";
import { roundKg } from "@/shared/workouts/progress";
import { Button, EmptyState, Loading, Unavailable } from "@/ui";

import { useWorkoutFormat } from "./format";
import { useWorkoutHistory } from "./queries";
import { workoutDayHref } from "./routes";

import "./history.css";

export type WorkoutHistoryListProps = {
  /** Level of each session's heading (the date). */
  headingLevel?: 2 | 3;
};

function ExerciseLine({ exercise }: { exercise: HistoryExercise }) {
  const t = useTranslations("workoutHistory");
  const { number } = useWorkoutFormat();
  const name = exercise.name;
  const amount =
    exercise.workingSets === 0
      ? t("noWorkingSets")
      : [
          t("workingSets", { count: exercise.workingSets }),
          exercise.recordMode === "weighted" ? t("volume", { value: number(exercise.totalVolumeKg ?? 0) }) : t("reps", { value: number(exercise.totalReps ?? 0) }),
        ].join(" · ");
  return (
    <li className="wh-exercise">
      {exercise.exerciseId ? (
        <Link className="wh-exercise__name" href={exerciseProgressHref(exercise.exerciseId)} aria-label={t("progressLink", { name })}>
          {name}
        </Link>
      ) : (
        <span className="wh-exercise__name">{name}</span>
      )}
      <span className="wh-exercise__amount">{amount}</span>
    </li>
  );
}

function SessionItem({ session, headingLevel }: { session: HistorySession; headingLevel: 2 | 3 }) {
  const t = useTranslations("workoutHistory");
  const { day, number } = useWorkoutFormat();
  const Heading = `h${headingLevel}` as const;
  const hours = Math.floor(session.durationSeconds / 3600);
  const minutes = Math.floor((session.durationSeconds % 3600) / 60);
  const volume = roundKg(session.exercises.reduce((sum, e) => sum + (e.totalVolumeKg ?? 0), 0));
  const hasWeighted = session.exercises.some((e) => e.recordMode === "weighted" && e.workingSets > 0);
  return (
    <li className="wh-session" data-session-id={session.id}>
      <div className="wh-session__header">
        <Heading className="wh-session__date">
          <Link href={workoutDayHref(session.date)} aria-label={t("openDay", { date: day(session.date) })} prefetch={false}>
            {day(session.date)}
          </Link>
        </Heading>
        <span className="wh-session__duration">{t("duration", { hours, minutes })}</span>
      </div>
      <p className="wh-session__name">{session.name || t("untitled")}</p>
      {hasWeighted ? <p className="wh-session__volume">{t("sessionVolume", { value: number(volume) })}</p> : null}
      <ul className="wh-exercises">
        {session.exercises.map((exercise, index) => (
          <ExerciseLine key={index} exercise={exercise} />
        ))}
      </ul>
    </li>
  );
}

/**
 * Completed sessions, newest first (spec 6.6 History), a page at a time. Each
 * date opens that day's record (`/workouts/<date>`), where a session is
 * viewed, corrected and deleted; each exercise opens its progress. Read
 * states: loading, empty with the next action, unavailable with retry, and a
 * failed refetch or next page keeps the list on screen.
 */
export function WorkoutHistoryList({ headingLevel = 2 }: WorkoutHistoryListProps) {
  const t = useTranslations("workoutHistory");
  const query = useWorkoutHistory();

  if (query.isPending) return <Loading label={t("loading")} />;
  if (query.isError && !query.data) return <Unavailable description={t("unavailableBody")} onRetry={() => void query.refetch()} />;

  const sessions = query.data!.pages.flatMap((page) => page.items);
  if (sessions.length === 0) {
    return (
      <EmptyState
        title={t("emptyTitle")}
        headingLevel={headingLevel}
        action={
          <Link className="ui-button ui-button--primary" href="/workouts">
            {t("emptyAction")}
          </Link>
        }
      />
    );
  }
  return (
    <div className="wh-list">
      <ul className="wh-sessions" aria-label={t("listLabel")}>
        {sessions.map((session) => (
          <SessionItem key={session.id} session={session} headingLevel={headingLevel} />
        ))}
      </ul>
      {query.isError ? (
        <Unavailable description={t("unavailableBody")} onRetry={() => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())} />
      ) : null}
      {query.hasNextPage && !query.isFetchNextPageError ? (
        <Button variant="secondary" onClick={() => void query.fetchNextPage()} busy={query.isFetchingNextPage}>
          {query.isFetchingNextPage ? t("loadingMore") : t("loadMore")}
        </Button>
      ) : null}
    </div>
  );
}
