import { addDays, compareDate } from "./local-date";

/** Where a day screen's day navigation leads (B-022; shared by Meals and Workouts since UX-11). */
export type DayNavigation = {
  previous: string;
  /** `null` on today and after: there is nothing to record on a future day (spec 7.4). */
  next: string | null;
  isToday: boolean;
  isFuture: boolean;
};

export function dayNavigation(date: string, today: string): DayNavigation {
  const order = compareDate(date, today);
  return { previous: addDays(date, -1), next: order < 0 ? addDays(date, 1) : null, isToday: order === 0, isFuture: order > 0 };
}
