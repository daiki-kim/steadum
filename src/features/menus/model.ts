/**
 * Pure logic of the custom menu screens (spec 7.5): the create/edit draft,
 * its validation and request bodies, the amounts adjusted before expanding
 * and their totals, and the default meal slot. No React here, so it is
 * unit-tested directly (model.test.ts).
 */
import { parseAmount, quantityError, type AmountError } from "@/features/foods/model";
import type { Food, FoodBaseUnit, Nutrients, NutrientSources } from "@/shared/foods";
import { MENU_ITEMS_MAX, MENU_NAME_MAX, MENU_NOTE_MAX, menuTotals, type Menu, type MenuItem } from "@/shared/menus";
import type { NutrientTotals } from "@/shared/nutrition";

export type { Menu, MenuItem };

export const MENUS_API = "/api/v1/custom-menus";
export const menuPath = (id: string) => `${MENUS_API}/${encodeURIComponent(id)}`;
export const expandPath = (id: string) => `${menuPath(id)}/food-entries`;

/**
 * The save-queue slot of a menu's expansions (no date: an unsent one keeps
 * its day, B-023). Screens that list or wait on unsent expansions (the meals
 * day screen, B-025) match the prefix.
 */
export const MENU_EXPAND_SLOT_PREFIX = "menu-expand:";
export const menuExpandSlot = (menuId: string) => `${MENU_EXPAND_SLOT_PREFIX}${menuId}`;

/** A food of the draft: what the form shows of it, and the amount as typed. */
export type DraftItem = {
  /** Tells rows apart while unsaved (the food id: a food appears once). */
  foodId: string;
  name: string;
  nameEn: string | null;
  unit: FoodBaseUnit;
  basis: Nutrients;
  /** The food's value sources (FOOD-15), for the tables' citation under the totals. */
  sources: NutrientSources;
  archived: boolean;
  quantity: string;
};

export type MenuDraft = { name: string; note: string; items: DraftItem[] };

export const EMPTY_DRAFT: MenuDraft = { name: "", note: "", items: [] };

export function draftFromMenu(menu: Menu): MenuDraft {
  return {
    name: menu.name,
    note: menu.note,
    items: menu.items.map((item) => ({
      foodId: item.foodId,
      name: item.name,
      nameEn: item.nameEn,
      unit: item.unit,
      basis: item.basis,
      sources: item.sources,
      archived: item.archived,
      quantity: String(item.quantity),
    })),
  };
}

/** A food picked in the form, with the amount chosen there. */
export function draftItemFromFood(food: Food, quantity: number): DraftItem {
  const { calories, proteinG, fatG, carbG, sugarG, fiberG, saltG } = food;
  return {
    foodId: food.id,
    name: food.name,
    nameEn: food.nameEn,
    unit: food.baseUnit,
    basis: { calories, proteinG, fatG, carbG, sugarG, fiberG, saltG },
    sources: food.sources,
    archived: food.archived,
    quantity: String(quantity),
  };
}

/** Adds `item` at the end, or replaces the amount when the food is already in the menu (each food appears once). */
export function addItem(items: DraftItem[], item: DraftItem): DraftItem[] {
  return items.some((other) => other.foodId === item.foodId) ? items.map((other) => (other.foodId === item.foodId ? { ...other, quantity: item.quantity } : other)) : [...items, item];
}

/** `items` with the one at `index` moved by `delta`, or `null` when it cannot move. */
export function moveItem<T>(items: readonly T[], index: number, delta: -1 | 1): T[] | null {
  const target = index + delta;
  if (index < 0 || index >= items.length || target < 0 || target >= items.length) return null;
  const next = [...items];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

export type NameError = "required" | "tooLong";
export type ItemsError = "required" | "tooMany";
export type DraftErrors = {
  name?: NameError;
  note?: "tooLong";
  items?: ItemsError;
  /** By food id. */
  quantities?: Record<string, AmountError>;
};

export function validateDraft(draft: MenuDraft): DraftErrors {
  const errors: DraftErrors = {};
  const name = draft.name.trim();
  if (name === "") errors.name = "required";
  else if (name.length > MENU_NAME_MAX) errors.name = "tooLong";
  if (draft.note.length > MENU_NOTE_MAX) errors.note = "tooLong";
  if (draft.items.length === 0) errors.items = "required";
  else if (draft.items.length > MENU_ITEMS_MAX) errors.items = "tooMany";
  const quantities: Record<string, AmountError> = {};
  for (const item of draft.items) {
    const error = quantityError(item.quantity);
    if (error) quantities[item.foodId] = error;
  }
  if (Object.keys(quantities).length > 0) errors.quantities = quantities;
  return errors;
}

const itemsBody = (draft: MenuDraft) => draft.items.map((item) => ({ foodId: item.foodId, quantity: parseAmount(item.quantity) }));

export function toCreateBody(draft: MenuDraft) {
  return { name: draft.name.trim(), note: draft.note, items: itemsBody(draft) };
}

/** Whether the draft's foods, their order or amounts differ from the saved menu's. */
export function itemsChanged(draft: MenuDraft, menu: Pick<Menu, "items">): boolean {
  const sent = itemsBody(draft);
  return sent.length !== menu.items.length || sent.some((item, index) => item.foodId !== menu.items[index]!.foodId || item.quantity !== menu.items[index]!.quantity);
}

/**
 * Name and note on top of the version on screen, plus the whole item list
 * only when it changed: sending it replaces the items (new item ids, B-023),
 * which would refuse an expansion prepared from the old ones as
 * `menu_changed` although nothing about the foods changed.
 */
export function toUpdateBody(draft: MenuDraft, menu: Pick<Menu, "version" | "items">) {
  const { items, ...rest } = toCreateBody(draft);
  return itemsChanged(draft, menu) ? { version: menu.version, ...rest, items } : { version: menu.version, ...rest };
}

/** Totals of the draft's foods at the amounts typed; an amount that is not valid yet counts as nothing. */
export function draftTotals(items: readonly { basis: Nutrients; quantity: string }[]): NutrientTotals {
  return menuTotals(
    items.flatMap((item) => {
      const quantity = parseAmount(item.quantity);
      return quantity !== null && quantityError(item.quantity) === null ? [{ basis: item.basis, quantity }] : [];
    }),
  );
}

/**
 * Amounts the user typed before expanding, by food id (a food appears once
 * per menu). Keyed by food rather than item id so the amounts survive a
 * re-read of the menu after an edit elsewhere (its item ids change); a food
 * not typed shows and sends the menu's current default amount.
 */
export type Adjustments = Record<string, string>;

/** The adjusted amounts with their errors; `body` is set only when every amount is valid. */
export function adjustedItems(menu: Menu, adjustments: Adjustments) {
  const errors: Record<string, AmountError> = {};
  const items = menu.items.map((item) => {
    const text = adjustments[item.foodId] ?? String(item.quantity);
    const error = quantityError(text);
    if (error) errors[item.id] = error;
    return { itemId: item.id, basis: item.basis, quantity: text };
  });
  const valid = Object.keys(errors).length === 0;
  return {
    errors,
    totals: draftTotals(items),
    body: valid ? items.map((item) => ({ itemId: item.itemId, quantity: parseAmount(item.quantity)! })) : null,
  };
}

/** Whether any typed amount differs from the menu's default (the totals are then "adjusted"). */
export function isAdjusted(menu: Menu, adjustments: Adjustments): boolean {
  return menu.items.some((item) => adjustments[item.foodId] !== undefined && adjustments[item.foodId] !== String(item.quantity));
}

