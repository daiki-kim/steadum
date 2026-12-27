"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";

import { exerciseProgressHref } from "@/features/exercises";
import type { HistoryExercise, HistorySession } from "@/shared/workouts/progress";
import { roundKg } from "@/shared/workouts/progress";
import { Button, EmptyState, List, ListRow, Loading, Unavailable } from "@/ui";

import { clockText, useWorkoutFormat } from "./format";
import { useWorkoutHistory } from "./queries";
import { workoutDayHref } from "./routes";

import "./history.css";

export type WorkoutHistoryListProps = {
  /** Level of each session's heading (the date). */
  headingLevel?: 2 | 3;
};

/** "2 entries · 45:30 · 10.5 km": the recorded entries, their total time and their total distance when any has one. */
function cardioAmount(exercise: HistoryExercise, t: ReturnType<typeof useTranslations<"workoutHistory">>, number: (value: number) => string): string {
  return [
    t("cardioEntries", { count: exercise.workingSets }),
    clockText(exercise.totalDurationSeconds ?? 0),
    exercise.totalDistanceM === null ? null : t("distance", { value: number(exercise.totalDistanceM / 1000) }),
  ]
    .filter((part) => part !== null)
    .join(" · ");
}

function ExerciseLine({ exercise }: { exercise: HistoryExercise }) {
  const t = useTranslations("workoutHistory");
  const { number } = useWorkoutFormat();
  const name = exercise.name;
  const amount =
    exercise.workingSets === 0
      ? t("noWorkingSets")
      : exercise.recordMode === "cardio"
        ? cardioAmount(exercise, t, number)
        : [
            t("workingSets", { count: exercise.workingSets }),
            exercise.recordMode === "weighted" ? t("volume", { value: number(exercise.totalVolumeKg ?? 0) }) : t("reps", { value: number(exercise.totalReps ?? 0) }),
          ].join(" · ");
  // A cardio exercise has no progress chart yet (WK-5): its name is not a link to it.
  const progress = exercise.exerciseId !== null && exercise.recordMode !== "cardio";
  return (
    <li className="wh-exercise">
      {progress && exercise.exerciseId ? (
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
  const hours = Math.floor(session.durationSeconds / 3600);
  const minutes = Math.floor((session.durationSeconds % 3600) / 60);
  const volume = roundKg(session.exercises.reduce((sum, e) => sum + (e.totalVolumeKg ?? 0), 0));
  const hasWeighted = session.exercises.some((e) => e.recordMode === "weighted" && e.workingSets > 0);
  return (
    <ListRow
      data-session-id={session.id}
      titleAs={`h${headingLevel}`}
      title={
        <Link href={workoutDayHref(session.date)} aria-label={t("openDay", { date: day(session.date) })} prefetch={false}>
          {day(session.date)}
        </Link>
      }
      aside={t("duration", { hours, minutes })}
      meta={[session.name || t("untitled"), hasWeighted ? t("sessionVolume", { value: number(volume) }) : null]}
      nested={
        <ul className="wh-exercises">
          {session.exercises.map((exercise, index) => (
            <ExerciseLine key={index} exercise={exercise} />
          ))}
        </ul>
      }
    />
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
  if (query.isError && !query.data) return <Unavailable onRetry={() => void query.refetch()} />;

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
      <List columns={2} aria-label={t("listLabel")}>
        {sessions.map((session) => (
          <SessionItem key={session.id} session={session} headingLevel={headingLevel} />
        ))}
      </List>
      {query.isError ? (
        <Unavailable onRetry={() => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())} />
      ) : null}
      {query.hasNextPage && !query.isFetchNextPageError ? (
        <Button variant="secondary" onClick={() => void query.fetchNextPage()} busy={query.isFetchingNextPage}>
          {query.isFetchingNextPage ? t("loadingMore") : t("loadMore")}
        </Button>
      ) : null}
    </div>
  );
}
