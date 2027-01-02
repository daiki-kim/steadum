import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import { foods, foodServings, users } from "@/server/db/schema";
import { catalogId } from "@/server/db/seed";
import { addServing, foodRoutes } from "@/server/foods";
import { FOOD_BASE_UNITS, FOOD_KINDS, SERVING_KINDS } from "@/shared/foods";
import { BASE_UNITS, FOOD_KINDS as DB_FOOD_KINDS, SERVING_KINDS as DB_SERVING_KINDS } from "@/server/db/tables/enums";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";

const db = getTestDb();
const routes = foodRoutes(testAuth);
const PATH = "/api/v1/foods";

const RICE = catalogId("food", "rice-cooked");
const ONIGIRI = catalogId("food", "onigiri-salmon");
const MILK = catalogId("food", "milk");

const CORE = { calories: 120, proteinG: 10, fatG: 5, carbG: 8 };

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

type Json = Record<string, unknown> & { error: { code: string; fields: Record<string, string>; current?: unknown } };

function key() {
  return crypto.randomUUID();
}

async function list(owner: string, query = "") {
  const res = await call(routes.list, `${PATH}${query}`, { owner });
  return { ...res, items: (res.json?.items ?? []) as Json[] };
}

function create(owner: string, body: unknown, idempotencyKey = key()) {
  return call(routes.create, PATH, { method: "POST", owner, key: idempotencyKey, body });
}

async function createFood(owner: string, body: Record<string, unknown> = {}) {
  const res = await create(owner, { name: `food-${crypto.randomUUID()}`, baseUnit: "g", ...CORE, ...body });
  expect(res.status).toBe(201);
  return res.json as unknown as Json & { id: string; version: number; servings: Json[] };
}

function get(owner: string, id: string) {
  return call(routes.get, `${PATH}/${id}`, { owner, params: { id } });
}

function patch(owner: string, id: string, body: unknown) {
  return call(routes.update, `${PATH}/${id}`, { method: "PATCH", owner, key: key(), params: { id }, body });
}

function postServing(owner: string, id: string, body: unknown) {
  return call(routes.addServing, `${PATH}/${id}/servings`, { method: "POST", owner, key: key(), params: { id }, body });
}

function reorder(owner: string, id: string, servingIds: string[]) {
  return call(routes.reorderServings, `${PATH}/${id}/servings/order`, {
    method: "PUT",
    owner,
    key: key(),
    params: { id },
    body: { servingIds },
  });
}

function removeServing(owner: string, id: string, servingId: string) {
  return call(routes.deleteServing, `${PATH}/${id}/servings/${servingId}`, {
    method: "DELETE",
    owner,
    key: key(),
    params: { id, servingId },
  });
}

async function storedServings(foodId: string) {
  return db
    .select({ id: foodServings.id, ownerId: foodServings.ownerId, position: foodServings.position, label: foodServings.label })
    .from(foodServings)
    .where(eq(foodServings.foodId, foodId))
    .orderBy(asc(foodServings.position));
}

const NOT_FOUND = { error: { code: "not_found", message: "Resource not found." } };

describe("shared vocabulary", () => {
  it("matches the CHECK constraint value sets of the schema", () => {
    expect(FOOD_BASE_UNITS).toEqual(BASE_UNITS);
    expect(FOOD_KINDS).toEqual(DB_FOOD_KINDS);
    expect(SERVING_KINDS).toEqual(DB_SERVING_KINDS);
  });

  it("matches the value sets of the CHECK constraints in the database", async () => {
    const valuesOf = async (name: string) => {
      const rows = await db.execute<{ def: string }>(
        sql`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = ${name}`,
      );
      expect(rows, name).toHaveLength(1);
      return [...rows[0]!.def.matchAll(/'([^']*)'/g)].map((m) => m[1]);
    };
    expect(await valuesOf("food_base_unit_valid")).toEqual([...FOOD_BASE_UNITS]);
    expect(await valuesOf("food_kind_valid")).toEqual([...FOOD_KINDS]);
    expect(await valuesOf("food_serving_kind_valid")).toEqual([...SERVING_KINDS]);
  });
});

