// @vitest-environment jsdom
import { within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { Nutrients, NutrientSources } from "@/shared/foods";
import { MEALS, scaleNutrients, sumNutrients, type FoodDay, type FoodEntry } from "@/shared/nutrition";

import { renderWithIntl } from "../../../tests/support/render";
import { DaySummary } from "./day-summary";

// Calories and carbs unknown (a common food may lack any value, spec 7.2); protein known, fat a known 0.
const GAPS: Nutrients = { calories: null, proteinG: 20, fatG: 0, carbG: null, sugarG: null, fiberG: null, saltG: 0.5 };
const RICE: Nutrients = { calories: 156, proteinG: 2.5, fatG: 0.3, carbG: 37.1, sugarG: 35.6, fiberG: 1.5, saltG: 0 };

const NO_SOURCES: NutrientSources = { calories: null, proteinG: null, fatG: null, carbG: null, sugarG: null, fiberG: null, saltG: null };

function entry(id: string, basis: Nutrients): FoodEntry {
  return { ...scaleNutrients(basis, 100), id, localDate: "2026-06-10", meal: "lunch", foodId: null, name: id, nameEn: null, unit: "g", quantity: 100, basis, sources: NO_SOURCES, portionEstimate: false, estimateSnapshot: false, version: 1 };
}

function day(entries: FoodEntry[]): FoodDay {
  return {
    date: "2026-06-10",
    meals: MEALS.map((meal) => {
      const inMeal = entries.filter((e) => e.meal === meal);
      return { meal, entries: inMeal, totals: sumNutrients(inMeal) };
    }),
    totals: sumNutrients(entries),
    target: { id: "t", effectiveFrom: "2026-06-01", calories: 2000, proteinG: 100, fatG: 50, carbG: 250, proteinPct: null, fatPct: null, carbPct: null, version: 1 },
  };
}

const macro = (container: HTMLElement, key: string) => container.querySelector<HTMLElement>(`.ml-macro[data-nutrient="${key}"]`)!;

describe("DaySummary", () => {
  it("says 「データなし」 with no bar and no percent for a target nutrient no entry of the day has", () => {
    const { container } = renderWithIntl(<DaySummary day={day([entry("a", GAPS), entry("b", GAPS)])} title="1日の合計" />);
    for (const key of ["calories", "carbG"]) {
      const item = macro(container, key);
      expect(within(item).getByText("データなし")).toBeTruthy();
      expect(item.textContent).not.toContain("%");
      expect(item.textContent).not.toContain("判明分のみ");
      expect(item.querySelector(".ml-bar")).toBeNull();
      // The target itself is still shown in words.
      expect(item.querySelector(".ml-macro__target")!.textContent).toMatch(/^目標 /);
    }
    // Known values (a known 0 included) keep their share and bar.
    expect(macro(container, "proteinG").textContent).toContain("40%");
    expect(macro(container, "proteinG").querySelector(".ml-bar")).not.toBeNull();
    expect(macro(container, "fatG").textContent).toContain("0%");
    expect(macro(container, "fatG").querySelector(".ml-bar")).not.toBeNull();
  });

  it("shows the known part with 判明分のみ and its share when only some entries lack the value", () => {
    const { container } = renderWithIntl(<DaySummary day={day([entry("a", GAPS), entry("b", RICE)])} title="1日の合計" />);
    const calories = macro(container, "calories");
    expect(calories.textContent).toContain("156 kcal");
    expect(calories.textContent).toContain("判明分のみ");
    expect(calories.textContent).toContain("8%");
    expect(calories.querySelector(".ml-bar")).not.toBeNull();
  });

  it("says the missing target once: the empty state above, the four totals with no per-tile 「目標未設定」 (FIX-33)", () => {
    const { container, getAllByText } = renderWithIntl(<DaySummary day={{ ...day([entry("a", RICE)]), target: null }} title="1日の合計" />);
    expect(getAllByText("この日の栄養目標はありません")).toHaveLength(1);
    expect(container.textContent).not.toContain("目標未設定");
    for (const key of ["calories", "proteinG", "fatG", "carbG"]) {
      const item = macro(container, key);
      // The intake figure stays; no target line, percent or bar under it.
      expect(item.querySelector(".ml-macro__value")!.textContent).toMatch(/\d/);
      expect(item.querySelector(".ml-macro__target")).toBeNull();
      expect(item.querySelector(".ml-bar")).toBeNull();
    }
    expect(macro(container, "calories").querySelector(".ml-macro__value")!.textContent).toBe("156 kcal");
  });

  it("says the missing target once in English too (FIX-33)", () => {
    const { container, getAllByText } = renderWithIntl(<DaySummary day={{ ...day([entry("a", RICE)]), target: null }} title="Day total" />, { locale: "en" });
    expect(getAllByText("No nutrition target for this day")).toHaveLength(1);
    expect(container.textContent).not.toContain("No target");
    expect(container.querySelectorAll(".ml-macro__target")).toHaveLength(0);
  });

  it("writes the day the target starts as 2026/06/01 in ja and en (no month-first en date, UI-1)", () => {
    const ja = renderWithIntl(<DaySummary day={day([entry("a", RICE)])} title="1日の合計" />);
    expect(ja.container.querySelector(".ml-summary__from")!.textContent).toBe("2026/06/01 から有効な目標");
    ja.unmount();
    const en = renderWithIntl(<DaySummary day={day([entry("a", RICE)])} title="Day total" />, { locale: "en" });
    expect(en.container.querySelector(".ml-summary__from")!.textContent).toBe("Target in force from 2026/06/01");
  });
});
