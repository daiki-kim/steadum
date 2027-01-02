import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import { customMenuItems, customMenus, foodEntries, foods, users } from "@/server/db/schema";
import { catalogId } from "@/server/db/seed";
import { foodRoutes } from "@/server/foods";
import { mealRoutes } from "@/server/meals";
import { expandMenu, menuRoutes, updateMenu } from "@/server/menus";
import type { Menu, MenuExpansion } from "@/shared/menus";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";

const db = getTestDb();
const routes = menuRoutes(testAuth);
const foodApi = foodRoutes(testAuth);
const mealApi = mealRoutes(testAuth);
const PATH = "/api/v1/custom-menus";

const RICE = catalogId("food", "rice-cooked"); // 156 kcal, P 2.5, F 0.3, C 37.1, sugar 35.6, fiber 1.5, salt 0
const EGG = catalogId("food", "egg"); // 142 kcal, P 12.2, F 10.2, C 0.4, sugar 0.4, fiber 0, salt 0.4
const ONIGIRI = catalogId("food", "onigiri-salmon"); // 175, 4.0, 1.6, 36.0, sugar/fiber missing, salt 1.0

const NOT_FOUND = { error: { code: "not_found", message: "Resource not found." } };
const OWN = { calories: 200, proteinG: 20, fatG: 10, carbG: 5, sugarG: 1, fiberG: null, saltG: 0.5 };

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

const key = () => crypto.randomUUID();

function list(owner: string, query = "") {
  return call(routes.list, `${PATH}${query}`, { owner });
}

function create(owner: string, body: unknown, idempotencyKey = key()) {
  return call(routes.create, PATH, { method: "POST", owner, key: idempotencyKey, body });
}

function get(owner: string, id: string) {
  return call(routes.get, `${PATH}/${id}`, { owner, params: { id } });
}

function patch(owner: string, id: string, body: unknown) {
  return call(routes.update, `${PATH}/${id}`, { method: "PATCH", owner, key: key(), body, params: { id } });
}

function expand(owner: string, id: string, body: unknown, idempotencyKey = key()) {
  return call(routes.expand, `${PATH}/${id}/food-entries`, { method: "POST", owner, key: idempotencyKey, body, params: { id } });
}

async function createMenu(owner: string, body: Record<string, unknown> = {}): Promise<Menu> {
  const res = await create(owner, {
    name: "朝定食",
    items: [
      { foodId: RICE, quantity: 150 },
      { foodId: EGG, quantity: 50 },
    ],
    ...body,
  });
  expect(res.status).toBe(201);
  return res.json as unknown as Menu;
}

async function ownFood(owner: string, values: Record<string, unknown> = {}) {
  const res = await call(foodApi.create, "/api/v1/foods", {
    method: "POST",
    owner,
    key: key(),
    body: { name: `自作-${crypto.randomUUID().slice(0, 8)}`, baseUnit: "g", ...OWN, ...values },
  });
  expect(res.status).toBe(201);
  return res.json as unknown as { id: string; version: number };
}

async function itemRows(menuId: string) {
  return db.select().from(customMenuItems).where(eq(customMenuItems.menuId, menuId)).orderBy(asc(customMenuItems.position));
}

async function entriesOf(owner: string) {
  return db.select().from(foodEntries).where(eq(foodEntries.ownerId, owner)).orderBy(asc(foodEntries.createdAt), asc(foodEntries.id));
}

/** 2026-06-10T20:00Z: still 06-10 in UTC, already 06-11 in Tokyo (the default time zone). */
const NOW = new Date("2026-06-10T20:00:00Z");

function freezeClock() {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}

