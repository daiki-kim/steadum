/**
 * Custom menus (spec 7.5, B-023). Screens for `/meals/menus/**` and the part
 * the meals screen (B-022) reuses:
 *
 * - `MenuAdder` — "Add from a menu": choose a live menu → the meal slot →
 *   check or adjust each food's amount (totals recalculated) → add, which
 *   logs one entry per food on `date` (`POST /api/v1/custom-menus/[id]/
 *   food-entries`). Renders no dialog or form: put it in a `Dialog` and close
 *   it from `onAdded`. Invalidates `["food-days", date]` and `["contributions"]`.
 * - `MenuAddDialog` — that adder in the one 「メニューから追加」 dialog every
 *   screen opens (Today, the Meals day, the Menus list), with the day it logs to.
 * - `MENU_EXPAND_SLOT_PREFIX` / `menuExpandSlot(id)` — the queue slot of a
 *   menu's expansions, for screens that list unsent ones.
 * - `MenuTotals` — kcal / P / F / C with "Known values only" for incomplete totals.
 * - `useMenus` / `useMenu` — the cached reads; invalidate `MENUS_KEY` after changes.
 */
export { MenuAddDialog, MenuAddPanel, type MenuAddDialogProps, type MenuAddPanelProps } from "./menu-add-dialog";
export { MenuAdder, type MenuAdderProps } from "./menu-adder";
export { MenuForm, type MenuFormProps } from "./menu-form";
export { MENU_EXPAND_SLOT_PREFIX, menuExpandSlot, type Menu, type MenuItem } from "./model";
export { MENU_TOTAL_KEYS, MenuTotals, useToday } from "./parts";
export { expansionInvalidates, MENUS_KEY, useMenu, useMenus } from "./queries";
export { menuHref, MENUS_HREF, NEW_MENU_HREF } from "./routes";
export { MenuDetailScreen, MenuListScreen, NewMenuScreen } from "./screens";
