import type { ReactNode, Ref } from "react";

/**
 * UI-7: the named page layouts. A page opts into one; feature sheets never draw page columns of their own.
 *
 * - "log" (`LogLayout`): the summary, the input or the start on the left, the records on the right, 2:3 from
 *   1024px; one column below it, the left part first (Meals day, Workouts day, Body, Targets, Goals).
 * - "dashboard" (`DashboardLayout`): Today and Progress, groups stacked 32px apart; Today places its groups
 *   on its own measured grid from 1024px (UX-5).
 * - "form" (`Page layout="form"`): new, detail and edit pages, one column at most 720px wide.
 */

export type LogLayoutProps = {
  /** The summary, input or start (left); several cards stack in the column. Left out when there is nothing for it. */
  side?: ReactNode;
  /** The records (right). Alone, they take the whole width. */
  children: ReactNode;
};

export function LogLayout({ side, children }: LogLayoutProps) {
  return (
    <div className="ui-layout ui-layout--log">
      {side ? <div className="ui-layout__side">{side}</div> : null}
      <div className="ui-layout__main">{children}</div>
    </div>
  );
}

export type DashboardLayoutProps = {
  /** The screen's own class, for a placement of its groups that the shared layout leaves to it (Today, UX-5). */
  className?: string;
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
};

export function DashboardLayout({ className, ref, children }: DashboardLayoutProps) {
  return (
    <div ref={ref} className={className ? `ui-layout ui-layout--dashboard ${className}` : "ui-layout ui-layout--dashboard"}>
      {children}
    </div>
  );
}
