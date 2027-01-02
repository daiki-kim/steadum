import { count, eq, getTableName, isNull } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { exercises, foods, newsReadStates, ownedTables, users } from "@/server/db/schema";
import { closeTestDb, getTestDb } from "../../support/db";
import { createUserWithEverything } from "./fixtures";

const db = getTestDb();

afterAll(async () => {
  await closeTestDb();
});

async function ownedRowCounts(ownerId: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of ownedTables) {
    const [row] = await db.select({ n: count() }).from(table).where(eq(table.ownerId, ownerId));
    counts[getTableName(table)] = row?.n ?? 0;
  }
  return counts;
}

describe("deleting a user (withdrawal)", () => {
  it("removes every owned row and leaves other users and the common catalog alone", async () => {
    const leaving = await createUserWithEverything(db);
    const staying = await createUserWithEverything(db);
    const [commonBefore] = await db.select({ n: count() }).from(exercises).where(isNull(exercises.ownerId));
    const [commonFoodsBefore] = await db.select({ n: count() }).from(foods).where(isNull(foods.ownerId));

    // The fixture must touch every owned table, or this test proves nothing for the ones it skips.
    const before = await ownedRowCounts(leaving.id);
    expect(Object.entries(before).filter(([, n]) => n === 0)).toEqual([]);

    await db.delete(users).where(eq(users.id, leaving.id));

    const after = await ownedRowCounts(leaving.id);
    expect(Object.values(after).every((n) => n === 0), JSON.stringify(after)).toBe(true);
    // The news read state (NEWS-1) goes with the user; the news items themselves have no owner.
    expect(before[getTableName(newsReadStates)]).toBe(1);
    expect(after[getTableName(newsReadStates)]).toBe(0);
    expect(await ownedRowCounts(staying.id)).toEqual(before);

    const [commonAfter] = await db.select({ n: count() }).from(exercises).where(isNull(exercises.ownerId));
    const [commonFoodsAfter] = await db.select({ n: count() }).from(foods).where(isNull(foods.ownerId));
    expect(commonAfter?.n).toBe(commonBefore?.n);
    expect(commonFoodsAfter?.n).toBe(commonFoodsBefore?.n);
  });
});
