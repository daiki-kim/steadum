import { and, asc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import { customMenuItems, customMenus, foods } from "@/server/db/schema";
import { sourcesOf } from "@/server/db/tables/meals";
import { createFoodEntry, hasFoodEntries } from "@/server/meals";
import { HttpError, notFound, updateVersioned, type Transaction } from "@/server/http";
import { menuTotals, type Menu, type MenuExpansion, type MenuItem } from "@/shared/menus";

import type { CreateMenu, ExpandMenu, ListMenusQuery, UpdateMenu } from "./schema";

/** A handler's `tx`, or the database itself (scripts, tests). */
export type Executor = Database | Transaction;

type MenuRow = typeof customMenus.$inferSelect;

/** Only `ownerId`'s own menu `id`. Menus have no common catalog. */
function ownedBy(ownerId: string, id: string): SQL {
  return and(eq(customMenus.id, id), eq(customMenus.ownerId, ownerId))!;
}

/** Item rows of menu `menuId` that belong to `ownerId` (both conditions, never the menu id alone). */
function itemsOf(ownerId: string, menuId: string): SQL {
  return and(eq(customMenuItems.menuId, menuId), eq(customMenuItems.ownerId, ownerId))!;
}

/** The items of the given menus with their foods as the catalog describes them now, each list in order. */
async function itemsByMenu(db: Executor, ownerId: string, menuIds: string[]): Promise<Map<string, MenuItem[]>> {
  const byMenu = new Map<string, MenuItem[]>(menuIds.map((id) => [id, []]));
  if (menuIds.length === 0) return byMenu;
  const rows = await db
    .select({ item: customMenuItems, food: foods })
    .from(customMenuItems)
    .innerJoin(foods, eq(foods.id, customMenuItems.foodId))
    .where(and(inArray(customMenuItems.menuId, menuIds), eq(customMenuItems.ownerId, ownerId)))
    .orderBy(asc(customMenuItems.menuId), asc(customMenuItems.position));
  for (const { item, food } of rows) {
    byMenu.get(item.menuId)?.push({
      id: item.id,
      foodId: food.id,
      name: food.name,
      nameEn: food.nameEn,
      unit: food.baseUnit,
      quantity: item.quantity,
      basis: {
        calories: food.calories,
        proteinG: food.proteinG,
        fatG: food.fatG,
        carbG: food.carbG,
        sugarG: food.sugarG,
        fiberG: food.fiberG,
        saltG: food.saltG,
      },
      sources: sourcesOf(food),
      common: food.ownerId === null,
      archived: food.archivedAt !== null,
    });
  }
  return byMenu;
}

function present(row: MenuRow, items: MenuItem[]): Menu {
  return {
    id: row.id,
    name: row.name,
    note: row.note,
    items,
    totals: menuTotals(items),
    archived: row.archivedAt !== null,
    version: row.version,
  };
}

async function presentOne(db: Executor, ownerId: string, row: MenuRow): Promise<Menu> {
  return present(row, (await itemsByMenu(db, ownerId, [row.id])).get(row.id) ?? []);
}

async function readOne(db: Executor, ownerId: string, id: string): Promise<Menu | undefined> {
  const [row] = await db.select().from(customMenus).where(ownedBy(ownerId, id));
  return row && presentOne(db, ownerId, row);
}

/**
 * `ownerId`'s menus ordered by name, then creation. Archived menus are left
 * out unless `includeArchived` (they stay readable by id).
 */
export async function listMenus(db: Executor, ownerId: string, query: ListMenusQuery = {}): Promise<Menu[]> {
  const conditions: SQL[] = [eq(customMenus.ownerId, ownerId)];
  if (query.includeArchived !== "true") conditions.push(isNull(customMenus.archivedAt));
  const rows = await db
    .select()
    .from(customMenus)
    .where(and(...conditions))
    .orderBy(asc(customMenus.name), asc(customMenus.createdAt), asc(customMenus.id));
  const byMenu = await itemsByMenu(
    db,
    ownerId,
    rows.map((row) => row.id),
  );
  return rows.map((row) => present(row, byMenu.get(row.id) ?? []));
}

/** One of `ownerId`'s menus (archived included), or `null`. */
export async function getMenu(db: Executor, ownerId: string, id: string): Promise<Menu | null> {
  return (await readOne(db, ownerId, id)) ?? null;
}

/**
 * Checks that every food is a common one or `ownerId`'s own (archived own
 * foods included, like logging: B-021). Anything else
 * is the same 404 as an unknown id, so another owner's food is not revealed
 * (spec 4.2). The custom_menu_items FK cannot check the owner (common foods
 * have none), so this is the only guard (B-002).
 */
async function assertUsableFoods(db: Executor, ownerId: string, foodIds: string[]): Promise<void> {
  const found = await db
    .select({ id: foods.id })
    .from(foods)
    .where(and(inArray(foods.id, foodIds), or(isNull(foods.ownerId), eq(foods.ownerId, ownerId))));
  if (found.length !== foodIds.length) throw notFound();
}

/**
 * Makes `items` the ordered item list of menu `menuId`: the old rows are
 * deleted and new ones inserted, so every edit of the list gives new item ids
 * (an expansion built on the old list is then refused as `menu_changed`).
 * Callers hold the menu row lock.
 */
async function replaceItems(db: Executor, ownerId: string, menuId: string, items: CreateMenu["items"]): Promise<void> {
  await assertUsableFoods(
    db,
    ownerId,
    items.map((item) => item.foodId),
  );
  await db.delete(customMenuItems).where(itemsOf(ownerId, menuId));
  await db.insert(customMenuItems).values(items.map((item, position) => ({ ownerId, menuId, foodId: item.foodId, quantity: item.quantity, position })));
}

/** Creates a menu of `ownerId`'s own with its foods in the given order. */
export async function createMenu(db: Executor, ownerId: string, values: CreateMenu): Promise<Menu> {
  const { items, ...fields } = values;
  const [row] = await db
    .insert(customMenus)
    .values({ ownerId, ...fields })
    .returning();
  if (!row) throw new Error("custom menu insert returned nothing");
  await replaceItems(db, ownerId, row.id, items);
  return presentOne(db, ownerId, row);
}

/**
 * Edits / archives / restores `ownerId`'s menu `id` (spec 7.5).
 *
 * - Another owner's or an unknown id is a 404.
 * - `version` is in the WHERE of the menu's UPDATE, which runs first and
 *   holds the row lock; a stale one is 409 `version_conflict` with the latest
 *   menu. Every edit bumps the version.
 * - `items`, when sent, replaces the list; omitted keeps it.
 * - Only the menu's own rows change: entries expanded from it are snapshots
 *   (spec 7.5: changing a menu later does not affect past meal records).
 */
export async function updateMenu(db: Executor, ownerId: string, id: string, changes: UpdateMenu): Promise<Menu> {
  const { version, archived, items, ...values } = changes;
  const archivedAt = archived === undefined ? undefined : archived ? sql`COALESCE(${customMenus.archivedAt}, now())` : null;
  return updateVersioned({
    update: async () => {
      const [updated] = await db
        .update(customMenus)
        .set({ ...values, archivedAt, version: sql`${customMenus.version} + 1`, updatedAt: sql`now()` })
        .where(and(ownedBy(ownerId, id), eq(customMenus.version, version)))
        .returning();
      if (!updated) return undefined;
      if (items !== undefined) await replaceItems(db, ownerId, id, items);
      return presentOne(db, ownerId, updated);
    },
    load: () => readOne(db, ownerId, id),
    represent: (latest) => latest,
  });
}

/**
 * Expands `ownerId`'s menu `id` into `meal` of `localDate` (spec 7.5): one
 * food entry per item, in menu order, each through `createFoodEntry` (the
 * food row is read FOR SHARE and snapshotted, a future day is 422
 * `future_date`). The handler's transaction makes it all or nothing; the
 * totals are never stored as an entry of their own.
 *
 * The menu row is read FOR SHARE, so an edit of its items cannot slip in
 * between reading them and logging. When `items` is sent it must name
 * exactly the menu's current items; otherwise the menu changed since the
 * screen showed it, and the expansion is refused as 409 `menu_changed`
 * rather than logging foods or amounts the user did not see. Archived menus
 * can still be expanded (a queued expansion is not lost to an archive in
 * another tab); the screens only offer live ones.
 */
export async function expandMenu(db: Executor, ownerId: string, id: string, body: ExpandMenu): Promise<MenuExpansion> {
  const [row] = await db.select().from(customMenus).where(ownedBy(ownerId, id)).for("share");
  if (!row) throw notFound();
  const items = (await itemsByMenu(db, ownerId, [row.id])).get(row.id) ?? [];

  let quantities = new Map(items.map((item) => [item.id, item.quantity]));
  if (body.items !== undefined) {
    const sent = new Map(body.items.map((item) => [item.itemId, item.quantity]));
    const same = sent.size === items.length && items.every((item) => sent.has(item.id));
    if (!same) throw new HttpError(409, "menu_changed", "The menu's foods were changed by another request.");
    quantities = sent;
  }

  // The expansion is one add: the first record of its kind when the owner had no food entry before it (MOTION-3).
  const firstOfKind = !(await hasFoodEntries(db, ownerId));
  const entries = [];
  for (const item of items) {
    entries.push(await createFoodEntry(db, ownerId, { foodId: item.foodId, localDate: body.localDate, meal: body.meal, quantity: quantities.get(item.id)! }));
  }
  return { localDate: body.localDate, meal: body.meal, entries, firstOfKind };
}
