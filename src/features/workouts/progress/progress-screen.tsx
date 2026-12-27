"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import { CATALOG_HREF, exerciseHref, exerciseProgressHref } from "@/features/exercises";
import { clockText, useWorkoutFormat, workoutDayHref } from "@/features/workouts/history";
import { formatDay } from "@/shared/time";
import { PROGRESS_RANGES, type ProgressRange } from "@/shared/workouts/progress";
import { Card, EmptyState, Notice, Page, ResourceView, SegmentedControl } from "@/ui";

import type { ChartValue } from "./chart";
import { lowerIsBetter, metricFor, metricUnit, metricValues, METRICS, type ProgressMetric } from "./metrics";
import { ProgressChart } from "./progress-chart";
import { useExerciseProgress, type ShownProgress } from "./queries";

import "./progress.css";

export type ExerciseProgressScreenProps = {
  exerciseId: string;
  initialRange: ProgressRange;
  /** From the URL; checked against the exercise's record mode once it is known. */
  initialMetric: string | null;
};

/** Minutes (as the chart holds time and pace) as whole seconds. */
const minutesToSeconds = (minutes: number) => Math.round(minutes * 60);

/**
 * A value of the chart in its unit: "1,280 kg", "16 回", "30:15", "5.25 km", "5:46 /km".
 * The messages join figure and unit with a no-break space, so a wrapped summary never splits them (FIX-20).
 */
function useValueFormat() {
  const t = useTranslations("workoutProgress");
  const { number } = useWorkoutFormat();
  return (metric: ProgressMetric, value: number) => {
    switch (metricUnit(metric)) {
      case "kg":
        return t("valueKg", { value: number(value) });
      case "reps":
        return t("valueReps", { value: number(value) });
      case "clock":
        return clockText(minutesToSeconds(value));
      case "km":
        return t("valueKm", { value: number(value) });
      case "pace":
        return t("valuePace", { value: clockText(minutesToSeconds(value)) });
    }
  };
}

/** An axis value without its unit: a number, or a clock for time and pace (whole minutes on the axis). */
function useTickFormat() {
  const { number } = useWorkoutFormat();
  return (metric: ProgressMetric, value: number) => {
    const unit = metricUnit(metric);
    return unit === "clock" || unit === "pace" ? clockText(minutesToSeconds(value)) : number(value);
  };
}

/** The latest value and the best one (its latest day), for the caption: the highest, or the lowest pace (the fastest). */
function extremes(values: readonly ChartValue[], lower: boolean) {
  const latest = values.at(-1)!;
  let best = values[0]!;
  for (const v of values) if (lower ? v.value <= best.value : v.value >= best.value) best = v;
  return { latest, max: best };
}

