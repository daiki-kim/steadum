"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { formatBodyFat, withBodyUnit } from "@/features/body";
import { fetchGoals, goalsKey } from "@/features/goals";
import type { BodyTrend, TrendSummary } from "@/shared/body";
import { formatDay } from "@/shared/time";
import type { ProgressRange } from "@/shared/workouts/progress";
import { Card, EmptyState, Loading, Notice, Unavailable } from "@/ui";

import { useProgressFormat } from "./format";
import type { Span, TargetStep, TrendValue } from "./geometry";
import { useBodyTrend } from "./queries";
import { TrendChart } from "./trend-chart";

export const BODY_HREF = "/progress/body";

type Series = "weight" | "bodyFat";

function useBodyValue() {
  const { number, signed } = useProgressFormat();
  // The one body fat form of every screen (FIX-28), and kg the same way.
  const withUnit = (series: Series, value: string) => (series === "weight" ? withBodyUnit(value, "kg") : formatBodyFat(value));
  return {
    value: (series: Series, value: number) => withUnit(series, number(value)),
    change: (series: Series, value: number) => withUnit(series, signed(value)),
  };
}

/** Start value, latest value and change of one series in the period (spec 8.2). */
function Figures({ series, summary }: { series: Series; summary: NonNullable<TrendSummary> }) {
  const t = useTranslations("progressScreen.body");
  const { shortDay } = useProgressFormat();
  const fmt = useBodyValue();
  return (
    <dl className="pg-figures" data-testid={`body-${series}-figures`}>
      <div className="pg-figures__item">
        <dt>{t("start")}</dt>
        <dd data-testid={`body-${series}-start`}>{fmt.value(series, summary.start.value)}</dd>
        <dd className="pg-figures__date">{shortDay(summary.start.date)}</dd>
      </div>
      <div className="pg-figures__item">
        <dt>{t("latest")}</dt>
        <dd data-testid={`body-${series}-latest`}>{fmt.value(series, summary.latest.value)}</dd>
        <dd className="pg-figures__date">{shortDay(summary.latest.date)}</dd>
      </div>
      <div className="pg-figures__item">
        <dt>{t("change")}</dt>
        <dd data-testid={`body-${series}-change`}>{fmt.change(series, summary.change)}</dd>
      </div>
    </dl>
  );
}

function SeriesChart({
  series,
  values,
  summary,
  target,
  goalStart,
  span,
  range,
}: {
  series: Series;
  values: TrendValue[];
  summary: TrendSummary;
  target: number | null;
  /** The day the active goal started (its line spans the whole period, so the caption says so). */
  goalStart: string | null;
  span: Span;
  range: ProgressRange;
}) {
  const t = useTranslations("progressScreen");
  const { day, shortDay, number } = useProgressFormat();
  const fmt = useBodyValue();
  const name = t(`body.${series}`);
  if (values.length === 0 || !summary) {
    return (
      <section className="pg-series" aria-label={name}>
        <h4 className="pg-series__title">{name}</h4>
        <Notice plain>{t("body.noBodyFat")}</Notice>
      </section>
    );
  }
  const targets: TargetStep[] = target === null ? [] : [{ from: span.from, to: span.to, value: target }];
  return (
    <section className="pg-series" aria-label={name}>
      <h4 className="pg-series__title">{name}</h4>
      <Figures series={series} summary={summary} />
      <figure className={`pg-figure pg-figure--${series} ui-busy-dim`}>
        <TrendChart
          values={values}
          targets={targets}
          span={span}
          zero={false}
          formatTick={number}
          formatDate={shortDay}
          dotLabel={(v) => t("body.dot", { date: day(v.date), value: fmt.value(series, v.value) })}
          testId={`body-${series}-chart`}
        />
        <ul className="pg-legend" aria-hidden="true">
          <li className="pg-legend__item pg-legend__item--value">{t("body.legendValue")}</li>
          {target === null ? null : <li className="pg-legend__item pg-legend__item--target">{t("body.legendTarget")}</li>}
        </ul>
        <figcaption className="pg-summary sr-only" data-testid={`body-${series}-summary`}>
          <span className="sr-only">{t("body.chartLabel", { series: name, range: t(`range.${range}`) })}: </span>
          {t("body.summary", {
            days: values.length,
            start: fmt.value(series, summary.start.value),
            startDate: day(summary.start.date),
            latest: fmt.value(series, summary.latest.value),
            latestDate: day(summary.latest.date),
            change: fmt.change(series, summary.change),
          })}
          {target === null || goalStart === null ? null : t("body.summaryTarget", { target: fmt.value(series, target), date: day(goalStart) })}
        </figcaption>
      </figure>
    </section>
  );
}