describe("GET /api/v1/foods", () => {
  it("lists common foods and the caller's own, never another owner's", async () => {
    const owner = await createOwner();
    const other = await createOwner();
    // Both named like a common food, so only the owner condition can keep theirs out; the query keeps the
    // list under its limit now that the catalog holds the MEXT tables (FOOD-11).
    const mine = await createFood(owner, { name: `ごはん-${crypto.randomUUID()}` });
    const theirs = await createFood(other, { name: `ごはん-${crypto.randomUUID()}` });

    const { status, items } = await list(owner, "?q=ごはん");
    expect(status).toBe(200);
    const ids = items.map((f) => f.id);
    expect(ids).toContain(mine.id);
    expect(ids).toContain(RICE);
    expect(ids).not.toContain(theirs.id);
    // Own foods come first.
    expect(items[0]!.id).toBe(mine.id);
    expect(items.find((f) => f.id === RICE)).toMatchObject({
      name: "ごはん(精白米)",
      nameEn: "Cooked white rice",
      kind: "ingredient",
      baseUnit: "g",
      common: true,
      archived: false,
      servings: [{ kind: "serving", label: "茶碗1杯", labelEn: "1 bowl", quantity: 150 }],
    });
  });

  it("keeps missing nutrients of a common food null (not 0)", async () => {
    const owner = await createOwner();
    const { items } = await list(owner, "?q=おにぎり(鮭)");
    expect(items.find((f) => f.id === ONIGIRI)).toMatchObject({ calories: 175, sugarG: null, fiberG: null, saltG: 1 });
  });

  it("searches Japanese and English names by substring, ignoring case", async () => {
    const owner = await createOwner();
    expect((await list(owner, `?q=${encodeURIComponent("精白")}`)).items.map((f) => f.id)).toContain(RICE);
    const english = (await list(owner, "?q=WHITE%20RICE")).items.map((f) => f.id);
    expect(english).toContain(RICE);
    expect(english).not.toContain(MILK);
    const token = crypto.randomUUID().slice(0, 8);
    const mine = await createFood(owner, { name: `Protein Bar ${token}` });
    expect((await list(owner, `?q=${encodeURIComponent(`BAR ${token.toUpperCase()}`)}`)).items.map((f) => f.id)).toEqual([
      mine.id,
    ]);
  });

  it("ignores symbols in the search text and never reads them as wildcards (FOOD-12)", async () => {
    const owner = await createOwner();
    const token = `t${crypto.randomUUID().slice(0, 8)}`;
    const underscore = await createFood(owner, { name: `${token} a_b` });
    const plain = await createFood(owner, { name: `${token} ab` });
    await createFood(owner, { name: `${token} axb` });
    const percent = await createFood(owner, { name: `${token} 100%ジュース` });
    await createFood(owner, { name: `${token} 10xジュース` });

    const search = async (q: string) => (await list(owner, `?q=${encodeURIComponent(q)}`)).items.map((f) => f.id);
    // "_" is dropped like every symbol: a_b and ab are the same text, and axb is not matched by a wildcard.
    expect(new Set(await search(`${token} a_b`))).toEqual(new Set([underscore.id, plain.id]));
    expect(await search(`${token} 100%`)).toEqual([percent.id]);
    expect(await search(`${token}%`)).toHaveLength(5);
    // A % between letters is no wildcard either: axb stays out.
    expect(new Set(await search(`${token} a%b`))).toEqual(new Set([underscore.id, plain.id]));
  });

  it("leaves archived own foods out unless includeArchived=true", async () => {
    const owner = await createOwner();
    const food = await createFood(owner);
    expect((await patch(owner, food.id, { version: food.version, archived: true })).status).toBe(200);
    expect((await list(owner)).items.map((f) => f.id)).not.toContain(food.id);
    const all = await list(owner, "?includeArchived=true");
    expect(all.items.find((f) => f.id === food.id)).toMatchObject({ archived: true });
  });

  it("puts own foods first, then names starting with q, then by name", async () => {
    const owner = await createOwner();
    // Own food whose name sorts after the common cooked-rice foods… and only contains the word.
    const own = await createFood(owner, { name: "んごはん" });
    const { items } = await list(owner, `?q=${encodeURIComponent("ごはん")}`);
    const ids = items.map((f) => f.id);
    expect(ids[0]).toBe(own.id);
    expect(ids).toContain(RICE);

    const token = `q${crypto.randomUUID().slice(0, 8)}`;
    const contains = await createFood(owner, { name: `a ${token}` });
    const prefix = await createFood(owner, { name: `${token} b` });
    expect((await list(owner, `?q=${token}`)).items.map((f) => f.id)).toEqual([prefix.id, contains.id]);
    // English names count for the prefix too: the common cooked white rice is "Cooked white rice".
    const english = (await list(owner, "?q=cooked%20white")).items.filter((f) => f.common).map((f) => f.nameEn as string);
    expect(english[0]).toBe("Cooked white rice");
    // 「rice」 is an exact English alias of cooked white rice (FOOD-13). The rank of every term (exact, prefix,
    // substring) is pinned in search.test.ts: since FOOD-13 aliases rank a food too, so its English name alone
    // no longer tells its place.
    const contained = (await list(owner, "?q=rice")).items.filter((f) => f.common).map((f) => f.nameEn as string);
    expect(contained[0]).toBe("Cooked white rice");
  });

  it("caps the result at limit and says whether more matched", async () => {
    const owner = await createOwner();
    const capped = await list(owner, "?limit=3");
    expect(capped.items).toHaveLength(3);
    expect(capped.json!.hasMore).toBe(true);
    const token = crypto.randomUUID();
    await createFood(owner, { name: token });
    const exact = await list(owner, `?q=${token}&limit=1`);
    expect(exact.items).toHaveLength(1);
    expect(exact.json!.hasMore).toBe(false);
    for (const bad of ["0", "201", "1.5", "abc"]) {
      expect((await list(owner, `?limit=${bad}`)).status).toBe(422);
    }
    expect((await list(owner, `?q=${"a".repeat(101)}`)).status).toBe(422);
    expect((await list(owner, "?includeArchived=yes")).status).toBe(422);
  });

  it("is 401 without a session", async () => {
    expect((await call(routes.list, PATH)).status).toBe(401);
  });
});

