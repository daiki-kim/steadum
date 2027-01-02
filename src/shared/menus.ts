/**
 * Custom menu vocabulary shared by the API (`src/server/menus`) and the
 * screens (`src/features/menus`) (spec 7.5). Nothing here imports server code,
 * so client components can use it; the totals a screen shows for adjusted
 * amounts and the ones the API returns come from the same functions.
 *
 * Bounds: see B-023.
 */

import type { FoodBaseUnit, Nutrients, NutrientSources } from "./foods";
import { scaleNutrients, sumNutrients, type FoodEntry, type Meal, type NutrientTotals } from "./nutrition";

export const MENU_NAME_MAX = 100;
export const MENU_NOTE_MAX = 1000;
/** Foods per menu. Each food appears once (its amount says how much). */
export const MENU_ITEMS_MAX = 30;

/**
 * One food of a menu with its default amount, as the catalog currently
 * describes the food (a menu is a definition, not a record: later food edits
 * show here, but never in entries already logged).
 */
export type MenuItem = {
  /** Identifies the item for an amount override when expanding; replaced whenever the item list is edited. */
  id: string;
  foodId: string;
  name: string;
  /** English name of a common food; `null` for the user's own. */
  nameEn: string | null;
  /** The food's base unit (the menu stores no unit of its own, B-002). */
  unit: FoodBaseUnit;
  /** The default amount in `unit`. */
  quantity: number;
  /** The food's current per-100 values; missing ones are `null`. */
  basis: Nutrients;
  /** Where each of the food's values comes from (FOOD-15): the menu cites the tables when one of its foods' values rests on them. */
  sources: NutrientSources;
  common: boolean;
  archived: boolean;
};

export type Menu = {
  id: string;
  name: string;
  note: string;
  /** In display (and expansion) order. */
  items: MenuItem[];
  /** The seven totals for the default amounts; `complete: false` when a food lacks the value ("Known values only"). */
  totals: NutrientTotals;
  archived: boolean;
  version: number;
};

export type MenuList = { items: Menu[] };

/**
 * `POST /api/v1/custom-menus/[id]/food-entries` → 201: the entries created, one per food, in menu order, and whether
 * they are the owner's first food record (MOTION-3).
 */
export type MenuExpansion = { localDate: string; meal: Meal; entries: FoodEntry[]; firstOfKind: boolean };

/**
 * Totals of a menu's foods at the given amounts (spec 7.5): each food's
 * per-100 values scaled to its amount, then added. Missing values are not
 * added and make that total incomplete; they are never taken as 0.
 */
export function menuTotals(items: readonly { basis: Nutrients; quantity: number }[]): NutrientTotals {
  return sumNutrients(items.map((item) => scaleNutrients(item.basis, item.quantity)));
}
