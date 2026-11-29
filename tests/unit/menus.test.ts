import { describe, expect, it } from "vitest";

import { menuTotals } from "@/shared/menus";

const RICE = { calories: 156, proteinG: 2.5, fatG: 0.3, carbG: 37.1, sugarG: 35.6, fiberG: 1.5, saltG: 0 };
const GAP = { calories: null, proteinG: 1, fatG: null, carbG: 2, sugarG: null, fiberG: null, saltG: null };

describe("menuTotals (spec 7.5)", () => {
  it("scales each food to its amount and adds them exactly", () => {
    const totals = menuTotals([
      { basis: RICE, quantity: 150 },
      { basis: RICE, quantity: 0.1 },
    ]);
    expect(totals.calories).toEqual({ value: 234.16, complete: true });
    expect(totals.proteinG).toEqual({ value: 3.753, complete: true });
  });

  it("adds only the known values and marks the total incomplete (判明分のみ), never counting a gap as 0", () => {
    const totals = menuTotals([
      { basis: RICE, quantity: 100 },
      { basis: GAP, quantity: 100 },
    ]);
    expect(totals.calories).toEqual({ value: 156, complete: false });
    expect(totals.fatG).toEqual({ value: 0.3, complete: false });
    expect(totals.proteinG).toEqual({ value: 3.5, complete: true });
  });

  it("is 0 and complete for no foods", () => {
    expect(menuTotals([]).calories).toEqual({ value: 0, complete: true });
  });
});
