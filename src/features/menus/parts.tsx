"use client";

import { useLocale, useTranslations } from "next-intl";

import { useOwnerToday } from "@/client/use-owner-today";

import { formatNutrient } from "@/features/foods/model";
import type { NutrientTotals } from "@/shared/nutrition";

import "./menus.css";

/** The four nutrients a menu is summed up by (spec 7.5). */
export const MENU_TOTAL_KEYS = ["calories", "proteinG", "fatG", "carbG"] as const;

/**
 * A menu's calories, protein, fat and carbs (spec 7.5). A total that misses
 * some food's value adds only the known ones and says "Known values only" in words
 * next to it (spec 7.2, 7.7: never shown as if complete, never as 0 for the gap);
 * a total no food has is "No data" (`value: null`, as in the trend B-041).
 */
export function MenuTotals({ totals, label }: { totals: NutrientTotals; label?: string }) {
  const t = useTranslations("menus");
  const tFoods = useTranslations("foods");
  const locale = useLocale();
  return (
    <dl className="mn-totals" aria-label={label}>
      {MENU_TOTAL_KEYS.map((key) => {
        const total = totals[key];
        return (
          <div key={key} className="mn-totals__item" data-nutrient={key}>
            <dt>{tFoods(`nutrient.${key}`)}</dt>
            <dd>
              {total.value === null ? (
                <span className="mn-totals__value mn-nodata">{tFoods("noData")}</span>
              ) : (
                <>
                  <span className="mn-totals__value">
                    {formatNutrient(total.value, key, locale)}
                    <span className="mn-totals__unit"> {key === "calories" ? "kcal" : "g"}</span>
                  </span>
                  {total.complete ? null : <span className="mn-partial">{t("partial")}</span>}
                </>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

/**
 * Today in the user's time zone for the menu screens: `useOwnerToday`
 * (src/client), re-read every minute and when the tab comes back, so a screen
 * left open past midnight adds to the new day. Kept under its B-023 name and
 * export (HARNESS-3); new code calls `useOwnerToday` directly.
 */
export function useToday(): string {
  return useOwnerToday();
}
