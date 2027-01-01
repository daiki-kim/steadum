import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import { foods, foodServings } from "@/server/db/schema";
import { foodRoutes } from "@/server/foods";
import { SERVINGS_PER_FOOD_MAX } from "@/shared/foods";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";

/**
 * FOOD-17 (DESIGN-8 3.3): an own food may be created from a label printed per
 * serving. `POST /api/v1/foods` takes `basis: { label, quantity, asServing }`;
 * the server converts every value to per 100, rounded to the column scale,
 * checks the B-020 bounds on the converted values, and keeps the basis as
 * the first conversion candidate unless `asServing` is false.
 */

const db = getTestDb();
const routes = foodRoutes(testAuth);
const PATH = "/api/v1/foods";

type Json = Record<string, unknown> & { error: { code: string; fields: Record<string, string> } };

beforeAll(() => {
  vi.stubEnv("DATABASE_URL", testDatabaseUrl());
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await closeAllDbClients();
  await closeTestDb();
});

function create(owner: string, body: unknown) {
  return call(routes.create, PATH, { method: "POST", owner, key: crypto.randomUUID(), body });
}

/** The potato-chip label of the DESIGN-8 mock: per 1 bag of 60 g. */
const CHIPS = { name: "ポテトチップス うすしお", baseUnit: "g", calories: 336, proteinG: 2.8, fatG: 21.6, carbG: 32.4, saltG: 0.3 };
const BAG = { label: "1袋", quantity: 60 };

async function row(id: string) {
  const [food] = await db.select().from(foods).where(eq(foods.id, id));
  return food!;
}