function NumbersTable({ progress, name }: { progress: ShownProgress; name: string }) {
  const t = useTranslations("workoutProgress");
  const { day, number } = useWorkoutFormat();
  const kg = (value: number) => t("valueKg", { value: number(value) });
  const columns = METRICS[progress.recordMode];
  const sessionsColumn = progress.recordMode !== "cardio";
  const rows: Array<ShownProgress["points"][number]> = [...progress.points].reverse();
  return (
    <details className={sessionsColumn ? "wp-table" : "wp-table wp-table--cardio"}>
      <summary>{t("table.summary", { days: rows.length })}</summary>
      <div className="wp-table__scroll">
        <table>
          <caption className="sr-only">{t("table.caption", { name })}</caption>
          <thead>
            <tr>
              <th scope="col">{t("table.date")}</th>
              {columns.map((metric) => (
                <th key={metric} scope="col">
                  {/* Cardio's headers are short words, so its four columns fit 390px unbroken (WK-5). */}
                  {metric === "duration" || metric === "distance" || metric === "pace" ? t(`table.${metric}`) : t(`metric.${metric}`)}
                </th>
              ))}
              {/* Cardio has three values: five columns do not fit 390px, and the day's link opens its sessions (WK-5). */}
              {sessionsColumn ? <th scope="col">{t("table.sessions")}</th> : null}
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
                ) : "totalReps" in point ? (
                  <>
                    <td>{t("valueReps", { value: number(point.totalReps) })}</td>
                    <td>{point.maxAddedWeightKg === null ? t("noAddedWeight") : kg(point.maxAddedWeightKg)}</td>
                  </>
                ) : (
                  <>
                    <td>{clockText(point.totalDurationSeconds)}</td>
                    {point.totalDistanceM === null ? <td className="wp-table__none">{t("noDistance")}</td> : <td>{t("valueKm", { value: number(point.totalDistanceM / 1000) })}</td>}
                    {point.averagePaceSecondsPerKm === null ? (
                      <td className="wp-table__none">{t("noDistance")}</td>
                    ) : (
                      <td>{t("valuePace", { value: clockText(point.averagePaceSecondsPerKm) })}</td>
                    )}
                  </>
                )}
                {sessionsColumn ? <td>{number(point.sessionIds.length)}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function ProgressBody({ progress, metric, range }: { progress: ShownProgress; metric: ProgressMetric; range: ProgressRange }) {
  const t = useTranslations("workoutProgress");
  const { day, shortDay } = useWorkoutFormat();
  const formatValue = useValueFormat();
  const formatTick = useTickFormat();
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
    // Days exist, but none with added weight (bodyweight) or with a distance (cardio).
    chart = <EmptyState headingLevel={3} title={progress.recordMode === "cardio" ? t("noDistanceTitle") : t("noAddedTitle")} />;
  } else {
    const { latest, max } = extremes(values, lowerIsBetter(metric));
    // `all` starts at the first recorded day of any value, so switching the value keeps the same time axis.
    const span = { from: progress.from ?? progress.points[0]!.date, to: progress.today };
    chart = (
      <figure className="wp-figure ui-busy-dim">
        <ProgressChart
          values={values}
          span={span}
          formatTick={(value) => formatTick(metric, value)}
          formatDate={shortDay}
          dotLabel={(v) => t("dot", { date: day(v.date), value: formatValue(metric, v.value) })}
          dayHref={workoutDayHref}
        />
        <figcaption className="wp-summary" data-testid="progress-summary">
          <span className="sr-only">{t("chartLabel", { metric: t(`metric.${metric}`), range: t(`range.${range}`) })}: </span>
          {/* Each date with its weekday stays on one line; the messages glue labels, figures, units and separators (FIX-20). */}
          {t.rich(lowerIsBetter(metric) ? "summaryPace" : "summary", {
            days: values.length,
            latest: formatValue(metric, latest.value),
            latestDate: day(latest.date),
            max: formatValue(metric, max.value),
            maxDate: day(max.date),
            when: (chunks) => <span className="wp-summary__date">{chunks}</span>,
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

  // Back to the exercise's detail, by its title (the name) once known (UI-3). A missing exercise has no detail to go back to.
  const loadedName = progress?.exercise.name;
  const back = progress === null ? undefined : { href: exerciseHref(exerciseId), label: loadedName ? t("backToNamed", { name: loadedName }) : t("backToExercise") };

  return (
    <Page
      back={back}
      title={progress ? t("title", { name: progress.exercise.name }) : t("fallbackTitle")}
      notices={progress?.exercise.archived ? <Notice>{t("archived")}</Notice> : null}
    >
      <ResourceView query={query} loadingLabel={t("loading")} notFound={{ title: t("notFoundTitle"), backHref: CATALOG_HREF, backLabel: t("catalogLink") }}>
        {(progress) => (
          <Card className="wp-card" aria-busy={query.isPlaceholderData || undefined}>
            <div className="wp-controls">
              <SegmentedControl
                className="wp-switch wp-switch--period"
                label={t("rangeLabel")}
                options={PROGRESS_RANGES.map((value) => ({ value, label: t(`range.${value}`) }))}
                value={range}
                onChange={onRange}
              />
              <SegmentedControl
                className={`wp-switch wp-switch--${progress.recordMode}`}
                label={t("metricLabel")}
                options={METRICS[progress.recordMode].map((value) => ({ value, label: t(`metric.${value}`) }))}
                value={metric!}
                onChange={onMetric}
              />
            </div>
            <Notice plain className="wp-hint">{t(`metricHint.${metric!}`)}</Notice>
            {/* While another period loads, the previous one stays on screen (placeholder data). */}
            <ProgressBody progress={progress} metric={metric!} range={progress.range} />
          </Card>
        )}
      </ResourceView>
    </Page>
  );
}
