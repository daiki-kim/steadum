"use client";

import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactElement, type ReactNode } from "react";

import type { ContributionLevel } from "@/shared/contributions";

import { usePrefersReducedMotion } from "../motion";
import { PulseLine } from "../pulse-line";
import { buildHeatmap, FIT_GAP, FIT_PITCH, fitWeeks, gridGeometry, type HeatmapCell, type HeatmapModel } from "./grid";

type GridBase = Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
  /** Today in the owner's time zone: the last cell, ringed in the area accent. */
  today: string;
  /** Each day's level (spec 11.2); days outside the data are 0. */
  levelOf: (date: string) => ContributionLevel;
  /**
   * Whether a change of today's level in this render is the user's own (spec 11.1-5, M6; GAP-19): only then does
   * today's square fade to it. A map read from the server passes false except for the first read after the user's
   * own save in this tab, so a re-fetch (another device) switches the shade at once. A map fed only by local state
   * (the onboarding samples, /ui-fixtures) changes only by the user's press and passes true. Off by default, so a
   * new caller never fades on a re-fetch by accident (M6).
   */
  ownChange?: boolean;
  /** Cascades the columns in once (Moments E2, a moment's trigger only); without it the map is at rest. */
  play?: boolean;
  /** Wraps a day's square (the heatmap's link); the square alone by default. */
  renderCell?: (cell: HeatmapCell, mark: ReactElement) => ReactNode;
  /** Extra class names on the rows and cells, for a consumer's own hooks (never styled against the grid's). */
  rowClassName?: string;
  cellClassName?: string;
};

export type ContributionGridProps = GridBase &
  (
    | {
        /** A fixed number of weeks (53 by default), or `model` when the caller has built it already. */
        weeks?: number;
        model?: HeatmapModel;
        pulse?: never;
      }
    | {
        /** Fit-to-width: as many whole weeks as the container holds (`fitWeeks`), at the 11px cell. */
        weeks: "fit";
        model?: never;
        /** The Pulse line under the map: the grid's width, its peak over today's column. */
        pulse?: boolean;
      }
  );

const cx = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(" ");

/**
 * Whether today's square is fading to its level (DESIGN.md Motion: today's square after the user's own record).
 * Decided at each change of today's level: marked when `own` says the change is the user's, unmarked otherwise,
 * in the same render as the new level, so a re-fetch's switch never runs a transition (GAP-19, replacing MOTION-2's
 * "any change since mount"). A render with the same level keeps the last decision; a new day or a mount is no change.
 */
function useTodayChanged(today: string, level: ContributionLevel, own: boolean): boolean {
  const [seen, setSeen] = useState({ today, level, changed: false });
  if (seen.today !== today) {
    setSeen({ today, level, changed: false });
    return false;
  }
  if (seen.level !== level) {
    setSeen({ today, level, changed: own });
    return own;
  }
  return seen.changed;
}

/**
 * The 継続マップ grid shared by every map (spec 11, MOTION-2): 7 weekday rows (Sunday first) × its weeks,
 * today in the last column with an inset 1px ring in the area accent (--ui-grid-tone, the area accent by
 * default), every level the same square in a shade of that tone. Today's square fades to a new level only when the
 * change is the user's own (`ownChange`; --motion-base, --ease-standard); `play` cascades the columns in (.ui-grid--cascade).
 * Nothing moves under reduced motion (M7). Months, weekday names and keyboard handling stay with the caller.
 */
export function ContributionGrid(props: ContributionGridProps) {
  if (props.weeks === "fit") return <FitGrid {...props} />;
  const { weeks = 53, model, ...rest } = props;
  return <Grid {...rest} model={model} weeks={weeks} />;
}

function FitGrid({ pulse = false, play = false, ...rest }: Extract<ContributionGridProps, { weeks: "fit" }>) {
  const box = useRef<HTMLDivElement>(null);
  const [weeks, setWeeks] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = box.current!;
    if (typeof ResizeObserver !== "function") {
      setWeeks(fitWeeks(element.getBoundingClientRect().width));
      return;
    }
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWeeks(fitWeeks(entry.contentRect.width));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const geometry = weeks === null ? null : gridGeometry(weeks);
  return (
    <div ref={box} className="ui-grid-fit" data-pulse={pulse ? "" : undefined} style={{ "--ui-grid-pitch": `${FIT_PITCH}px`, "--ui-grid-gap": `${FIT_GAP}px` } as CSSProperties}>
      {weeks === null || geometry === null ? null : (
        <>
          <Grid {...rest} weeks={weeks} play={play} />
          {pulse ? <PulseLine width={geometry.width} peak={geometry.todayCentre} play={play} after="cascade" /> : null}
        </>
      )}
    </div>
  );
}

function Grid({
  today,
  levelOf,
  ownChange = false,
  play = false,
  renderCell,
  rowClassName,
  cellClassName,
  weeks,
  model: given,
  className,
  style,
  ...rest
}: GridBase & { weeks: number; model?: HeatmapModel }) {
  const reduce = usePrefersReducedMotion();
  const built = useMemo(() => (given ? null : buildHeatmap(today, weeks)), [given, today, weeks]);
  const model = given ?? built!;
  const columns = model.rows[0]!.length;
  const cascade = play && !reduce;
  const changed = useTodayChanged(today, levelOf(today), ownChange);
  const aria = rest.role === "grid";
  return (
    <div
      {...rest}
      className={cx("ui-grid", cascade && "ui-grid--cascade", className)}
      style={cascade ? ({ ...style, "--ui-grid-span": Math.max(1, columns - 1) } as CSSProperties) : style}
    >
      {model.rows.map((row, d) => (
        <div className={cx("ui-grid__row", rowClassName)} role={aria ? "row" : undefined} key={d}>
          {row.map((cell, w) => {
            if (!cell) return <div role={aria ? "gridcell" : undefined} className={cx("ui-grid__cell", "ui-grid__cell--blank", cellClassName)} key={w} />;
            const isToday = cell.date === today;
            const mark = (
              <span
                className="ui-grid__mark"
                aria-hidden="true"
                data-date={renderCell ? undefined : cell.date}
                data-level={levelOf(cell.date)}
                data-today={isToday ? "" : undefined}
                data-changed={isToday && changed && !reduce ? "" : undefined}
                style={cascade ? ({ "--ui-grid-col": w } as CSSProperties) : undefined}
              />
            );
            return (
              <div role={aria ? "gridcell" : undefined} className={cx("ui-grid__cell", cellClassName)} key={w}>
                {renderCell ? renderCell(cell, mark) : mark}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
