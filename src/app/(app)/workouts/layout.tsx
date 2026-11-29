import type { ReactNode } from "react";

import { WorkoutAreaNav } from "@/features/workouts/area";

/**
 * Every Workouts screen (UX-1): the area's own navigation first, at the same
 * place on each screen (the session screen leaves it out), then the screen.
 */
export default function WorkoutsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <WorkoutAreaNav />
      {children}
    </>
  );
}