describe("POST /api/v1/custom-menus", () => {
  it("creates a menu with name, note, foods and default amounts; the unit comes from each food, totals from the amounts", async () => {
    const owner = await createOwner();
    const res = await create(owner, {
      name: "  朝定食  ",
      note: "平日用",
      items: [
        { foodId: RICE, quantity: 150 },
        { foodId: EGG, quantity: 50 },
      ],
    });
    expect(res.status).toBe(201);
    const menu = res.json as unknown as Menu;
    expect(menu).toEqual({
      id: expect.any(String),
      name: "朝定食",
      note: "平日用",
      items: [
        {
          id: expect.any(String),
          foodId: RICE,
          name: "ごはん(精白米)",
          nameEn: "Cooked white rice",
          unit: "g",
          quantity: 150,
          basis: { calories: 156, proteinG: 2.5, fatG: 0.3, carbG: 37.1, sugarG: 35.6, fiberG: 1.5, saltG: 0 },
          sources: { calories: "table", proteinG: "table", fatG: "table", carbG: "table", sugarG: "derived", fiberG: "table", saltG: "table" },
          common: true,
          archived: false,
        },
        expect.objectContaining({ foodId: EGG, unit: "g", quantity: 50 }),
      ],
      // rice 150 g: 234 / 3.75 / 0.45 / 55.65; egg 50 g: 71 / 6.1 / 5.1 / 0.2
      totals: {
        calories: { value: 305, complete: true },
        proteinG: { value: 9.85, complete: true },
        fatG: { value: 5.55, complete: true },
        carbG: { value: 55.85, complete: true },
        sugarG: { value: 53.6, complete: true },
        fiberG: { value: 2.25, complete: true },
        saltG: { value: 0.2, complete: true },
      },
      archived: false,
      version: 1,
    });
    const [row] = await db.select().from(customMenus).where(eq(customMenus.id, menu.id));
    expect(row).toMatchObject({ ownerId: owner, name: "朝定食", note: "平日用" });
    expect((await itemRows(menu.id)).map((r) => [r.foodId, r.quantity, r.position, r.ownerId])).toEqual([
      [RICE, 150, 0, owner],
      [EGG, 50, 1, owner],
    ]);
  });

  it("adds only the known values and marks a total incomplete when a food lacks it (判明分のみ), never as 0", async () => {
    const owner = await createOwner();
    const menu = await createMenu(owner, {
      items: [
        { foodId: ONIGIRI, quantity: 110 },
        { foodId: RICE, quantity: 100 },
      ],
    });
    expect(menu.totals.sugarG).toEqual({ value: 35.6, complete: false });
    expect(menu.totals.fiberG).toEqual({ value: 1.5, complete: false });
    expect(menu.totals.calories).toEqual({ value: 348.5, complete: true });
  });

  it("carries each food's value sources, an own food's as user (FOOD-15: the menu screens cite the tables from them)", async () => {
    const owner = await createOwner();
    const own = await ownFood(owner);
    const menu = await createMenu(owner, { items: [{ foodId: ONIGIRI, quantity: 110 }, { foodId: own.id, quantity: 100 }] });
    expect(menu.items.map((item) => item.sources)).toEqual([
      { calories: "typical", proteinG: "typical", fatG: "typical", carbG: "typical", sugarG: null, fiberG: null, saltG: "typical" },
      { calories: "user", proteinG: "user", fatG: "user", carbG: "user", sugarG: "user", fiberG: null, saltG: "user" },
    ]);
  });

  it("defaults the note to empty", async () => {
    const owner = await createOwner();
    const menu = await createMenu(owner);
    expect(menu.note).toBe("");
  });

  it.each([
    ["no foods", { name: "x", items: [] }],
    ["items left out", { name: "x" }],
    ["a repeated food", { name: "x", items: [{ foodId: RICE, quantity: 1 }, { foodId: RICE, quantity: 2 }] }],
    ["a zero amount", { name: "x", items: [{ foodId: RICE, quantity: 0 }] }],
    ["a string amount", { name: "x", items: [{ foodId: RICE, quantity: "100" }] }],
    ["4 decimals", { name: "x", items: [{ foodId: RICE, quantity: 1.0001 }] }],
    ["over 100000", { name: "x", items: [{ foodId: RICE, quantity: 100000.001 }] }],
    ["a blank name", { name: "   ", items: [{ foodId: RICE, quantity: 1 }] }],
    ["101 characters", { name: "a".repeat(101), items: [{ foodId: RICE, quantity: 1 }] }],
    ["a null note", { name: "x", note: null, items: [{ foodId: RICE, quantity: 1 }] }],
    ["a unit key", { name: "x", items: [{ foodId: RICE, quantity: 1, unit: "g" }] }],
    ["31 foods", { name: "x", items: Array.from({ length: 31 }, () => ({ foodId: crypto.randomUUID(), quantity: 1 })) }],
  ])("refuses %s with 422 and creates nothing", async (_, body) => {
    const owner = await createOwner();
    const res = await create(owner, body);
    expect(res.status).toBe(422);
    expect(res.json?.error.code).toBe("validation_failed");
    expect(await db.select().from(customMenus).where(eq(customMenus.ownerId, owner))).toEqual([]);
  });

  it("accepts the owner's own foods, archived ones included", async () => {
    const owner = await createOwner();
    const food = await ownFood(owner);
    await call(foodApi.update, `/api/v1/foods/${food.id}`, { method: "PATCH", owner, key: key(), params: { id: food.id }, body: { version: food.version, archived: true } });
    const menu = await createMenu(owner, { items: [{ foodId: food.id, quantity: 80 }] });
    expect(menu.items).toEqual([expect.objectContaining({ foodId: food.id, common: false, archived: true, nameEn: null })]);
  });

  it("answers another owner's food exactly like an unknown food id (404) and creates nothing", async () => {
    const owner = await createOwner();
    const other = await ownFood(await createOwner());
    for (const foodId of [other.id, crypto.randomUUID()]) {
      const res = await create(owner, { name: "x", items: [{ foodId: RICE, quantity: 1 }, { foodId, quantity: 1 }] });
      expect(res.status).toBe(404);
      expect(res.json).toEqual(NOT_FOUND);
    }
    expect(await db.select().from(customMenus).where(eq(customMenus.ownerId, owner))).toEqual([]);
  });

  it("replays a resent request instead of creating a second menu", async () => {
    const owner = await createOwner();
    const idempotencyKey = key();
    const body = { name: "x", items: [{ foodId: RICE, quantity: 1 }] };
    const first = await create(owner, body, idempotencyKey);
    const second = await create(owner, body, idempotencyKey);
    expect(second.status).toBe(201);
    expect(second.headers.get("Idempotent-Replayed")).toBe("true");
    expect(second.json).toEqual(first.json);
    expect(await db.select().from(customMenus).where(eq(customMenus.ownerId, owner))).toHaveLength(1);
  });

  it("is 401 without a session", async () => {
    const res = await call(routes.create, PATH, { method: "POST", key: key(), body: { name: "x", items: [{ foodId: RICE, quantity: 1 }] } });
    expect(res.status).toBe(401);
  });
});

