"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import { CATALOG_HREF, exerciseHref, exerciseProgressHref } from "@/features/exercises";
import { useWorkoutFormat, workoutDayHref } from "@/features/workouts/history";
import { formatDay } from "@/shared/time";
import { PROGRESS_RANGES, type ExerciseProgress, type ProgressRange } from "@/shared/workouts/progress";
import { Card, EmptyState, Loading, SegmentedControl, Unavailable } from "@/ui";

import type { ChartValue } from "./chart";
import { isKgMetric, metricFor, metricValues, METRICS, type ProgressMetric } from "./metrics";
import { ProgressChart } from "./progress-chart";
import { useExerciseProgress } from "./queries";

import "./progress.css";

export type ExerciseProgressScreenProps = {
  exerciseId: string;
  initialRange: ProgressRange;
  /** From the URL; checked against the exercise's record mode once it is known. */
  initialMetric: string | null;
};

function useValueFormat() {
  const t = useTranslations("workoutProgress");
  const { number } = useWorkoutFormat();
  return (metric: ProgressMetric, value: number) => (isKgMetric(metric) ? t("valueKg", { value: number(value) }) : t("valueReps", { value: number(value) }));
}

/** The latest value and the highest one (its latest day), for the caption. */
function extremes(values: readonly ChartValue[]) {
  const latest = values.at(-1)!;
  let max = values[0]!;
  for (const v of values) if (v.value >= max.value) max = v;
  return { latest, max };
}