describe("GET /api/v1/foods/[id]", () => {
  it("returns a common food and the caller's own archived food", async () => {
    const owner = await createOwner();
    expect(await get(owner, RICE)).toMatchObject({ status: 200, json: { id: RICE, common: true } });
    const food = await createFood(owner);
    await patch(owner, food.id, { version: food.version, archived: true });
    expect(await get(owner, food.id)).toMatchObject({ status: 200, json: { id: food.id, archived: true } });
  });

  it("answers another owner's, an unknown and a malformed id with the same 404", async () => {
    const owner = await createOwner();
    const theirs = await createFood(await createOwner());
    for (const id of [theirs.id, crypto.randomUUID(), "not-a-uuid"]) {
      const res = await get(owner, id);
      expect(res.status).toBe(404);
      expect(res.json).toEqual(NOT_FOUND);
    }
  });
});

describe("POST /api/v1/foods", () => {
  it("creates an own food; optional nutrients omitted stay null", async () => {
    const owner = await createOwner();
    const res = await create(owner, { name: "  自家製グラノーラ  ", baseUnit: "g", ...CORE, fiberG: 3.125 });
    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({
      name: "自家製グラノーラ",
      nameEn: null,
      kind: null,
      baseUnit: "g",
      ...CORE,
      sugarG: null,
      fiberG: 3.125,
      saltG: null,
      servings: [],
      common: false,
      archived: false,
      version: 1,
    });
    const [row] = await db.select().from(foods).where(eq(foods.id, res.json!.id as string));
    expect(row).toMatchObject({ ownerId: owner, sugarG: null, saltG: null });
  });

  it("requires calories, protein, fat and carbs", async () => {
    const owner = await createOwner();
    const res = await create(owner, { name: "x", baseUnit: "g" });
    expect(res.status).toBe(422);
    expect(Object.keys(res.json!.error.fields).sort()).toEqual(["calories", "carbG", "fatG", "proteinG"]);
    const nulls = await create(owner, { name: "x", baseUnit: "g", ...CORE, calories: null });
    expect(nulls.status).toBe(422);
    expect(nulls.json!.error.fields).toHaveProperty("calories");
  });

  it("bounds nutrients: grams per 100 g ≤ 100, per 100 ml ≤ 200, kcal ≤ 1000, column decimals", async () => {
    const owner = await createOwner();
    const bad: [Record<string, unknown>, string][] = [
      [{ baseUnit: "g", proteinG: 100.001 }, "proteinG"],
      [{ baseUnit: "g", saltG: 150 }, "saltG"],
      [{ baseUnit: "ml", carbG: 200.5 }, "carbG"],
      [{ calories: 1000.01 }, "calories"],
      [{ calories: 12.345 }, "calories"],
      [{ fatG: 1.0005 }, "fatG"],
      [{ fatG: -1 }, "fatG"],
      [{ proteinG: "10" }, "proteinG"],
      [{ sugarG: 1e-7 }, "sugarG"],
    ];
    for (const [values, field] of bad) {
      const res = await create(owner, { name: "x", baseUnit: "g", ...CORE, ...values });
      expect(res.status, JSON.stringify(values)).toBe(422);
      expect(res.json!.error.fields, JSON.stringify(values)).toHaveProperty(field);
    }
    const honey = await create(owner, { name: "はちみつ", baseUnit: "ml", calories: 1000, proteinG: 0.3, fatG: 0, carbG: 200 });
    expect(honey.status).toBe(201);
  });

  it("refuses blank or long names, unknown units, and keys reserved for the common catalog", async () => {
    const owner = await createOwner();
    const cases: [Record<string, unknown>, string][] = [
      [{ name: "   " }, "name"],
      [{ name: "a".repeat(121) }, "name"],
      [{ baseUnit: "oz" }, "baseUnit"],
      [{ nameEn: "x" }, "_root"],
      [{ kind: "product" }, "_root"],
      [{ archived: true }, "_root"],
    ];
    for (const [values, field] of cases) {
      const res = await create(owner, { name: "x", baseUnit: "g", ...CORE, ...values });
      expect(res.status, JSON.stringify(values)).toBe(422);
      if (field !== "_root") expect(res.json!.error.fields, JSON.stringify(values)).toHaveProperty(field);
    }
    expect((await create(owner, { name: "a".repeat(120), baseUnit: "g", ...CORE })).status).toBe(201);
  });

  it("creates the conversion candidates in order, owned by the food's owner", async () => {
    const owner = await createOwner();
    const food = await createFood(owner, {
      servings: [
        { kind: "package", label: "1袋", quantity: 45 },
        { kind: "serving", label: "1食分", quantity: 30.5 },
      ],
    });
    expect(food.servings).toMatchObject([
      { kind: "package", label: "1袋", labelEn: null, quantity: 45 },
      { kind: "serving", label: "1食分", quantity: 30.5 },
    ]);
    expect((await storedServings(food.id)).map((s) => [s.ownerId, s.position])).toEqual([
      [owner, 0],
      [owner, 1],
    ]);
    const tooMany = await create(owner, {
      name: "x",
      baseUnit: "g",
      ...CORE,
      servings: Array.from({ length: 13 }, () => ({ kind: "serving", label: "s", quantity: 1 })),
    });
    expect(tooMany.status).toBe(422);
    for (const serving of [
      { kind: "cup", label: "a", quantity: 1 },
      { kind: "serving", label: " ", quantity: 1 },
      { kind: "serving", label: "a", quantity: 0 },
      { kind: "serving", label: "a", quantity: 100_000.5 },
      { kind: "serving", label: "a", quantity: 1.0001 },
    ]) {
      const res = await create(owner, { name: "x", baseUnit: "g", ...CORE, servings: [serving] });
      expect(res.status, JSON.stringify(serving)).toBe(422);
    }
  });

  it("replays a resent create instead of creating a second food", async () => {
    const owner = await createOwner();
    const idempotencyKey = key();
    const body = { name: "再送テスト", baseUnit: "g", ...CORE };
    const first = await create(owner, body, idempotencyKey);
    const second = await create(owner, body, idempotencyKey);
    expect(second.status).toBe(201);
    expect(second.headers.get("idempotent-replayed")).toBe("true");
    expect(second.json!.id).toBe(first.json!.id);
    const rows = await db.select().from(foods).where(eq(foods.ownerId, owner));
    expect(rows).toHaveLength(1);
  });
});

