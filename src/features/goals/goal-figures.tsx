"use client";

import { useTranslations } from "next-intl";

import { useOwnerToday } from "@/client/use-owner-today";

import { goalProgress, type BodyGoal, type BodyGoalsView, type GoalSeries } from "@/shared/goals";

import { useGoalFormat } from "./format";

type SeriesProps = {
  name: string;
  unit: "kg" | "%";
  series: GoalSeries;
  /** Local dates of the record behind the current value and of the goal's start (when the value exists). */
  currentDate: string | null;
  startDate: string | null;
  testId: string;
  headingLevel: 3 | 4;
  /** Only "Current" (with its record date) and "To target" (the Today screen's compact panel). */
  compact?: boolean;
};

function Series({ name, unit, series, currentDate, startDate, testId, headingLevel, compact = false }: SeriesProps) {
  const t = useTranslations("goals");
  const fmt = useGoalFormat();
  const Heading = `h${headingLevel}` as const;
  return (
    <div className="goal-series" data-testid={testId}>
      <Heading className="goal-series__name">{name}</Heading>
      <dl className="goal-series__figures">
        <div className="goal-figure goal-figure--current">
          <dt>{t("current")}</dt>
          <dd data-testid="goal-current">{fmt.value(series.current, unit)}</dd>
          {series.current !== null && currentDate ? (
            <dd className="goal-figure__date" data-testid="goal-current-date">
              {t("recordedOn", { date: fmt.date(currentDate) })}
            </dd>
          ) : null}
        </div>
        <div className="goal-figure goal-figure--to-target">
          <dt>{t("toTarget")}</dt>
          <dd data-testid="goal-to-target">{fmt.signed(series.toTarget, unit)}</dd>
        </div>
        {compact ? null : (
          <>
            <div className="goal-figure">
              <dt>{t("start")}</dt>
              <dd data-testid="goal-start">{fmt.value(series.start, unit)}</dd>
              {series.start !== null && startDate ? (
                <dd className="goal-figure__date" data-testid="goal-start-date">
                  {t("asOf", { date: fmt.date(startDate) })}
                </dd>
              ) : null}
            </div>
            <div className="goal-figure">
              <dt>{t("target")}</dt>
              <dd data-testid="goal-target">{fmt.value(series.target, unit)}</dd>
            </div>
            <div className="goal-figure">
              <dt>{t("sinceStart")}</dt>
              <dd data-testid="goal-since-start">{fmt.signed(series.sinceStart, unit)}</dd>
            </div>
          </>
        )}
      </dl>
    </div>
  );
}

export type GoalFiguresProps = {
  goal: BodyGoal;
  current: BodyGoalsView["current"];
  /**
   * The owner's today the goal view came with (the API's). It is only the
   * starting value: the deadline counts from `useOwnerToday`, so a screen left open
   * past midnight shows the new day's count (GAP-8).
   */
  serverToday: string;
  /** Level of the weight / body fat headings (one below the card's title). */
  headingLevel?: 3 | 4;
  /**
   * `compact` (the Today screen, B-042): per series only "Current" (with the date of
   * the record behind it) and "To target", plus the deadline. The full figures stay on
   * `/progress/goals`.
   */
  variant?: "full" | "compact";
};

/** The deadline line (date, then the days left), with the part that counts from today in its own element. */
function DeadlineText({ goal, today }: { goal: Pick<BodyGoal, "deadline">; today: string }) {
  const t = useTranslations("goals");
  const parts = useGoalFormat().deadlineParts(goal, today);
  return (
    <span data-testid="goal-deadline">
      {t("deadline")}: {parts.before}
      {parts.date}
      {parts.after ? <span data-testid="goal-deadline-days">{parts.after}</span> : null}
    </span>
  );
}

/**
 * Spec 9.2 for one goal: start, current and target values, the difference to
 * the target and the change since the start per series (body fat only with a
 * target body fat), the start date and the deadline. Values that cannot be
 * computed read "No record" / "—".
 */
export function GoalFigures({ goal, current, serverToday, headingLevel = 3, variant = "full" }: GoalFiguresProps) {
  const t = useTranslations("goals");
  const fmt = useGoalFormat();
  const progress = goalProgress(goal, current);
  const compact = variant === "compact";
  const ownerToday = useOwnerToday(serverToday);
  return (
    <div className={["goal-figures", compact && "goal-figures--compact"].filter(Boolean).join(" ")}>
      <p className="goal-figures__meta">
        {compact ? null : <span>{t("startedOn", { date: fmt.date(goal.startedOn) })}</span>}
        <DeadlineText goal={goal} today={ownerToday} />
      </p>
      <div className="goal-figures__series">
        <Series
          name={t("weight")}
          unit="kg"
          series={progress.weight}
          currentDate={current.weight?.date ?? null}
          startDate={goal.startedOn}
          testId="goal-series-weight"
          headingLevel={headingLevel}
          compact={compact}
        />
        {progress.bodyFat ? (
          <Series
            name={t("bodyFat")}
            unit="%"
            series={progress.bodyFat}
            currentDate={current.bodyFat?.date ?? null}
            startDate={goal.startedOn}
            testId="goal-series-body-fat"
            headingLevel={headingLevel}
            compact={compact}
          />
        ) : null}
      </div>
    </div>
  );
}
