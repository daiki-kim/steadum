import { last53Weeks } from "@/shared/time";

export type HeatmapCell = { date: string; index: number };

export type HeatmapMonth = { week: number; month: string; end?: true };

export type HeatmapModel = {
  /** Every day of the map, oldest first; a cell's `index` points here. */
  dates: string[];
  /** 7 weekday rows (Sunday first) × 53 weeks; `null` after today in the last week. */
  rows: (HeatmapCell | null)[][];
  /**
   * `YYYY-MM` labels at the week holding the month's first day (and the first
   * week when there is room). `end`: the month begins too close to the last
   * week for its label, which is set against the last column instead.
   */
  months: HeatmapMonth[];
};

/** A month label takes about this many week columns; a shorter gap would overlap the next label. */
export const MONTH_LABEL_MIN_WEEKS = 3;

/** The grid of the 53 weeks ending today (spec 11.1, `last53Weeks`: weeks start on Sunday). */
export function buildHeatmap(today: string): HeatmapModel {
  const weeks = last53Weeks(today);
  const dates: string[] = [];
  const rows: (HeatmapCell | null)[][] = Array.from({ length: 7 }, () => Array<HeatmapCell | null>(weeks.length).fill(null));
  const months: HeatmapMonth[] = [];
  weeks.forEach((week, w) => {
    week.forEach((date, d) => {
      rows[d]![w] = { date, index: dates.length };
      dates.push(date);
      if (!date.endsWith("-01")) return;
      // Started at its own week, the label of a month that begins in the last
      // columns would run past the map and widen the scroller (FIX-10).
      const end = w > weeks.length - MONTH_LABEL_MIN_WEEKS;
      months.push(end ? { week: w, month: date.slice(0, 7), end } : { week: w, month: date.slice(0, 7) });
    });
  });
  // The first week's month is labelled too when its own label would not crowd the next one.
  const first = dates[0]!.slice(0, 7);
  if ((months[0]?.week ?? weeks.length) >= MONTH_LABEL_MIN_WEEKS && months[0]?.month !== first) months.unshift({ week: 0, month: first });
  return { dates, rows, months };
}

/**
 * Where a key moves the focus in the map (roving tabindex): ↑/↓ one day,
 * ←/→ one week, Home the first day, End today; clamped to the map. `null` for
 * keys the map leaves to the browser (Tab, Enter on the link).
 */
export function moveIndex(index: number, key: string, length: number): number | null {
  const clamp = (n: number) => Math.min(length - 1, Math.max(0, n));
  switch (key) {
    case "ArrowUp":
      return clamp(index - 1);
    case "ArrowDown":
      return clamp(index + 1);
    case "ArrowLeft":
      return clamp(index - 7);
    case "ArrowRight":
      return clamp(index + 7);
    case "Home":
      return 0;
    case "End":
      return length - 1;
    default:
      return null;
  }
}