describe("GET /api/v1/custom-menus", () => {
  it("lists only the owner's own menus by name, then creation, leaving archived ones out unless asked", async () => {
    const owner = await createOwner();
    const b = await createMenu(owner, { name: "B" });
    const a1 = await createMenu(owner, { name: "A" });
    const a2 = await createMenu(owner, { name: "A" });
    const archived = await createMenu(owner, { name: "0" });
    await patch(owner, archived.id, { version: 1, archived: true });
    await createMenu(await createOwner(), { name: "A" });

    const res = await list(owner);
    expect(res.status).toBe(200);
    expect((res.json as unknown as { items: Menu[] }).items.map((m) => m.id)).toEqual([a1.id, a2.id, b.id]);
    expect((res.json as unknown as { items: Menu[] }).items[0]!.items.map((item) => item.foodId)).toEqual([RICE, EGG]);
    const all = await list(owner, "?includeArchived=true");
    expect((all.json as unknown as { items: Menu[] }).items.map((m) => m.id)).toEqual([archived.id, a1.id, a2.id, b.id]);
  });

  it("rejects an unknown includeArchived value with 422", async () => {
    expect((await list(await createOwner(), "?includeArchived=yes")).status).toBe(422);
  });
});

describe("GET /api/v1/custom-menus/[id]", () => {
  it("returns the owner's menu and answers another owner's, an unknown or a malformed id with the same 404", async () => {
    const owner = await createOwner();
    const mine = await createMenu(owner);
    expect((await get(owner, mine.id)).json).toEqual(mine);
    for (const [who, id] of [
      [await createOwner(), mine.id],
      [owner, crypto.randomUUID()],
      [owner, "not-a-uuid"],
    ] as const) {
      const res = await get(who, id);
      expect(res.status).toBe(404);
      expect(res.json).toEqual(NOT_FOUND);
    }
  });
});