describe("creating an own food per serving (FOOD-17)", () => {
  it("stores the values per 100 g: 336 kcal per 60 g saves 560", async () => {
    const owner = await createOwner();
    const res = await create(owner, { ...CHIPS, basis: BAG });
    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({ calories: 560, proteinG: 4.667, fatG: 36, carbG: 54, sugarG: null, fiberG: null, saltG: 0.5 });
    // The stored row, not only the response, holds the converted values, all typed by the user.
    const stored = await row(res.json!.id as string);
    expect(stored).toMatchObject({ calories: 560, proteinG: 4.667, fatG: 36, carbG: 54, saltG: 0.5, sugarG: null, origin: "user" });
    expect(stored).toMatchObject({ caloriesSrc: "user", proteinSrc: "user", saltSrc: "user", sugarSrc: null });
  });

  it("rounds to the column scale (kcal 2 decimals, grams 3), half up", async () => {
    const owner = await createOwner();
    const res = await create(owner, { name: "x", baseUnit: "g", calories: 100, proteinG: 1, fatG: 0.001, carbG: 2.8, basis: { label: "1個", quantity: 30 } });
    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({ calories: 333.33, proteinG: 3.333, fatG: 0.003, carbG: 9.333 });
    const tie = await create(owner, { name: "y", baseUnit: "g", calories: 0.01, proteinG: 0.001, fatG: 0, carbG: 0, basis: { label: "1粒", quantity: 8 } });
    expect(tie.json).toMatchObject({ calories: 0.13, proteinG: 0.013 });
    // A typed value finer than the column is converted exactly and rounded once: 0.0015 per 1 g is 0.15, not 0.2.
    const fine = await create(owner, { name: "z", baseUnit: "g", calories: 1, proteinG: 0.0015, fatG: 0.0004, carbG: 0, basis: { label: "1粒", quantity: 1 } });
    expect(fine.status).toBe(201);
    expect(fine.json).toMatchObject({ calories: 100, proteinG: 0.15, fatG: 0.04 });
    const [stored] = await db.select().from(foods).where(eq(foods.id, fine.json!.id as string));
    expect(stored).toMatchObject({ proteinG: 0.15, fatG: 0.04 });
  });

  it("makes the basis the first conversion candidate, before the ones sent, as the user's own", async () => {
    const owner = await createOwner();
    const res = await create(owner, { ...CHIPS, basis: BAG, servings: [{ kind: "package", label: "1箱", quantity: 180 }] });
    expect(res.status).toBe(201);
    expect(res.json!.servings).toMatchObject([
      { kind: "serving", label: "1袋", labelEn: null, quantity: 60 },
      { kind: "package", label: "1箱", quantity: 180 },
    ]);
    const rows = await db.select().from(foodServings).where(eq(foodServings.foodId, res.json!.id as string));
    expect(rows.find((serving) => serving.label === "1袋")).toMatchObject({ position: 0, provenance: "user", ownerId: owner });
  });

  it("leaves the basis out of the candidates when the user removed it (asServing: false), still converting", async () => {
    const owner = await createOwner();
    const res = await create(owner, { ...CHIPS, basis: { ...BAG, asServing: false } });
    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({ calories: 560, servings: [] });
  });

  it("reads an ml food per 100 ml, with the 200 g per 100 ml bound after conversion", async () => {
    const owner = await createOwner();
    const bottle = { label: "1本", quantity: 500 };
    const res = await create(owner, { name: "スポーツ飲料", baseUnit: "ml", calories: 105, proteinG: 0, fatG: 0, carbG: 26, saltG: 0.5, basis: bottle });
    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({ baseUnit: "ml", calories: 21, carbG: 5.2, saltG: 0.1, servings: [{ label: "1本", quantity: 500 }] });
    // 150 g in 50 ml is 300 g per 100 ml: past the ml bound, refused on that field.
    const syrup = await create(owner, { name: "シロップ", baseUnit: "ml", calories: 100, proteinG: 0, fatG: 0, carbG: 150, basis: { label: "1本", quantity: 50 } });
    expect(syrup.status).toBe(422);
    expect(Object.keys((syrup.json as Json).error.fields)).toEqual(["carbG"]);
    // The same grams in g would be per 100 g: 100 g in 50 g → 200 > 100.
    const gFood = await create(owner, { name: "z", baseUnit: "g", calories: 100, proteinG: 0, fatG: 0, carbG: 100, basis: { label: "1個", quantity: 50 } });
    expect(Object.keys((gFood.json as Json).error.fields)).toEqual(["carbG"]);
  });

  it("refuses a value that converts past the B-020 bounds on that field only, and accepts one exactly at the bound", async () => {
    const owner = await createOwner();
    // 700 kcal per 60 g is 1166.67 per 100 g (> 1000); the raw 700 alone would pass.
    const tooMuch = await create(owner, { ...CHIPS, calories: 700, basis: BAG });
    expect(tooMuch.status).toBe(422);
    const error = (tooMuch.json as Json).error;
    expect(error.code).toBe("validation_failed");
    expect(Object.keys(error.fields)).toEqual(["calories"]);
    expect(error.fields.calories).toMatch(/per 100g once converted/);
    // 61 g of fat per 60 g is 101.667 g per 100 g.
    const fat = await create(owner, { ...CHIPS, fatG: 61, basis: BAG });
    expect(Object.keys((fat.json as Json).error.fields)).toEqual(["fatG"]);
    // Exactly the bound: 600 kcal and 60 g of carbs per 60 g are 1000 kcal and 100 g.
    const edge = await create(owner, { ...CHIPS, calories: 600, carbG: 60, basis: BAG });
    expect(edge.status).toBe(201);
    expect(edge.json).toMatchObject({ calories: 1000, carbG: 100 });
    // A raw per-serving value above the per-100 bound is fine when it converts below it.
    const bigPack = await create(owner, { name: "大袋", baseUnit: "g", calories: 1500, proteinG: 150, fatG: 0, carbG: 0, basis: { label: "1袋", quantity: 300 } });
    expect(bigPack.status).toBe(201);
    expect(bigPack.json).toMatchObject({ calories: 500, proteinG: 50 });
    expect(await db.select().from(foods).where(eq(foods.ownerId, owner))).toHaveLength(2);
  });

  it("refuses a missing, zero or malformed basis amount and a blank label as basis fields", async () => {
    const owner = await createOwner();
    const cases: [unknown, string][] = [
      [{ label: "1袋" }, "basis.quantity"],
      [{ label: "1袋", quantity: 0 }, "basis.quantity"],
      [{ label: "1袋", quantity: 100_001 }, "basis.quantity"],
      [{ label: "1袋", quantity: 1.0005 }, "basis.quantity"],
      [{ label: "  ", quantity: 60 }, "basis.label"],
      [{ label: "a".repeat(65), quantity: 60 }, "basis.label"],
      [{ label: "1袋", quantity: 60, kind: "package" }, "basis"],
    ];
    for (const [basis, field] of cases) {
      const res = await create(owner, { ...CHIPS, basis });
      expect(res.status, JSON.stringify(basis)).toBe(422);
      expect((res.json as Json).error.fields, JSON.stringify(basis)).toHaveProperty(field);
    }
    expect(await db.select().from(foods).where(eq(foods.ownerId, owner))).toHaveLength(0);
  });

  it("refuses a non-finite value as that field's 422, not a 500 (JSON 1e400 is Infinity)", async () => {
    const owner = await createOwner();
    const raw = (values: string) =>
      `{"name":"x","baseUnit":"g",${values},"basis":{"label":"1袋","quantity":60}}`;
    const huge = await create(owner, raw(`"calories":1e400,"proteinG":1,"fatG":1,"carbG":1`));
    expect(huge.status).toBe(422);
    expect(Object.keys((huge.json as Json).error.fields)).toEqual(["calories"]);
    const negative = await create(owner, raw(`"calories":100,"proteinG":1,"fatG":1,"carbG":1,"saltG":-1e400`));
    expect(negative.status).toBe(422);
    expect(Object.keys((negative.json as Json).error.fields)).toEqual(["saltG"]);
    expect(await db.select().from(foods).where(eq(foods.ownerId, owner))).toHaveLength(0);
  });

  it("reports every field error together when the basis itself is invalid", async () => {
    const owner = await createOwner();
    const servings = Array.from({ length: SERVINGS_PER_FOOD_MAX }, (_, index) => ({ kind: "serving", label: `${index + 1}個`, quantity: index + 1 }));
    const res = await create(owner, { ...CHIPS, name: " ", fatG: -1, servings, basis: { label: "1袋", quantity: 0 } });
    expect(res.status).toBe(422);
    expect(Object.keys((res.json as Json).error.fields).sort()).toEqual(["basis.quantity", "fatG", "name", "servings"]);
  });

  it("counts the basis candidate in the 12-candidate limit", async () => {
    const owner = await createOwner();
    const servings = Array.from({ length: SERVINGS_PER_FOOD_MAX }, (_, index) => ({ kind: "serving", label: `${index + 1}個`, quantity: index + 1 }));
    const full = await create(owner, { ...CHIPS, basis: BAG, servings });
    expect(full.status).toBe(422);
    expect((full.json as Json).error.fields).toHaveProperty("servings");
    const removed = await create(owner, { ...CHIPS, basis: { ...BAG, asServing: false }, servings });
    expect(removed.status).toBe(201);
    expect((removed.json!.servings as unknown[]).length).toBe(SERVINGS_PER_FOOD_MAX);
  });

  it("keeps the per-100 path as it was: no basis means the values are stored as sent, with the per-100 bounds", async () => {
    const owner = await createOwner();
    const plain = await create(owner, { ...CHIPS });
    expect(plain.status).toBe(201);
    expect(plain.json).toMatchObject({ calories: 336, proteinG: 2.8, fatG: 21.6, carbG: 32.4, saltG: 0.3, servings: [] });
    const tooMuch = await create(owner, { ...CHIPS, calories: 1000.01 });
    expect(Object.keys((tooMuch.json as Json).error.fields)).toEqual(["calories"]);
    const decimals = await create(owner, { ...CHIPS, calories: 12.345 });
    expect(Object.keys((decimals.json as Json).error.fields)).toEqual(["calories"]);
    // Errors on several fields are reported together, as before.
    const several = await create(owner, { ...CHIPS, name: " ", fatG: 101 });
    expect(Object.keys((several.json as Json).error.fields).sort()).toEqual(["fatG", "name"]);
  });
});