function NumbersTable({ trend }: { trend: BodyTrend }) {
  const t = useTranslations("progressScreen.body");
  const fmt = useBodyValue();
  const rows = [...trend.points].reverse();
  return (
    <details className="pg-table">
      <summary>{t("table.summary", { days: rows.length })}</summary>
      <div className="pg-table__scroll">
        <table>
          <caption className="sr-only">{t("table.caption")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("table.date")}</th>
              <th scope="col">{t("weight")}</th>
              <th scope="col">{t("bodyFat")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.date} data-date={row.date}>
                <th scope="row">{formatDay(row.date)}</th>
                <td>{fmt.value("weight", row.weightKg)}</td>
                <td>{row.bodyFatPercent === null ? t("table.none") : fmt.value("bodyFat", row.bodyFatPercent)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export type BodyTrendCardProps = { period: { from: string; to: string }; range: ProgressRange };

/**
 * Weight and body fat trend (spec 8.2): per series the period's start value, latest value and change,
 * the recorded days as dots, and the active body goal's target as a line
 * (spec 9). Days without a body fat % are left out of that series, not drawn at 0.
 */
export function BodyTrendCard({ period, range }: BodyTrendCardProps) {
  const t = useTranslations("progressScreen");
  const tPage = useTranslations("pages.progress");
  const query = useBodyTrend(period.from, period.to);
  const goals = useQuery({ queryKey: goalsKey, queryFn: fetchGoals });
  const trend = query.data;
  const active = goals.data?.active ?? null;

  let body;
  if (query.isPending) body = <Loading label={t("loading")} />;
  else if (!trend) body = <Unavailable headingLevel={4} onRetry={() => void query.refetch()} />;
  else if (trend.points.length === 0) {
    body = (
      <EmptyState
        headingLevel={4}
        title={t("body.emptyTitle")}
        action={
          <Link className="ui-button ui-button--primary" href={BODY_HREF}>
            {tPage("bodyLink")}
          </Link>
        }
      />
    );
  } else {
    const span = { from: range === "all" ? trend.points[0]!.date : trend.from, to: trend.to };
    const weights = trend.points.map((p) => ({ date: p.date, value: p.weightKg }));
    const fats = trend.points.flatMap((p) => (p.bodyFatPercent === null ? [] : [{ date: p.date, value: p.bodyFatPercent }]));
    body = (
      <>
        {goals.data && !active ? <Notice plain>{t("body.noGoal")}</Notice> : null}
        <SeriesChart series="weight" values={weights} summary={trend.weight} target={active?.targetWeightKg ?? null} goalStart={active?.startedOn ?? null} span={span} range={range} />
        <SeriesChart series="bodyFat" values={fats} summary={trend.bodyFat} target={active?.targetBodyFatPercent ?? null} goalStart={active?.startedOn ?? null} span={span} range={range} />
        <NumbersTable trend={trend} />
        <p className="pg-links">
          <Link className="ui-button ui-button--secondary" href={BODY_HREF}>
            {tPage("bodyLink")}
          </Link>
        </p>
      </>
    );
  }
  return (
    <Card title={t("body.title")} headingLevel={3} region className="pg-card" data-testid="body-trend" aria-busy={query.isPlaceholderData || undefined}>
      {body}
      {trend && query.isError ? <Unavailable headingLevel={4} onRetry={() => void query.refetch()} /> : null}
    </Card>
  );
}