describe("PATCH /api/v1/custom-menus/[id]", () => {
  it("changes only the sent keys and bumps the version (omitted items keep the foods and their item ids)", async () => {
    const owner = await createOwner();
    const menu = await createMenu(owner, { note: "メモ" });
    const res = await patch(owner, menu.id, { version: 1, name: "朝ごはん" });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ...menu, name: "朝ごはん", version: 2 });
  });

  it("clears the note with an empty string, and replaces the item list (order, amounts, foods) with new item ids", async () => {
    const owner = await createOwner();
    const menu = await createMenu(owner, { note: "メモ" });
    const res = await patch(owner, menu.id, {
      version: 1,
      note: "",
      items: [
        { foodId: EGG, quantity: 100 },
        { foodId: ONIGIRI, quantity: 110 },
      ],
    });
    expect(res.status).toBe(200);
    const updated = res.json as unknown as Menu;
    expect(updated.note).toBe("");
    expect(updated.items.map((item) => [item.foodId, item.quantity])).toEqual([
      [EGG, 100],
      [ONIGIRI, 110],
    ]);
    expect(updated.items.some((item) => menu.items.some((old) => old.id === item.id))).toBe(false);
    expect((await itemRows(menu.id)).map((r) => [r.foodId, r.position])).toEqual([
      [EGG, 0],
      [ONIGIRI, 1],
    ]);
  });

  it("refuses an empty item list (422) and another owner's food (the unknown-id 404), leaving the menu unchanged", async () => {
    const owner = await createOwner();
    const menu = await createMenu(owner);
    expect((await patch(owner, menu.id, { version: 1, items: [] })).status).toBe(422);
    const other = await ownFood(await createOwner());
    const res = await patch(owner, menu.id, { version: 1, items: [{ foodId: other.id, quantity: 1 }] });
    expect(res.status).toBe(404);
    expect(res.json).toEqual(NOT_FOUND);
    expect((await get(owner, menu.id)).json).toEqual(menu);
  });

  it("is 409 version_conflict carrying the latest menu when the version is stale, and writes nothing", async () => {
    const owner = await createOwner();
    const menu = await createMenu(owner);
    await patch(owner, menu.id, { version: 1, name: "v2" });
    const res = await patch(owner, menu.id, { version: 1, name: "stale", items: [{ foodId: EGG, quantity: 1 }] });
    expect(res.status).toBe(409);
    expect(res.json?.error.code).toBe("version_conflict");
    expect(res.json?.error.current).toMatchObject({ name: "v2", version: 2 });
    expect((await itemRows(menu.id)).map((r) => r.foodId)).toEqual([RICE, EGG]);
  });

  it("requires the version", async () => {
    const owner = await createOwner();
    const menu = await createMenu(owner);
    expect((await patch(owner, menu.id, { name: "x" })).status).toBe(422);
    expect((await patch(owner, menu.id, { version: 1.5, name: "x" })).status).toBe(422);
  });

  it("treats another owner's menu as unknown (id and version both match) and leaves it and its items unchanged", async () => {
    const owner = await createOwner();
    const theirs = await createMenu(await createOwner());
    const res = await patch(owner, theirs.id, { version: 1, name: "mine now", items: [{ foodId: ONIGIRI, quantity: 1 }] });
    expect(res.status).toBe(404);
    expect(res.json).toEqual(NOT_FOUND);
    const [row] = await db.select().from(customMenus).where(eq(customMenus.id, theirs.id));
    expect(row).toMatchObject({ name: "朝定食", version: 1 });
    expect((await itemRows(theirs.id)).map((r) => r.foodId)).toEqual([RICE, EGG]);
  });

  it("archives (keeping the menu and its foods) and restores", async () => {
    const owner = await createOwner();
    const menu = await createMenu(owner);
    const archived = await patch(owner, menu.id, { version: 1, archived: true });
    expect(archived.json).toMatchObject({ archived: true, version: 2, items: menu.items });
    const restored = await patch(owner, menu.id, { version: 2, archived: false });
    expect(restored.json).toMatchObject({ archived: false, version: 3 });
  });
});

