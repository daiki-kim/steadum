// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { menuTotals } from "@/shared/menus";

import { renderWithIntl } from "../../../tests/support/render";
import { MenuTotals } from "./parts";

const RICE = { calories: 156, proteinG: 2.5, fatG: 0.3, carbG: 37.1, sugarG: 35.6, fiberG: 1.5, saltG: 0 };
const NO_CALORIES = { calories: null, proteinG: 2, fatG: 0, carbG: null, sugarG: null, fiberG: null, saltG: null };
const NO_FAT = { calories: null, proteinG: 1, fatG: null, carbG: 2, sugarG: null, fiberG: null, saltG: null };

function item(name: string) {
  const term = screen.getAllByRole("term").find((node) => node.textContent === name)!;
  return within(term.parentElement!).getByRole("definition");
}

describe("MenuTotals", () => {
  it("shows kcal, P, F and C of the totals, rounded for display", () => {
    renderWithIntl(<MenuTotals label="合計" totals={menuTotals([{ basis: RICE, quantity: 150 }])} />);
    expect(item("カロリー").textContent).toBe("234 kcal");
    expect(item("たんぱく質").textContent).toBe("3.8 g");
    expect(item("脂質").textContent).toBe("0.5 g");
    expect(item("炭水化物").textContent).toBe("55.7 g");
    expect(screen.queryByText("判明分のみ")).toBeNull();
  });

  it("says 「判明分のみ」 in words next to each total that misses a food's value, with the known sum (not 0 for the gap)", () => {
    renderWithIntl(<MenuTotals label="合計" totals={menuTotals([{ basis: RICE, quantity: 100 }, { basis: NO_FAT, quantity: 100 }])} />);
    expect(item("カロリー").textContent).toBe("156 kcal判明分のみ");
    expect(item("脂質").textContent).toBe("0.3 g判明分のみ");
    expect(item("たんぱく質").textContent).toBe("3.5 g");
    expect(screen.getAllByText("判明分のみ")).toHaveLength(2);
  });

  it("says 「データなし」 (not 0, not 判明分のみ) for a total no food of the menu has", () => {
    renderWithIntl(<MenuTotals label="合計" totals={menuTotals([{ basis: NO_CALORIES, quantity: 100 }, { basis: NO_CALORIES, quantity: 50 }])} />);
    expect(item("カロリー").textContent).toBe("データなし");
    expect(item("炭水化物").textContent).toBe("データなし");
    expect(item("たんぱく質").textContent).toBe("3 g");
    // A known 0 is a value, not a gap.
    expect(item("脂質").textContent).toBe("0 g");
    expect(screen.queryByText("判明分のみ")).toBeNull();
  });
});
