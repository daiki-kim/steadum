import { describe, expect, it } from "vitest";

import type { Nutrients } from "@/shared/foods";
import { sumNutrients } from "@/shared/nutrition";

import { addItem, adjustedItems, draftFromMenu, isAdjusted, itemsChanged, draftTotals, moveItem, toCreateBody, toUpdateBody, validateDraft, type DraftItem, type Menu } from "./model";

const TABLE = { calories: "table", proteinG: "table", fatG: "table", carbG: "table", sugarG: "derived", fiberG: "table", saltG: "table" } as const;
const RICE: Nutrients = { calories: 156, proteinG: 2.5, fatG: 0.3, carbG: 37.1, sugarG: 35.6, fiberG: 1.5, saltG: 0 };
const GAP: Nutrients = { calories: 175, proteinG: 4, fatG: 1.6, carbG: 36, sugarG: null, fiberG: null, saltG: 1 };

const item = (id: string, foodId: string, quantity: number, basis = RICE) => ({ id, foodId, name: foodId, nameEn: null, unit: "g" as const, quantity, basis, sources: TABLE, common: true, archived: false });

const MENU: Menu = {
  id: "m1",
  name: "朝定食",
  note: "",
  items: [item("i1", "rice", 150), item("i2", "onigiri", 110, GAP)],
  totals: sumNutrients([]),
  archived: false,
  version: 3,
};

const draftItem = (foodId: string, quantity: string): DraftItem => ({ foodId, name: foodId, nameEn: null, unit: "g", basis: RICE, sources: TABLE, archived: false, quantity });

describe("draft", () => {
  it("round-trips a menu into the request body, trimming the name and sending numbers", () => {
    const draft = { ...draftFromMenu(MENU), name: "  朝  " };
    expect(toCreateBody(draft)).toEqual({ name: "朝", note: "", items: [{ foodId: "rice", quantity: 150 }, { foodId: "onigiri", quantity: 110 }] });
    expect(toUpdateBody({ ...draft, items: draft.items.slice(0, 1) }, MENU)).toEqual({ version: 3, name: "朝", note: "", items: [{ foodId: "rice", quantity: 150 }] });
  });

  it("sends the item list on update only when foods, order or amounts changed (an edit of the name keeps the item ids)", () => {
    const same = { ...draftFromMenu(MENU), name: "朝ごはん" };
    expect(itemsChanged(same, MENU)).toBe(false);
    expect(toUpdateBody(same, MENU)).toEqual({ version: 3, name: "朝ごはん", note: "" });
    const amount = { ...same, items: same.items.map((i) => (i.foodId === "rice" ? { ...i, quantity: "151" } : i)) };
    expect(toUpdateBody(amount, MENU)).toHaveProperty("items");
    expect(itemsChanged({ ...same, items: [...same.items].reverse() }, MENU)).toBe(true);
    expect(itemsChanged({ ...same, items: same.items.slice(1) }, MENU)).toBe(true);
  });

  it("validates name, foods and amounts with the API's bounds", () => {
    expect(validateDraft({ name: " ", note: "", items: [] })).toEqual({ name: "required", items: "required" });
    expect(validateDraft({ name: "a".repeat(101), note: "x".repeat(1001), items: [draftItem("a", "0"), draftItem("b", "1.0001"), draftItem("c", "１２")] })).toEqual({
      name: "tooLong",
      note: "tooLong",
      quantities: { a: "positive", b: "decimals" },
    });
    expect(validateDraft({ name: "ok", note: "", items: Array.from({ length: 31 }, (_, i) => draftItem(String(i), "1")) }).items).toBe("tooMany");
  });

  it("adds a food once: picking it again changes its amount instead of adding a second row", () => {
    const items = addItem([draftItem("a", "10")], draftItem("b", "20"));
    expect(items.map((i) => i.foodId)).toEqual(["a", "b"]);
    expect(addItem(items, draftItem("a", "30")).map((i) => [i.foodId, i.quantity])).toEqual([
      ["a", "30"],
      ["b", "20"],
    ]);
  });

  it("moves a row up or down, not past either end", () => {
    expect(moveItem(["a", "b", "c"], 2, -1)).toEqual(["a", "c", "b"]);
    expect(moveItem(["a", "b"], 0, -1)).toBeNull();
    expect(moveItem(["a", "b"], 1, 1)).toBeNull();
  });

  it("totals only the amounts that are valid so far", () => {
    expect(draftTotals([draftItem("a", "100"), draftItem("b", "abc")]).calories).toEqual({ value: 156, complete: true });
  });
});

describe("amounts before expanding", () => {
  it("starts at the default amounts and recalculates the totals for adjusted ones", () => {
    const start = adjustedItems(MENU, {});
    expect(isAdjusted(MENU, {})).toBe(false);
    expect(isAdjusted(MENU, { rice: "150" })).toBe(false);
    // rice 150 g: 234; onigiri 110 g: 192.5
    expect(start.totals.calories).toEqual({ value: 426.5, complete: true });
    expect(start.body).toEqual([
      { itemId: "i1", quantity: 150 },
      { itemId: "i2", quantity: 110 },
    ]);
    const adjusted = adjustedItems(MENU, { rice: "300" });
    expect(isAdjusted(MENU, { rice: "300" })).toBe(true);
    expect(adjusted.totals.calories).toEqual({ value: 660.5, complete: true });
    expect(adjusted.body?.[0]).toEqual({ itemId: "i1", quantity: 300 });
  });

  it("keeps typed amounts by food across a re-read that replaced the item ids, and takes new defaults for the rest", () => {
    const reread: Menu = { ...MENU, items: [item("n1", "rice", 150), item("n2", "onigiri", 120, GAP)], version: 4 };
    expect(adjustedItems(reread, { rice: "300" }).body).toEqual([
      { itemId: "n1", quantity: 300 },
      { itemId: "n2", quantity: 120 },
    ]);
  });

  it("marks a total incomplete when a food lacks the value (判明分のみ)", () => {
    expect(adjustedItems(MENU, {}).totals.sugarG).toEqual({ value: 53.4, complete: false });
  });

  it("has no body while an amount is invalid, and names the item", () => {
    const result = adjustedItems(MENU, { onigiri: "0" });
    expect(result.body).toBeNull();
    expect(result.errors).toEqual({ i2: "positive" });
  });
});

describe("what an expansion refreshes", () => {
  it("is the day it logged to (B-022's food-day key) and the contribution map", async () => {
    const { expansionInvalidates } = await import("./queries");
    expect(expansionInvalidates("2026-06-10")).toEqual([["food-days", "2026-06-10"], ["contributions"]]);
  });
});