describe("POST /api/v1/custom-menus/[id]/food-entries (expansion)", () => {
  freezeClock();

  it("logs each food as its own entry in menu order with its default amount and snapshot (no total entry)", async () => {
    const owner = await createOwner();
    const menu = await createMenu(owner);
    const res = await expand(owner, menu.id, { localDate: "2026-06-11", meal: "breakfast" });
    expect(res.status).toBe(201);
    const body = res.json as unknown as MenuExpansion;
    expect(body.localDate).toBe("2026-06-11");
    expect(body.meal).toBe("breakfast");
    expect(body.entries.map((entry) => [entry.foodId, entry.name, entry.unit, entry.quantity, entry.calories, entry.meal, entry.localDate])).toEqual([
      [RICE, "ごはん(精白米)", "g", 150, 234, "breakfast", "2026-06-11"],
      [EGG, "鶏卵(全卵・生)", "g", 50, 71, "breakfast", "2026-06-11"],
    ]);
    const rows = await entriesOf(owner);
    expect(rows.map((row) => row.id)).toEqual(body.entries.map((entry) => entry.id));
    expect(rows.map((row) => row.foodId)).toEqual([RICE, EGG]);

    // The day shows them as two entries of breakfast, in menu order.
    const day = await call(mealApi.day, "/api/v1/food-days/2026-06-11", { owner, params: { date: "2026-06-11" } });
    const breakfast = (day.json as unknown as { meals: { meal: string; entries: { foodId: string }[] }[] }).meals[0]!;
    expect(breakfast.entries.map((entry) => entry.foodId)).toEqual([RICE, EGG]);
  });

  it("uses the adjusted amounts sent per item, without changing the menu", async () => {
    const owner = await createOwner();
    const menu = await createMenu(owner);
    const [rice, egg] = menu.items;
    const res = await expand(owner, menu.id, {
      localDate: "2026-06-10",
      meal: "dinner",
      items: [
        { itemId: egg!.id, quantity: 100 },
        { itemId: rice!.id, quantity: 200 },
      ],
    });
    expect(res.status).toBe(201);
    expect((res.json as unknown as MenuExpansion).entries.map((entry) => [entry.foodId, entry.quantity, entry.calories])).toEqual([
      [RICE, 200, 312],
      [EGG, 100, 142],
    ]);
    expect((await get(owner, menu.id)).json).toEqual(menu);
  });

  it("refuses a future day with 422 future_date and logs nothing", async () => {
    const owner = await createOwner();
    const menu = await createMenu(owner);
    const res = await expand(owner, menu.id, { localDate: "2026-06-12", meal: "lunch" });
    expect(res.status).toBe(422);
    expect(res.json?.error).toMatchObject({ code: "future_date", fields: { localDate: expect.any(String) } });
    expect(await entriesOf(owner)).toEqual([]);
  });

  it("refuses a zero amount for one item with 422 and logs none of the foods", async () => {
    const owner = await createOwner();
    const menu = await createMenu(owner);
    const res = await expand(owner, menu.id, {
      localDate: "2026-06-10",
      meal: "lunch",
      items: [
        { itemId: menu.items[0]!.id, quantity: 100 },
        { itemId: menu.items[1]!.id, quantity: 0 },
      ],
    });
    expect(res.status).toBe(422);
    expect(await entriesOf(owner)).toEqual([]);
  });

  it("is 409 menu_changed and logs nothing when the sent items are not exactly the menu's current items", async () => {
    const owner = await createOwner();
    const menu = await createMenu(owner);
    const [rice, egg] = menu.items;
    // Edited after the screen read it: the old item ids are gone.
    await patch(owner, menu.id, { version: 1, items: [{ foodId: RICE, quantity: 150 }, { foodId: EGG, quantity: 50 }, { foodId: ONIGIRI, quantity: 110 }] });
    for (const items of [
      [
        { itemId: rice!.id, quantity: 150 },
        { itemId: egg!.id, quantity: 50 },
      ],
      [],
    ]) {
      const res = await expand(owner, menu.id, { localDate: "2026-06-10", meal: "lunch", items });
      expect(res.status).toBe(409);
      expect(res.json?.error.code).toBe("menu_changed");
    }
    const current = (await get(owner, menu.id)).json as unknown as Menu;
    // A subset of the current items is refused too (a food the user did not see would be skipped silently).
    const res = await expand(owner, menu.id, { localDate: "2026-06-10", meal: "lunch", items: [{ itemId: current.items[0]!.id, quantity: 1 }] });
    expect(res.status).toBe(409);
    expect(await entriesOf(owner)).toEqual([]);
  });

  it("logs from an archived own food and an archived menu", async () => {
    const owner = await createOwner();
    const food = await ownFood(owner);
    const menu = await createMenu(owner, { items: [{ foodId: food.id, quantity: 50 }] });
    await call(foodApi.update, `/api/v1/foods/${food.id}`, { method: "PATCH", owner, key: key(), params: { id: food.id }, body: { version: food.version, archived: true } });
    await patch(owner, menu.id, { version: 1, archived: true });
    const res = await expand(owner, menu.id, { localDate: "2026-06-10", meal: "snack" });
    expect(res.status).toBe(201);
    expect((res.json as unknown as MenuExpansion).entries).toEqual([expect.objectContaining({ foodId: food.id, quantity: 50, calories: 100 })]);
  });

  it("answers another owner's menu (and an unknown id) with the same 404 and logs nothing for either owner", async () => {
    const owner = await createOwner();
    const otherOwner = await createOwner();
    const theirs = await createMenu(otherOwner);
    for (const id of [theirs.id, crypto.randomUUID()]) {
      const res = await expand(owner, id, { localDate: "2026-06-10", meal: "lunch" });
      expect(res.status).toBe(404);
      expect(res.json).toEqual(NOT_FOUND);
    }
    // Even with the other owner's real item ids.
    const res = await expand(owner, theirs.id, { localDate: "2026-06-10", meal: "lunch", items: theirs.items.map((item) => ({ itemId: item.id, quantity: item.quantity })) });
    expect(res.status).toBe(404);
    expect(await entriesOf(owner)).toEqual([]);
    expect(await entriesOf(otherOwner)).toEqual([]);
  });

  it("is idempotent: resending with the same key logs the foods once and replays the response", async () => {
    const owner = await createOwner();
    const menu = await createMenu(owner);
    const idempotencyKey = key();
    const body = { localDate: "2026-06-10", meal: "lunch" };
    const first = await expand(owner, menu.id, body, idempotencyKey);
    const second = await expand(owner, menu.id, body, idempotencyKey);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers.get("Idempotent-Replayed")).toBe("true");
    expect(second.json).toEqual(first.json);
    expect(await entriesOf(owner)).toHaveLength(2);
    // The same key on another menu is another request (the scope has the menu id).
    const other = await createMenu(owner);
    const third = await expand(owner, other.id, body, idempotencyKey);
    expect(third.status).toBe(201);
    expect(third.headers.get("Idempotent-Replayed")).toBeNull();
    expect(await entriesOf(owner)).toHaveLength(4);
  });

  it.each([
    ["a bad meal", { localDate: "2026-06-10", meal: "brunch" }],
    ["an impossible date", { localDate: "2026-02-30", meal: "lunch" }],
    ["a nutrient key", { localDate: "2026-06-10", meal: "lunch", calories: 1 }],
    ["meal left out", { localDate: "2026-06-10" }],
    ["a repeated item", { localDate: "2026-06-10", meal: "lunch", items: [{ itemId: "00000000-0000-4000-8000-000000000000", quantity: 1 }, { itemId: "00000000-0000-4000-8000-000000000000", quantity: 2 }] }],
    ["a string amount", { localDate: "2026-06-10", meal: "lunch", items: [{ itemId: "00000000-0000-4000-8000-000000000000", quantity: "1" }] }],
  ])("refuses %s with 422", async (_, body) => {
    const owner = await createOwner();
    const menu = await createMenu(owner);
    const res = await expand(owner, menu.id, body);
    expect(res.status).toBe(422);
    expect(await entriesOf(owner)).toEqual([]);
  });
});

