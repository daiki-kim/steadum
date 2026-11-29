/**
 * The Meals area's own navigation (UX-10), mounted once by `src/app/(app)/meals/layout.tsx`.
 *
 * A barrel of its own, like `src/features/workouts/area`: the layout importing the whole Meals
 * index would attach every Meals, Foods and Menus stylesheet and module to the layout segment, and
 * a soft navigation away from a not-found screen under `/meals` then never committed (the
 * states/not-found E2E caught it).
 */
export { MealAreaNav } from "./area-nav";
