"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useId } from "react";

import { useDayText } from "@/client/use-day-text";

import { Button } from "./button";

/*
 * The day navigation of a day screen (UX-11, the Meals form shared with Workouts): outlined
 * "← Previous day" and "Next day →" buttons around the day, with a 「今日」 badge in the area
 * accent (`--color-accent`, switched by `.ui-area--meal`). There is no day after today (spec 7.4),
 * so "Next day" is a disabled button saying why. On any other day a "Go to today" button-shaped
 * link follows the bar, with the screen's reason for holding the day (`note`) beside it. When the bar is
 * too narrow for one row (narrow phones, longer English labels), the day goes on its own row above
 * the two steps (FIX-12).
 * Styles in components.css.
 */
export type DayNavProps = {
  /** The day shown (YYYY-MM-DD). */
  date: string;
  previous: string;
  /** `null` on today and later: no way forward. */
  next: string | null;
  isToday: boolean;
  /** The URL of a day. */
  href: (date: string) => string;
  /** Where "Go to today" leads; `null` (on today) leaves it out. */
  todayHref: string | null;
  /** Why the screen stays on this day (shown beside "Go to today"). */
  note?: string;
};

/** Renders two siblings (the bar and the "Go to today" row), placed by the screen's own layout. */
export function DayNav({ date, previous, next, isToday, href, todayHref, note }: DayNavProps) {
  const t = useTranslations("dayNav");
  const dayText = useDayText();
  const noFutureId = useId();
  return (
    <>
      <div className="ui-daynav" role="navigation" aria-label={t("label")}>
        <div className="ui-daynav__bar">
          <Link className="ui-button ui-button--secondary ui-daynav__step ui-daynav__step--previous" href={href(previous)} aria-label={t("previousLabel", { date: dayText(previous) })}>
            <span aria-hidden="true">←</span> {t("previous")}
          </Link>
          <p className="ui-daynav__date">
            <time dateTime={date}>{dayText(date)}</time>
            {isToday ? <span className="ui-daynav__badge">{t("today")}</span> : null}
          </p>
          {next ? (
            <Link className="ui-button ui-button--secondary ui-daynav__step ui-daynav__step--next" href={href(next)} aria-label={t("nextLabel", { date: dayText(next) })}>
              {t("next")} <span aria-hidden="true">→</span>
            </Link>
          ) : (
            <>
              <Button variant="secondary" className="ui-daynav__step ui-daynav__step--next" disabled aria-describedby={noFutureId}>
                {t("next")} <span aria-hidden="true">→</span>
              </Button>
              <span className="sr-only" id={noFutureId}>
                {t("noFuture")}
              </span>
            </>
          )}
        </div>
      </div>
      {todayHref !== null ? (
        <p className="ui-daynav-today">
          {note ? <span className="ui-daynav-today__why">{note}</span> : null}
          <Link className="ui-button ui-button--secondary" href={todayHref}>
            {t("toToday")}
          </Link>
        </p>
      ) : null}
    </>
  );
}
