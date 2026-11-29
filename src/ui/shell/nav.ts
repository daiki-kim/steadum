/** The five authenticated areas of spec 3.3, in navigation order. */
export const navAreas = ["today", "workouts", "meals", "progress", "settings"] as const;

export type NavArea = (typeof navAreas)[number];

/** Each area has exactly one URL (DESIGN.md Navigation and URLs). */
export function areaHref(area: NavArea): `/${NavArea}` {
  return `/${area}`;
}

/**
 * The area a URL names, from its first path segment, or `null` outside the
 * five areas. Dated URLs (`/meals/2026-09-12`) belong to their area. The active
 * navigation item is derived from this, never from component state.
 */
export function areaFromPathname(pathname: string): NavArea | null {
  const first = pathname.split("/").find(Boolean);
  return navAreas.find((area) => area === first) ?? null;
}