describe("menu changes never reach logged entries (spec 7.5, 17.2)", () => {
  it("editing the menu's amounts and foods, then archiving it, leaves expanded entries as they were", async () => {
    const owner = await createOwner();
    const menu = await createMenu(owner);
    const res = await expand(owner, menu.id, { localDate: "2026-06-01", meal: "breakfast" });
    expect(res.status).toBe(201);
    const before = await entriesOf(owner);

    await patch(owner, menu.id, { version: 1, name: "別名", items: [{ foodId: ONIGIRI, quantity: 300 }] });
    await patch(owner, menu.id, { version: 2, archived: true });

    expect(await entriesOf(owner)).toEqual(before);
    expect(before.map((row) => [row.foodId, row.quantity])).toEqual([
      [RICE, 150],
      [EGG, 50],
    ]);
  });

  it("an entry expanded from a menu can be corrected for that day only; the menu keeps its default amount", async () => {
    const owner = await createOwner();
    const menu = await createMenu(owner);
    const expansion = (await expand(owner, menu.id, { localDate: "2026-06-01", meal: "breakfast" })).json as unknown as MenuExpansion;
    const entry = expansion.entries[0]!;
    const corrected = await call(mealApi.update, `/api/v1/food-entries/${entry.id}`, { method: "PATCH", owner, key: key(), params: { id: entry.id }, body: { version: entry.version, quantity: 300 } });
    expect(corrected.status).toBe(200);
    expect((await get(owner, menu.id)).json).toEqual(menu);
  });
});