describe("PATCH /api/v1/foods/[id]", () => {
  it("keeps omitted keys and clears an optional nutrient sent as null", async () => {
    const owner = await createOwner();
    const food = await createFood(owner, { name: "元の名前", sugarG: 2, fiberG: 1, saltG: 0.5 });
    const res = await patch(owner, food.id, { version: food.version, sugarG: null, calories: 130 });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      name: "元の名前",
      calories: 130,
      proteinG: 10,
      sugarG: null,
      fiberG: 1,
      saltG: 0.5,
      version: food.version + 1,
    });
  });

  it("does not bump the version when nothing changes, but still checks it", async () => {
    const owner = await createOwner();
    const food = await createFood(owner);
    const same = await patch(owner, food.id, { version: food.version });
    expect(same).toMatchObject({ status: 200, json: { id: food.id, version: food.version } });
    const [row] = await db.select().from(foods).where(eq(foods.id, food.id));
    expect(row!.version).toBe(food.version);
    const stale = await patch(owner, food.id, { version: food.version + 1 });
    expect(stale.status).toBe(409);
    expect(stale.json!.error).toMatchObject({ code: "version_conflict", current: { version: food.version } });
    expect((await patch(owner, crypto.randomUUID(), { version: 1 })).status).toBe(404);
  });

  it("refuses null for a required nutrient", async () => {
    const owner = await createOwner();
    const food = await createFood(owner);
    const res = await patch(owner, food.id, { version: food.version, proteinG: null });
    expect(res.status).toBe(422);
    expect(res.json!.error.fields).toHaveProperty("proteinG");
  });

  it("never changes baseUnit (resending the same unit is fine)", async () => {
    const owner = await createOwner();
    const food = await createFood(owner, { baseUnit: "g" });
    const changed = await patch(owner, food.id, { version: food.version, baseUnit: "ml" });
    expect(changed.status).toBe(422);
    expect(changed.json!.error).toMatchObject({ code: "base_unit_immutable", fields: { baseUnit: expect.any(String) } });
    const same = await patch(owner, food.id, { version: food.version, baseUnit: "g", name: "同じ単位" });
    expect(same).toMatchObject({ status: 200, json: { baseUnit: "g", name: "同じ単位" } });
  });

  it("checks the gram bound against the stored base unit", async () => {
    const owner = await createOwner();
    const solid = await createFood(owner, { baseUnit: "g" });
    const liquid = await createFood(owner, { baseUnit: "ml" });
    const tooMuch = await patch(owner, solid.id, { version: solid.version, carbG: 150 });
    expect(tooMuch.status).toBe(422);
    expect(tooMuch.json!.error.fields).toHaveProperty("carbG");
    expect((await patch(owner, liquid.id, { version: liquid.version, carbG: 150 })).status).toBe(200);
  });

  it("is 409 version_conflict with the latest food on a stale version", async () => {
    const owner = await createOwner();
    const food = await createFood(owner);
    await patch(owner, food.id, { version: food.version, name: "新しい" });
    const stale = await patch(owner, food.id, { version: food.version, name: "古い" });
    expect(stale.status).toBe(409);
    expect(stale.json!.error).toMatchObject({ code: "version_conflict", current: { name: "新しい", version: 2 } });
  });

  it("answers a common food, another owner's food and an unknown id with the same 404, changing nothing", async () => {
    const owner = await createOwner();
    const other = await createOwner();
    const theirs = await createFood(other, { name: "他人の食品" });
    for (const id of [RICE, theirs.id, crypto.randomUUID()]) {
      // The version matches the other row, so only the owner condition keeps it untouched.
      const res = await patch(owner, id, { version: 1, name: "書き換え" });
      expect(res.status).toBe(404);
      expect(res.json).toEqual(NOT_FOUND);
    }
    const [rice] = await db.select().from(foods).where(eq(foods.id, RICE));
    expect(rice!.name).toBe("ごはん(精白米)");
    expect(await get(other, theirs.id)).toMatchObject({ json: { name: "他人の食品", version: 1 } });
  });

  it("archives and restores; archiving again keeps the first archived_at", async () => {
    const owner = await createOwner();
    const food = await createFood(owner);
    const archived = await patch(owner, food.id, { version: 1, archived: true });
    expect(archived.json).toMatchObject({ archived: true, version: 2 });
    const [first] = await db.select().from(foods).where(eq(foods.id, food.id));
    await patch(owner, food.id, { version: 2, archived: true });
    const [second] = await db.select().from(foods).where(eq(foods.id, food.id));
    expect(second!.archivedAt).toEqual(first!.archivedAt);
    const restored = await patch(owner, food.id, { version: 3, archived: false });
    expect(restored.json).toMatchObject({ archived: false, version: 4 });
    expect((await list(owner)).items.map((f) => f.id)).toContain(food.id);
  });
});

