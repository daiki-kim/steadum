import type { ReactNode } from "react";

/**
 * Every Meals screen (UX-8): a meal area, so the shared parts that mark an area
 * (the filled button, selection, progress) take the meal accent (sky blue)
 * instead of the workout green. The wrapper adds no box (`display: contents`).
 */
export default function MealsLayout({ children }: { children: ReactNode }) {
  return <div className="ui-area ui-area--meal">{children}</div>;
}
