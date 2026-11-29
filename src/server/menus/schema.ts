import { z } from "zod";

import { idParam, versionField } from "@/server/http";
import { hasAtMostDecimals } from "@/shared/foods";
import { MENU_ITEMS_MAX, MENU_NAME_MAX, MENU_NOTE_MAX } from "@/shared/menus";
import { ENTRY_QUANTITY_DECIMALS, ENTRY_QUANTITY_MAX, MEALS } from "@/shared/nutrition";
import { isValidLocalDate } from "@/shared/time";

const name = z
  .string()
  .trim()
  .min(1, { error: "Must not be blank." })
  .max(MENU_NAME_MAX, { error: `Must be at most ${MENU_NAME_MAX} characters.` });

/** Free text; `""` is "no note" (the column is NOT NULL, so `null` is refused rather than guessed). */
const note = z.string().max(MENU_NOTE_MAX, { error: `Must be at most ${MENU_NOTE_MAX} characters.` });

/** g or ml of the food's base unit, with the bounds of a food entry (an expansion copies it onto one). Never rounded. */
const quantity = z
  .number()
  .positive()
  .max(ENTRY_QUANTITY_MAX)
  .refine((value) => hasAtMostDecimals(value, ENTRY_QUANTITY_DECIMALS), {
    error: `Must have at most ${ENTRY_QUANTITY_DECIMALS} decimal places.`,
  });

/**
 * The menu's foods in display order with their default amounts. At least one
 * (a menu of nothing expands to nothing), each food once.
 */
const items = z
  .array(z.strictObject({ foodId: idParam, quantity }))
  .min(1, { error: "Must have at least one food." })
  .max(MENU_ITEMS_MAX, { error: `Must have at most ${MENU_ITEMS_MAX} foods.` })
  .refine((list) => new Set(list.map((item) => item.foodId)).size === list.length, { error: "Must not repeat a food." });

/** `POST /api/v1/custom-menus`. Strict: unknown keys (units, nutrients, owner…) are 422, not dropped. */
export const createMenuSchema = z.strictObject({
  name,
  note: note.default(""),
  items,
});
export type CreateMenu = z.output<typeof createMenuSchema>;

/**
 * `PATCH /api/v1/custom-menus/[id]`. Omitted keys keep their value; `items`
 * replaces the whole ordered list; `note: ""` clears the note; `archived`
 * archives (`true`) or restores (`false`).
 */
export const updateMenuSchema = z.strictObject({
  version: versionField,
  name: name.optional(),
  note: note.optional(),
  items: items.optional(),
  archived: z.boolean().optional(),
});
export type UpdateMenu = z.output<typeof updateMenuSchema>;

/** `GET /api/v1/custom-menus?includeArchived=true`. */
export const listMenusQuerySchema = z.object({
  includeArchived: z.enum(["true", "false"]).optional(),
});
export type ListMenusQuery = z.output<typeof listMenusQuerySchema>;

/**
 * `POST /api/v1/custom-menus/[id]/food-entries`: expand the menu into one
 * entry per food. `items`, when sent, gives the amount of every item of the
 * menu by its id (the amounts the user saw and adjusted); left out, the
 * default amounts are used. Strict: no nutrients or names (the snapshot always
 * comes from the food rows).
 */
export const expandMenuSchema = z.strictObject({
  localDate: z.string().refine(isValidLocalDate, { error: "Must be a date in YYYY-MM-DD form." }),
  meal: z.enum(MEALS),
  items: z
    .array(z.strictObject({ itemId: idParam, quantity }))
    .max(MENU_ITEMS_MAX)
    .refine((list) => new Set(list.map((item) => item.itemId)).size === list.length, { error: "Must not repeat an item." })
    .optional(),
});
export type ExpandMenu = z.output<typeof expandMenuSchema>;