function NumbersTable({ progress, name }: { progress: ExerciseProgress; name: string }) {
  const t = useTranslations("workoutProgress");
  const { day, number } = useWorkoutFormat();
  const kg = (value: number) => t("valueKg", { value: number(value) });
  const weighted = progress.recordMode === "weighted";
  const rows = [...progress.points].reverse();
  return (
    <details className="wp-table">
      <summary>{t("table.summary", { days: rows.length })}</summary>
      <div className="wp-table__scroll">
        <table>
          <caption className="sr-only">{t("table.caption", { name })}</caption>
          <thead>
            <tr>
              <th scope="col">{t("table.date")}</th>
              <th scope="col">{weighted ? t("metric.volume") : t("metric.reps")}</th>
              <th scope="col">{weighted ? t("metric.maxWeight") : t("metric.maxAdded")}</th>
              <th scope="col">{t("table.sessions")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((point) => (
              <tr key={point.date} data-date={point.date}>
                <th scope="row">
                  <Link href={workoutDayHref(point.date)} prefetch={false} aria-label={t("table.openDay", { date: day(point.date) })}>
                    {formatDay(point.date)}
                  </Link>
                </th>
                {"totalVolumeKg" in point ? (
                  <>
                    <td>{kg(point.totalVolumeKg)}</td>
                    <td>{kg(point.maxWeightKg)}</td>
                  </>
                ) : (
                  <>
                    <td>{t("valueReps", { value: number(point.totalReps) })}</td>
                    <td>{point.maxAddedWeightKg === null ? t("noAddedWeight") : kg(point.maxAddedWeightKg)}</td>
                  </>
                )}
                <td>{number(point.sessionIds.length)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function ProgressBody({ progress, metric, range }: { progress: ExerciseProgress; metric: ProgressMetric; range: ProgressRange }) {
  const t = useTranslations("workoutProgress");
  const { day, shortDay, number } = useWorkoutFormat();
  const formatValue = useValueFormat();
  const name = progress.exercise.name;
  const values = metricValues(progress, metric);

  if (progress.points.length === 0) {
    return (
      <EmptyState
        headingLevel={3}
        title={t("emptyTitle")}
        description={range === "all" ? undefined : t("emptyBodyRange")}
        action={
          <Link className="ui-button ui-button--primary" href="/workouts">
            {t("emptyAction")}
          </Link>
        }
      />
    );
  }

  let chart: ReactNode;
  if (values.length === 0) {
    // Bodyweight days exist, but none with added weight.
    chart = <EmptyState headingLevel={3} title={t("noAddedTitle")} />;
  } else {
    const { latest, max } = extremes(values);
    // `all` starts at the first recorded day of any value, so switching the value keeps the same time axis.
    const span = { from: progress.from ?? progress.points[0]!.date, to: progress.today };
    chart = (
      <figure className="wp-figure">
        <ProgressChart
          values={values}
          span={span}
          formatTick={(value) => number(value)}
          formatDate={shortDay}
          dotLabel={(v) => t("dot", { date: day(v.date), value: formatValue(metric, v.value) })}
          dayHref={workoutDayHref}
        />
        <figcaption className="wp-summary" data-testid="progress-summary">
          <span className="sr-only">{t("chartLabel", { metric: t(`metric.${metric}`), range: t(`range.${range}`) })}: </span>
          {t("summary", {
            days: values.length,
            latest: formatValue(metric, latest.value),
            latestDate: day(latest.date),
            max: formatValue(metric, max.value),
            maxDate: day(max.date),
          })}
        </figcaption>
      </figure>
    );
  }
  return (
    <>
      {chart}
      <NumbersTable progress={progress} name={name} />
    </>
  );
}

/**
 * `/workouts/exercises/[id]/progress`: Exercise progress (spec 6.7). The period
 * and the value shown live in the URL query (`?range=&metric=`), written with
 * `history.replaceState` like the catalog filters, so a reload keeps them.
 * Read states: loading, not found (the same for unknown and other users'
 * exercises), unavailable with retry, empty with the next action; a failed
 * refetch keeps the chart and shows the retry below it.
 */
export function ExerciseProgressScreen({ exerciseId, initialRange, initialMetric }: ExerciseProgressScreenProps) {
  const t = useTranslations("workoutProgress");
  const [range, setRange] = useState(initialRange);
  const [metricChoice, setMetricChoice] = useState(initialMetric);
  const query = useExerciseProgress(exerciseId, range);
  const progress = query.data;
  const metric = progress ? metricFor(progress.recordMode, metricChoice) : null;

  const writeUrl = (nextRange: ProgressRange, nextMetric: string | null) => {
    const params = new URLSearchParams({ range: nextRange });
    if (nextMetric) params.set("metric", nextMetric);
    window.history.replaceState(window.history.state, "", `${exerciseProgressHref(exerciseId)}?${params}`);
  };
  const onRange = (next: ProgressRange) => {
    setRange(next);
    writeUrl(next, metric);
  };
  const onMetric = (next: ProgressMetric) => {
    setMetricChoice(next);
    writeUrl(range, next);
  };

  const back = (
    <Link className="wp-back" href={exerciseHref(exerciseId)}>
      <span aria-hidden="true">←</span> {t("backToExercise")}
    </Link>
  );

  if (query.isPending) {
    return (
      <>
        {back}
        <h1 className="ui-page-title">{t("fallbackTitle")}</h1>
        <Loading label={t("loading")} />
      </>
    );
  }
  if (progress === null) {
    return (
      <>
        <h1 className="ui-page-title">{t("fallbackTitle")}</h1>
        <EmptyState
          title={t("notFoundTitle")}
          description={t("notFoundBody")}
          action={
            <Link className="ui-button ui-button--secondary" href={CATALOG_HREF}>
              {t("catalogLink")}
            </Link>
          }
        />
      </>
    );
  }
  if (!progress) {
    return (
      <>
        {back}
        <h1 className="ui-page-title">{t("fallbackTitle")}</h1>
        <Unavailable description={t("unavailableBody")} onRetry={() => void query.refetch()} />
      </>
    );
  }

  const name = progress.exercise.name;
  // While another period loads, the previous one stays on screen (placeholder data).
  const shownRange = progress.range;
  return (
    <>
      {back}
      <h1 className="ui-page-title">{t("title", { name })}</h1>
      {progress.exercise.archived ? <p className="wp-note">{t("archived")}</p> : null}
      <Card className="wp-card" aria-busy={query.isPlaceholderData || undefined}>
        <div className="wp-controls">
          <SegmentedControl
            label={t("rangeLabel")}
            options={PROGRESS_RANGES.map((value) => ({ value, label: t(`range.${value}`) }))}
            value={range}
            onChange={onRange}
          />
          <SegmentedControl
            label={t("metricLabel")}
            options={METRICS[progress.recordMode].map((value) => ({ value, label: t(`metric.${value}`) }))}
            value={metric!}
            onChange={onMetric}
          />
        </div>
        <p className="wp-hint">{t(`metricHint.${metric!}`)}</p>
        <ProgressBody progress={progress} metric={metric!} range={shownRange} />
      </Card>
      {query.isError ? <Unavailable description={t("unavailableBody")} onRetry={() => void query.refetch()} /> : null}
    </>
  );
}
