/**
 * URLs of the custom menu screens, under the Meals area (DESIGN.md: the five
 * areas own their URLs; the navigation stays on Meals). A plain module, so
 * server components can import the strings.
 */
export const MENUS_HREF = "/meals/menus";
export const NEW_MENU_HREF = `${MENUS_HREF}/new`;
export const menuHref = (id: string) => `${MENUS_HREF}/${encodeURIComponent(id)}`;
