import { describe, expect, it } from "vitest";

import { mealStatuses } from "@/features/today/model";
import type { FoodDay } from "@/shared/nutrition";

const total = { value: 0, complete: true };
const totals = { calories: total, proteinG: total, fatG: total, carbG: total, sugarG: total, fiberG: total, saltG: total };
const entry = (id: string) => ({ id }) as unknown as FoodDay["meals"][number]["entries"][number];

function day(counts: Record<string, number>, order = ["breakfast", "lunch", "dinner", "snack"]): FoodDay {
  return {
    date: "2026-03-14",
    meals: order.map((meal) => ({ meal: meal as FoodDay["meals"][number]["meal"], entries: Array.from({ length: counts[meal] ?? 0 }, (_, i) => entry(`${meal}${i}`)), totals })),
    totals,
    target: null,
  };
}

describe("mealStatuses (Today screen, spec 5.1 朝・昼・夕・間食の記録状態)", () => {
  it("lists the four meals in order with their entry counts, whatever order the day came in", () => {
    expect(mealStatuses(day({ lunch: 2, snack: 1 }, ["snack", "dinner", "lunch", "breakfast"]))).toEqual([
      { meal: "breakfast", count: 0 },
      { meal: "lunch", count: 2 },
      { meal: "dinner", count: 0 },
      { meal: "snack", count: 1 },
    ]);
  });

  it("reports a meal the day does not list as unrecorded", () => {
    const partial: FoodDay = { ...day({ breakfast: 1 }), meals: day({ breakfast: 1 }).meals.slice(0, 1) };
    expect(mealStatuses(partial).map((status) => status.count)).toEqual([1, 0, 0, 0]);
  });
});
