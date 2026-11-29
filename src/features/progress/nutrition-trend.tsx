"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";

import { formatNutrient } from "@/features/foods";
import { TREND_NUTRIENTS, type NutritionTrend, type TrendNutrient } from "@/shared/nutrition-trend";
import type { ProgressRange } from "@/shared/workouts/progress";
import { Card, EmptyState, Loading, SegmentedControl, Unavailable } from "@/ui";

import { useProgressFormat } from "./format";
import { targetSteps, type TrendValue } from "./geometry";
import { useNutritionTrend } from "./queries";
import { TrendChart } from "./trend-chart";

export const MEALS_DAY_HREF = (date: string) => `/meals/${date}`;

function useNutrientValue() {
  const t = useTranslations("progressScreen.nutrition");
  const locale = useLocale();
  // `null`: no entry of the day has the value. "No data", never 0 (spec 7.2).
  // Rounded as the meals screen shows intake (whole kcal, 0.1 g; QA-3).
  return (nutrient: TrendNutrient, value: number | null) =>
    value === null ? t("noData") : t(nutrient === "calories" ? "kcal" : "grams", { value: formatNutrient(value, nutrient, locale)! });
}

function NumbersTable({ trend }: { trend: NutritionTrend }) {
  const t = useTranslations("progressScreen.nutrition");
  const { numericDay } = useProgressFormat();
  const valueOf = useNutrientValue();
  const rows = [...trend.days].reverse();
  return (
    <details className="pg-table">
      <summary>{t("table.summary", { days: rows.length })}</summary>
      <div className="pg-table__scroll">
        <table>
          <caption className="sr-only">{t("table.caption")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("table.date")}</th>
              {TREND_NUTRIENTS.map((nutrient) => (
                <th scope="col" key={nutrient}>
                  {t(`nutrient.${nutrient}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.date} data-date={row.date}>
                <th scope="row">
                  <Link href={MEALS_DAY_HREF(row.date)} prefetch={false}>
                    {numericDay(row.date)}
                  </Link>
                </th>
                {TREND_NUTRIENTS.map((nutrient) => {
                  const total = row.totals[nutrient];
                  return (
                    <td key={nutrient} data-nutrient={nutrient}>
                      {t("cell", {
                        value: valueOf(nutrient, total.value),
                        target: row.target ? t("targetValue", { value: valueOf(nutrient, row.target[nutrient]) }) : t("noTarget"),
                      })}
                      {total.complete || total.value === null ? null : <span className="pg-partial">{t("partial")}</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function NutritionBody({ trend, nutrient, range }: { trend: NutritionTrend; nutrient: TrendNutrient; range: ProgressRange }) {
  const t = useTranslations("progressScreen");
  const { day, shortDay, number } = useProgressFormat();
  const valueOf = useNutrientValue();

  if (trend.days.length === 0) {
    return (
      <EmptyState
        headingLevel={4}
        title={t("nutrition.emptyTitle")}
        action={
          <Link className="ui-button ui-button--primary" href="/meals">
            {t("nutrition.emptyAction")}
          </Link>
        }
      />
    );
  }

  // `all` starts at the first recorded day; a fixed period keeps its whole span.
  const span = { from: range === "all" ? trend.days[0]!.date : trend.from, to: trend.to };
  // A day with nothing known gets no dot (it is not 0); the table and the caption say "No data".
  const values: TrendValue[] = trend.days.flatMap((d) => {
    const total = d.totals[nutrient];
    return total.value === null ? [] : [{ date: d.date, value: total.value, partial: !total.complete }];
  });
  const targets = targetSteps(trend.targets, span, (set) => set[nutrient]);
  const latestKnown = [...trend.days].reverse().find((d) => d.totals[nutrient].value !== null);
  const partialDays = values.filter((v) => v.partial).length;
  const noDataDays = trend.days.length - values.length;
  const name = t(`nutrition.nutrient.${nutrient}`);
  return (
    <>
      <figure className="pg-figure">
        <TrendChart
          values={values}
          targets={targets}
          span={span}
          zero
          formatTick={number}
          formatDate={shortDay}
          dotLabel={(v) => t("nutrition.dot", { date: day(v.date), value: valueOf(nutrient, v.value) }) + (v.partial ? ` (${t("nutrition.partial")})` : "")}
          dayHref={MEALS_DAY_HREF}
          testId="nutrition-chart"
        />
        <ul className="pg-legend" aria-hidden="true">
          <li className="pg-legend__item pg-legend__item--value">{t("nutrition.legendIntake")}</li>
          <li className="pg-legend__item pg-legend__item--target">{t("nutrition.legendTarget")}</li>
          {partialDays > 0 ? <li className="pg-legend__item pg-legend__item--partial">{t("nutrition.legendPartial")}</li> : null}
        </ul>
        <figcaption className="pg-summary sr-only" data-testid="nutrition-summary">
          <span className="sr-only">{t("nutrition.chartLabel", { nutrient: name, range: t(`range.${range}`) })}: </span>
          {latestKnown
            ? t("nutrition.summary", {
                // Days with records, as the table counts them (a "No data" day is recorded too).
                days: trend.days.length,
                date: day(latestKnown.date),
                value: valueOf(nutrient, latestKnown.totals[nutrient].value),
                target: latestKnown.target ? t("nutrition.targetValue", { value: valueOf(nutrient, latestKnown.target[nutrient]) }) : t("nutrition.noTarget"),
              })
            : t("nutrition.summaryAllNoData", { nutrient: name })}
          {partialDays > 0 ? t("nutrition.summaryPartial", { days: partialDays }) : null}
          {latestKnown && noDataDays > 0 ? t("nutrition.summaryNoData", { days: noDataDays, nutrient: name }) : null}
        </figcaption>
      </figure>
      {/* Nothing known in the period: no dot to see, so the screen says so (the caption is for screen readers). */}
      {latestKnown ? null : <p className="pg-note">{t("nutrition.noData")}</p>}
      <NumbersTable trend={trend} />
    </>
  );
}

export type NutritionTrendCardProps = {
  period: { from: string; to: string };
  range: ProgressRange;
  nutrient: TrendNutrient;
  onNutrient: (nutrient: TrendNutrient) => void;
};

/**
 * Calories and PFC trend (spec 7.7): one nutrient at a time (the choice is in the
 * URL), each day's intake as a dot (hollow when known values only) and the target in
 * force that day as a stepped line; the table lists all four with their
 * targets. Carries the spec 15 disclaimer for nutrition totals.
 */
export function NutritionTrendCard({ period, range, nutrient, onNutrient }: NutritionTrendCardProps) {
  const t = useTranslations("progressScreen");
  // The meals area's one-sentence spec 15 note (UX-3), the same words wherever nutrition totals are shown.
  const tMeals = useTranslations("meals");
  const query = useNutritionTrend(period.from, period.to);
  const trend = query.data;
  return (
    <Card title={t("nutrition.title")} headingLevel={3} region className="pg-card ui-area--meal" data-testid="nutrition-trend" aria-busy={query.isPlaceholderData || undefined}>
      <div className="pg-controls pg-controls--nutrients">
        <SegmentedControl
          label={t("nutrition.nutrientLabel")}
          options={TREND_NUTRIENTS.map((value) => ({ value, label: t(`nutrition.nutrient.${value}`) }))}
          value={nutrient}
          onChange={onNutrient}
        />
      </div>
      {query.isPending ? (
        <Loading label={t("loading")} />
      ) : !trend ? (
        <Unavailable description={t("unavailableBody")} onRetry={() => void query.refetch()} />
      ) : (
        <NutritionBody trend={trend} nutrient={nutrient} range={range} />
      )}
      {trend && query.isError ? <Unavailable description={t("unavailableBody")} onRetry={() => void query.refetch()} /> : null}
      <p className="pg-links">
        <Link className="ui-button ui-button--secondary" href="/meals/targets">
          {t("nutrition.targetsLink")}
        </Link>
      </p>
      <p className="pg-disclaimer">{tMeals("disclaimerNote")}</p>
    </Card>
  );
}