describe("conversion candidates", () => {
  it("appends a candidate, copying the owner from the food", async () => {
    const owner = await createOwner();
    const food = await createFood(owner, { servings: [{ kind: "package", label: "1箱", quantity: 200 }] });
    const res = await postServing(owner, food.id, { kind: "serving", label: "  1杯  ", quantity: 40 });
    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({
      id: food.id,
      version: food.version,
      servings: [{ label: "1箱" }, { kind: "serving", label: "1杯", quantity: 40 }],
    });
    expect((await storedServings(food.id)).map((s) => [s.label, s.ownerId, s.position])).toEqual([
      ["1箱", owner, 0],
      ["1杯", owner, 1],
    ]);
  });

  it("is 404 for a common food, another owner's food and an unknown food, adding nothing", async () => {
    const owner = await createOwner();
    const theirs = await createFood(await createOwner());
    const commonBefore = await storedServings(RICE);
    for (const id of [RICE, theirs.id, crypto.randomUUID()]) {
      const res = await postServing(owner, id, { kind: "serving", label: "x", quantity: 1 });
      expect(res.status).toBe(404);
      expect(res.json).toEqual(NOT_FOUND);
    }
    expect(await storedServings(RICE)).toEqual(commonBefore);
    expect(await storedServings(theirs.id)).toEqual([]);
  });

  it("touches updated_at but not the version on every candidate change", async () => {
    const owner = await createOwner();
    const food = await createFood(owner);
    const updatedAt = async () => (await db.select().from(foods).where(eq(foods.id, food.id)))[0]!;
    await db.update(foods).set({ updatedAt: new Date("2020-01-01T00:00:00Z") }).where(eq(foods.id, food.id));
    const added = await postServing(owner, food.id, { kind: "serving", label: "a", quantity: 1 });
    let row = await updatedAt();
    expect(row.updatedAt.getTime()).toBeGreaterThan(new Date("2020-01-02").getTime());
    expect(row.version).toBe(food.version);
    for (const step of [
      () => reorder(owner, food.id, [(added.json!.servings as Json[])[0]!.id as string]),
      () => removeServing(owner, food.id, (added.json!.servings as Json[])[0]!.id as string),
    ]) {
      await db.update(foods).set({ updatedAt: new Date("2020-01-01T00:00:00Z") }).where(eq(foods.id, food.id));
      expect((await step()).status).toBe(200);
      row = await updatedAt();
      expect(row.updatedAt.getTime()).toBeGreaterThan(new Date("2020-01-02").getTime());
      expect(row.version).toBe(food.version);
    }
  });

  it("refuses a 13th candidate", async () => {
    const owner = await createOwner();
    const food = await createFood(owner, {
      servings: Array.from({ length: 12 }, (_, i) => ({ kind: "serving", label: `s${i}`, quantity: i + 1 })),
    });
    const res = await postServing(owner, food.id, { kind: "serving", label: "13", quantity: 1 });
    expect(res.status).toBe(422);
    expect(res.json!.error.code).toBe("servings_limit");
    expect(await storedServings(food.id)).toHaveLength(12);
  });

  it("reorders to the given permutation", async () => {
    const owner = await createOwner();
    const food = await createFood(owner, {
      servings: ["a", "b", "c"].map((label) => ({ kind: "serving", label, quantity: 1 })),
    });
    const [a, b, c] = food.servings.map((s) => s.id as string);
    const res = await reorder(owner, food.id, [c!, a!, b!]);
    expect(res.status).toBe(200);
    expect((res.json!.servings as Json[]).map((s) => s.label)).toEqual(["c", "a", "b"]);
    expect((await storedServings(food.id)).map((s) => [s.label, s.position])).toEqual([
      ["c", 0],
      ["a", 1],
      ["b", 2],
    ]);
  });

  it("is 409 servings_changed when the ids are not exactly the current candidates", async () => {
    const owner = await createOwner();
    const food = await createFood(owner, {
      servings: ["a", "b"].map((label) => ({ kind: "serving", label, quantity: 1 })),
    });
    const [a, b] = food.servings.map((s) => s.id as string);
    const theirs = await createFood(await createOwner(), { servings: [{ kind: "serving", label: "t", quantity: 1 }] });
    for (const ids of [[a!], [a!, b!, crypto.randomUUID()], [a!, theirs.servings[0]!.id as string]]) {
      const res = await reorder(owner, food.id, ids);
      expect(res.status, JSON.stringify(ids)).toBe(409);
      expect(res.json!.error).toMatchObject({ code: "servings_changed", current: { id: food.id } });
    }
    expect((await reorder(owner, food.id, [a!, a!])).status).toBe(422);
    expect((await storedServings(food.id)).map((s) => s.label)).toEqual(["a", "b"]);
    expect((await reorder(owner, RICE, [])).status).toBe(404);
  });

  it("deletes a candidate and closes the gap", async () => {
    const owner = await createOwner();
    const food = await createFood(owner, {
      servings: ["a", "b", "c"].map((label) => ({ kind: "serving", label, quantity: 1 })),
    });
    const res = await removeServing(owner, food.id, food.servings[0]!.id as string);
    expect(res.status).toBe(200);
    expect((res.json!.servings as Json[]).map((s) => s.label)).toEqual(["b", "c"]);
    expect((await storedServings(food.id)).map((s) => [s.label, s.position])).toEqual([
      ["b", 0],
      ["c", 1],
    ]);
  });

  it("is 404 for a candidate of another food, another owner's or a common one", async () => {
    const owner = await createOwner();
    const food = await createFood(owner, { servings: [{ kind: "serving", label: "mine", quantity: 1 }] });
    const sibling = await createFood(owner, { servings: [{ kind: "serving", label: "sibling", quantity: 1 }] });
    const theirs = await createFood(await createOwner(), { servings: [{ kind: "serving", label: "t", quantity: 1 }] });
    const [riceServing] = await storedServings(RICE);
    const cases: [string, string][] = [
      [food.id, sibling.servings[0]!.id as string],
      [food.id, theirs.servings[0]!.id as string],
      [theirs.id, theirs.servings[0]!.id as string],
      [RICE, riceServing!.id],
      [food.id, "not-a-uuid"],
    ];
    for (const [foodId, servingId] of cases) {
      const res = await removeServing(owner, foodId, servingId);
      expect(res.status).toBe(404);
      expect(res.json).toEqual(NOT_FOUND);
    }
    expect(await storedServings(sibling.id)).toHaveLength(1);
    expect(await storedServings(theirs.id)).toHaveLength(1);
    expect(await storedServings(RICE)).toHaveLength(1);
  });

  it("serializes concurrent additions on the food row (no position collision)", async () => {
    const owner = await createOwner();
    const food = await createFood(owner);

    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let added!: () => void;
    const firstAdded = new Promise<void>((resolve) => (added = resolve));
    const tx1 = db.transaction(async (tx) => {
      await addServing(tx, owner, food.id, { kind: "serving", label: "first", quantity: 1 });
      added();
      await held;
    });
    await firstAdded;

    let pid!: (n: number) => void;
    const pidKnown = new Promise<number>((resolve) => (pid = resolve));
    const tx2 = db.transaction(async (tx) => {
      const [row] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
      pid(row!.pid);
      return addServing(tx, owner, food.id, { kind: "serving", label: "second", quantity: 1 });
    });
    const backend = await pidKnown;
    let blocked = false;
    for (let i = 0; i < 200 && !blocked; i++) {
      const rows = await db.execute<{ wait_event_type: string | null }>(
        sql`SELECT wait_event_type FROM pg_stat_activity WHERE pid = ${backend}`,
      );
      blocked = rows[0]?.wait_event_type === "Lock";
      if (!blocked) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(blocked).toBe(true);
    release();
    await tx1;
    await tx2;
    expect((await storedServings(food.id)).map((s) => [s.label, s.position])).toEqual([
      ["first", 0],
      ["second", 1],
    ]);
  });
});

describe("withdrawal", () => {
  it("deleting the user removes their foods and candidates", async () => {
    const owner = await createOwner();
    const food = await createFood(owner, { servings: [{ kind: "serving", label: "s", quantity: 1 }] });
    await db.delete(users).where(eq(users.id, owner));
    expect(await db.select().from(foods).where(eq(foods.id, food.id))).toEqual([]);
    expect(await storedServings(food.id)).toEqual([]);
  });
});
