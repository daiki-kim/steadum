"use client";

import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { Fragment, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import {
  CONTRIBUTION_LEVELS,
  contributionHref,
  contributionLevel,
  type ContributionDay,
  type ContributionKind,
} from "@/shared/contributions";

import { formatDay, formatMonth, spokenDay, weekdayNames } from "./format";
import { buildHeatmap, MONTH_LABEL_MIN_WEEKS, moveIndex } from "./grid";

export type ContributionHeatmapProps = {
  kind: ContributionKind;
  /** Today in the owner's time zone: the last cell. */
  today: string;
  /** Days with a non-zero count (the API's list); other days count 0. */
  days: readonly ContributionDay[];
  headingLevel?: 2 | 3;
};

/**
 * One consistency map (spec 11): 53 weeks × 7 days, GitHub style. Every cell is a
 * link to its own dated screen (DESIGN.md Navigation and URLs) and carries
 * the date and the count in its name; the focused or hovered cell is also
 * written out below the map, and the days with records are listed as a
 * table (spec 14). Every cell is the same small square and the levels differ
 * in shade only, as on GitHub (UX-7).
 *
 * Keyboard: the map is one tab stop (roving tabindex, ARIA grid). The arrow
 * keys move a day (↑↓) or a week (←→), Home/End go to the first day/today.
 *
 * The cells are smaller than the 44px tap target; the keyboard, the selected
 * day line and the table reach the same days (UX-7). On a phone the
 * 53 weeks scroll sideways inside the card, starting at the latest week.
 */
export function ContributionHeatmap({ kind, today, days, headingLevel = 2 }: ContributionHeatmapProps) {
  const t = useTranslations("heatmap");
  const locale = useLocale();
  const ids = useId();
  const model = useMemo(() => buildHeatmap(today), [today]);
  const counts = useMemo(() => new Map(days.map((day) => [day.date, day.count])), [days]);
  const cardioOf = useMemo(() => new Map(days.flatMap((day) => (day.cardio ? [[day.date, day.cardio] as const] : []))), [days]);
  /**
   * What a day holds, without its date: a meal day's slots, a workout day's
   * working sets, and on a day with cardio its sets (if any) and its minutes
   * of cardio, so cardio is never named a set (WK-5). The level stays spec 11.2.
   */
  const amountParts = (date: string): string[] => {
    const count = counts.get(date) ?? 0;
    const cardio = cardioOf.get(date);
    if (kind !== "workouts" || !cardio) return [t(`${kind}.amount`, { count })];
    const minutes = Math.max(1, Math.round(cardio.cardioSeconds / 60));
    return [cardio.strengthSets > 0 ? t("workouts.amount", { count: cardio.strengthSets }) : null, t("workouts.cardio", { minutes })].filter((part) => part !== null);
  };
  const amount = (date: string): string => amountParts(date).join(" · ");
  const last = model.dates.length - 1;

  const [active, setActive] = useState(last);
  const [hovered, setHovered] = useState<number | null>(null);
  // A new today (past midnight, a time-zone change) shifts every index: the
  // tab stop goes back to today, the last cell.
  const [activeFor, setActiveFor] = useState(today);
  if (activeFor !== today) {
    setActiveFor(today);
    setActive(last);
    setHovered(null);
  }
  const activeIndex = activeFor === today ? Math.min(active, last) : last;
  const scroller = useRef<HTMLDivElement>(null);
  const monthRow = useRef<HTMLDivElement>(null);
  const cells = useRef(new Map<number, HTMLAnchorElement>());

  // Start at the latest week: it is the one people check (DESIGN.md Layout).
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element) element.scrollLeft = element.scrollWidth;
  }, [today]);

  // FIX-28: a month label that begins left of the scroller's visible edge would show only its end
  // (「月」 of 「10月」, "t" of "Oct") on a phone; it is hidden until it scrolls fully into view.
  useLayoutEffect(() => {
    const element = scroller.current;
    const row = monthRow.current;
    if (!element || !row) return;
    const update = () => {
      const edge = element.getBoundingClientRect().left;
      for (const label of row.children) {
        const text = document.createRange();
        text.selectNodeContents(label);
        label.toggleAttribute("data-cut", text.getBoundingClientRect().left < edge - 0.5);
      }
    };
    update();
    element.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => {
      element.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [today, locale]);

  // A cell has no text of its own: its name reads the day in words (UX-6); the detail line shows 2026/11/29 (Sun).
  const describe = (date: string, spoken = false) => {
    const count = counts.get(date) ?? 0;
    const day = spoken ? spokenDay(date, locale) : formatDay(date, locale);
    return count > 0 ? t("cell", { date: day, amount: amount(date) }) : t("cellEmpty", { date: day });
  };

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const next = moveIndex(activeIndex, event.key, model.dates.length);
    if (next === null) return;
    event.preventDefault();
    setActive(next);
    cells.current.get(next)?.focus();
  }

  const shownIndex = hovered ?? activeIndex;
  const shownDate = model.dates[shownIndex]!;
  const recorded = model.dates.filter((date) => (counts.get(date) ?? 0) > 0).reverse();
  const title = t(`${kind}.title`);
  const Heading = `h${headingLevel}` as const;
  const weekdays = weekdayNames(locale);

  return (
    <div className="hm" data-kind={kind} data-testid={`heatmap-${kind}`}>
      <Heading className="hm__title" id={`${ids}-title`}>
        {title}
      </Heading>
      <p className="sr-only" id={`${ids}-hint`}>
        {t("keyboardHint")}
      </p>
      <div className="hm__frame">
        <div className="hm__weekdays" aria-hidden="true">
          {weekdays.map((name, d) => (
            <span key={d} className="hm__weekday">
              {name}
            </span>
          ))}
        </div>
        <div className="hm__scroller" ref={scroller} data-testid={`heatmap-${kind}-scroller`}>
          <div className="hm__months" aria-hidden="true" ref={monthRow}>
            {model.months.map(({ week, month, end }) => (
              <span
                key={month}
                className={end ? "hm__month hm__month--end" : "hm__month"}
                // A month that begins in the last columns ends its label at the last one (FIX-10).
                style={end ? { gridColumn: `span ${MONTH_LABEL_MIN_WEEKS} / -1` } : { gridColumnStart: week + 1 }}
              >
                {formatMonth(month, locale)}
              </span>
            ))}
          </div>
          <div
            className="hm__grid"
            role="grid"
            aria-label={t("gridLabel", { title })}
            aria-describedby={`${ids}-hint`}
            onKeyDown={onKeyDown}
            onPointerLeave={() => setHovered(null)}
          >
            {model.rows.map((row, d) => (
              <div className="hm__row" role="row" key={d}>
                {row.map((cell, w) =>
                  cell ? (
                    <div role="gridcell" className="hm__cell" key={w}>
                      <Link
                        ref={(element) => {
                          if (element) cells.current.set(cell.index, element);
                          else cells.current.delete(cell.index);
                        }}
                        href={contributionHref(kind, cell.date)}
                        // 371 cells per map: prefetching them would render dozens of dated screens per view.
                        prefetch={false}
                        className="hm__link"
                        tabIndex={cell.index === activeIndex ? 0 : -1}
                        aria-label={describe(cell.date, true)}
                        data-date={cell.date}
                        data-level={contributionLevel(kind, counts.get(cell.date) ?? 0)}
                        onFocus={() => setActive(cell.index)}
                        onPointerEnter={() => setHovered(cell.index)}
                      >
                        <span className="hm__mark" aria-hidden="true" />
                      </Link>
                    </div>
                  ) : (
                    <div role="gridcell" className="hm__cell hm__cell--blank" key={w} />
                  ),
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
      {/* Not live: the focused link already announces the same text. */}
      <p className="hm__detail" data-testid={`heatmap-${kind}-detail`}>
        <span className="hm__detail-label">{t("selected")}</span> {describe(shownDate)}
      </p>
      <ul className="hm__legend" aria-label={t("legendLabel")}>
        {CONTRIBUTION_LEVELS.map((level) => (
          <li key={level} className="hm__legend-item" data-level={level}>
            <span className="hm__mark" aria-hidden="true" />
            {t(`${kind}.legend.level${level}`)}
          </li>
        ))}
      </ul>
      {recorded.length === 0 ? (
        <div className="hm__empty">
          <Link className="ui-button ui-button--secondary" href={`/${kind}`}>
            {t(`${kind}.emptyAction`)}
          </Link>
        </div>
      ) : (
        <details className="hm__table">
          <summary>{t("table.summary", { days: recorded.length })}</summary>
          <table>
            <caption className="sr-only">{t("table.caption", { title })}</caption>
            <thead>
              <tr>
                <th scope="col">{t("table.date")}</th>
                <th scope="col">{t(`${kind}.unit`)}</th>
              </tr>
            </thead>
            <tbody>
              {recorded.map((date) => (
                <tr key={date}>
                  <td>
                    <Link href={contributionHref(kind, date)} prefetch={false}>
                      {formatDay(date, locale)}
                    </Link>
                  </td>
                  {/* A workout day reads its parts (sets, cardio minutes); a meal day its slot count. */}
                  <td>
                    {/* The parts, joined so a line never starts with the dot (WK-5). */}
                    {kind === "workouts"
                      ? amountParts(date).map((part, index) => (
                          <Fragment key={index}>
                            {index > 0 ? "\u00a0· " : null}
                            <span className="hm__part">{part}</span>
                          </Fragment>
                        ))
                      : counts.get(date)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}
