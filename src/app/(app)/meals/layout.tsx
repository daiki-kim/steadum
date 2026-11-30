import type { ReactNode } from "react";

// The small area barrel, not the full Meals index: the index would attach every Meals/Foods/Menus module to this layout and break soft navigation out of a not-found under /meals (UX-10).
import { MealAreaNav } from "@/features/meals/area";

/**
 * Every Meals screen (UX-8): a meal area, so the shared parts that mark an area
 * (the filled button, selection, progress, the current navigation item) take the
 * meal accent (sky blue) instead of the workout green. The wrapper adds no box
 * (`display: contents`). The area's own navigation comes first, at the same
 * place on each screen (UX-10, like Workouts' UX-1), then the screen.
 */
export default function MealsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="ui-area ui-area--meal">
      <MealAreaNav />
      {children}
    </div>
  );
}
