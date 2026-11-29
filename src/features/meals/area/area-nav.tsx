"use client";

import { useTranslations } from "next-intl";

import { AreaNav } from "@/ui";

import { MEALS_HREF, TARGETS_HREF } from "../model";

// Written here rather than imported from the foods and menus indexes: the Meals layout loads this
// module on every Meals screen, and those indexes would attach both features to the layout (see
// ./index.ts). area-nav.test.tsx pins them to FOODS_HREF and MENUS_HREF.
const FOODS_HREF = "/meals/foods";
const MENUS_HREF = "/meals/menus";

/**
 * The Meals area's own navigation (UX-10): the day record (`/meals`, `/meals/<date>`), the food
 * catalog, the custom menus and the nutrition targets, in the same shared area nav as Workouts
 * (UX-1). Mounted once by src/app/(app)/meals/layout.tsx, inside the meal area, so the current item
 * takes the meal accent.
 */
export function MealAreaNav() {
  const t = useTranslations("mealArea");
  return (
    <AreaNav
      label={t("label")}
      sections={[
        { href: MEALS_HREF, label: t("day") },
        { href: FOODS_HREF, label: t("foods") },
        { href: MENUS_HREF, label: t("menus") },
        { href: TARGETS_HREF, label: t("targets") },
      ]}
    />
  );
}
