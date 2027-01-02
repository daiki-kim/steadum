import { describe, expect, it } from "vitest";

import { FOOD_NAME_MAX } from "@/shared/foods";

import { newFoodContext, newFoodHref, resumeAddFromParams, resumeAddHref, tidyFoodName } from "./routes";

const ID = "0b6f2c1e-8d1a-4c3e-9f0a-2b7d5e4c3a10";

describe("tidyFoodName (UX-3: the search text as the new food's name)", () => {
  it("trims and collapses spaces, full-width ones included", () => {
    expect(tidyFoodName("　 自家製　 グラノーラ  ")).toBe("自家製 グラノーラ");
    expect(tidyFoodName("protein\t\nbar")).toBe("protein bar");
    expect(tidyFoodName("   ")).toBe("");
  });

  it("keeps at most the name's maximum length", () => {
    expect(tidyFoodName("あ".repeat(FOOD_NAME_MAX + 5))).toHaveLength(FOOD_NAME_MAX);
  });
});

describe("newFoodHref / newFoodContext", () => {
  it("is the plain screen without a name or a day to return to", () => {
    expect(newFoodHref()).toBe("/meals/foods/new");
    expect(newFoodHref({ name: "  " })).toBe("/meals/foods/new");
  });

  it("round-trips the tidied name and the add it came from", () => {
    const href = newFoodHref({ name: " 手作り  プリン ", returnTo: { date: "2026-06-13", meal: "lunch" } });
    const params = new URL(href, "http://x").searchParams;
    expect(newFoodContext(params, "2026-06-15")).toEqual({ name: "手作り プリン", returnTo: { date: "2026-06-13", meal: "lunch" }, copyOf: null });
  });

  it("returns to today, but not to a day after today (no records can be added there)", () => {
    expect(newFoodContext(new URLSearchParams("date=2026-06-15&meal=lunch"), "2026-06-15").returnTo).toEqual({ date: "2026-06-15", meal: "lunch" });
    expect(newFoodContext(new URLSearchParams("name=a&date=2026-06-16&meal=lunch"), "2026-06-15")).toEqual({ name: "a", returnTo: null, copyOf: null });
  });

  it("ignores a malformed day or meal (no return), and tidies a typed-in name", () => {
    expect(newFoodContext(new URLSearchParams("name=%20a%20%20b&date=2026-02-30&meal=lunch"), "2026-06-15")).toEqual({ name: "a b", returnTo: null, copyOf: null });
    expect(newFoodContext(new URLSearchParams("date=2026-06-13&meal=brunch"), "2026-06-15")).toEqual({ name: "", returnTo: null, copyOf: null });
    expect(newFoodContext(new URLSearchParams("date=2026-06-13"), "2026-06-15")).toEqual({ name: "", returnTo: null, copyOf: null });
  });
});

describe("newFoodHref / newFoodContext: a copy of a food (FOOD-18)", () => {
  it("names the food to copy and reads it back", () => {
    const href = newFoodHref({ copyOf: ID });
    expect(href).toBe(`/meals/foods/new?copy=${ID}`);
    expect(newFoodContext(new URL(href, "http://x").searchParams, "2026-06-15")).toEqual({ name: "", returnTo: null, copyOf: ID });
  });

  it("reads no copy from a missing or malformed id", () => {
    expect(newFoodContext(new URLSearchParams(""), "2026-06-15").copyOf).toBeNull();
    expect(newFoodContext(new URLSearchParams("copy=nope"), "2026-06-15").copyOf).toBeNull();
    expect(newFoodContext(new URLSearchParams(`copy=${ID}x`), "2026-06-15").copyOf).toBeNull();
  });
});

describe("resumeAddHref / resumeAddFromParams", () => {
  it("leads back to the day with the food and meal to add", () => {
    const href = resumeAddHref({ date: "2026-06-13", meal: "dinner" }, ID);
    expect(href.startsWith("/meals/2026-06-13?")).toBe(true);
    expect(resumeAddFromParams(new URL(href, "http://x").searchParams)).toEqual({ foodId: ID, meal: "dinner" });
  });

  it("is nothing without a valid food id and meal", () => {
    expect(resumeAddFromParams(new URLSearchParams(""))).toBeNull();
    expect(resumeAddFromParams(new URLSearchParams(`addFood=nope&meal=lunch`))).toBeNull();
    expect(resumeAddFromParams(new URLSearchParams(`addFood=${ID}&meal=brunch`))).toBeNull();
  });
});