describe("expansion under concurrency", () => {
  async function waitUntilBlocked(pid: number) {
    for (let i = 0; i < 200; i++) {
      const rows = await db.execute<{ wait_event_type: string | null }>(sql`SELECT wait_event_type FROM pg_stat_activity WHERE pid = ${pid}`);
      if (rows[0]?.wait_event_type === "Lock") return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`backend ${pid} never blocked on a lock`);
  }

  it("an edit of the menu waits for an expansion in progress, so the expansion logs the items it read", async () => {
    const owner = await createOwner();
    const menu = await createMenu(owner);

    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let done!: () => void;
    const expanded = new Promise<void>((resolve) => (done = resolve));
    const tx1 = db.transaction(async (tx) => {
      await expandMenu(tx, owner, menu.id, { localDate: "2026-06-01", meal: "lunch" });
      done();
      await held;
    });
    await expanded;

    let pid!: (n: number) => void;
    const pidKnown = new Promise<number>((resolve) => (pid = resolve));
    const tx2 = db.transaction(async (tx) => {
      const [row] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
      pid(row!.pid);
      return updateMenu(tx, owner, menu.id, { version: 1, items: [{ foodId: ONIGIRI, quantity: 1 }] });
    });
    await waitUntilBlocked(await pidKnown);
    release();
    await tx1;
    await tx2;
    expect((await entriesOf(owner)).map((row) => [row.foodId, row.quantity])).toEqual([
      [RICE, 150],
      [EGG, 50],
    ]);
    expect((await itemRows(menu.id)).map((row) => row.foodId)).toEqual([ONIGIRI]);
  });
});

describe("withdrawal and catalog removal", () => {
  it("removes the owner's menus and their items with the owner, leaving other owners' menus", async () => {
    const owner = await createOwner();
    const mine = await createMenu(owner);
    const kept = await createMenu(await createOwner());
    await db.delete(users).where(eq(users.id, owner));
    expect(await db.select().from(customMenus).where(eq(customMenus.id, mine.id))).toEqual([]);
    expect(await itemRows(mine.id)).toEqual([]);
    expect(await itemRows(kept.id)).toHaveLength(2);
  });

  it("drops a removed own food from the menu (definition reference cascades)", async () => {
    const owner = await createOwner();
    const food = await ownFood(owner);
    const menu = await createMenu(owner, { items: [{ foodId: food.id, quantity: 1 }, { foodId: RICE, quantity: 1 }] });
    await db.delete(foods).where(and(eq(foods.id, food.id), eq(foods.ownerId, owner)));
    expect(((await get(owner, menu.id)).json as unknown as Menu).items.map((item) => item.foodId)).toEqual([RICE]);
  });
});
