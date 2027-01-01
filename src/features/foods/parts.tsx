"use client";

import { useLocale, useTranslations } from "next-intl";

import { NUTRIENT_KEYS, type FoodBaseUnit, type NutrientKey, type Nutrients } from "@/shared/foods";
import { Badge } from "@/ui";

import { formatNutrient, type Food } from "./model";

import "./foods.css";

/** A nutrient's unit: kcal for calories, g for the rest. */
export function nutrientUnitKey(key: NutrientKey): "calories" | "gram" {
  return key === "calories" ? "calories" : "gram";
}

/**
 * One nutrient value with its unit, or "No data" in words when the value is
 * missing (spec 7.2: never shown as 0).
 */
export function NutrientValue({ value, nutrient, exact = false }: { value: number | null; nutrient: NutrientKey; exact?: boolean }) {
  const t = useTranslations("foods");
  const locale = useLocale();
  const text = formatNutrient(value, nutrient, locale, { exact });
  if (text === null) return <span className="fd-nodata">{t("noData")}</span>;
  return (
    <span className="fd-value">
      {text}
      <span className="fd-value__unit"> {t(`nutrientUnit.${nutrientUnitKey(nutrient)}`)}</span>
    </span>
  );
}

/**
 * The seven nutrients as a definition list (spec 7.2), missing ones as
 * "No data". `exact` shows stored per-100 values to their precision.
 * `variant`: `tiles` (a food's page and the picker's preview) or `lines`, plain label and value lines on the
 * surface the list sits on (a meal entry's details: no third surface level, FIX-30; one list, FIX-32).
 */
export function NutrientList({ values, exact = false, label, variant = "tiles" }: { values: Nutrients; exact?: boolean; label?: string; variant?: "tiles" | "lines" }) {
  const t = useTranslations("foods");
  return (
    <dl className={variant === "lines" ? "fd-nutrients fd-nutrients--lines" : "fd-nutrients"} aria-label={label}>
      {NUTRIENT_KEYS.map((key) => (
        <div key={key} className="fd-nutrients__item" data-nutrient={key}>
          <dt>{t(`nutrient.${key}`)}</dt>
          <dd>
            <NutrientValue value={values[key]} nutrient={key} exact={exact} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** "Per 100 g" / "Per 100 ml". */
export function usePer100() {
  const t = useTranslations("foods");
  return (unit: FoodBaseUnit) => t("per100", { unit: t(`unit.${unit}`) });
}

/**
 * Badges in words, so origin and state never rest on color (spec 14). The origin is named (DESIGN-8 4): 成分表
 * (a table food), 料理 with 目安 in the outline tone (a dish computed from a recipe), 自作 (own); the typical
 * seed values carry none. No badge takes an accent.
 */
export function FoodBadges({ food }: { food: Pick<Food, "origin" | "archived"> }) {
  const t = useTranslations("foods");
  const origin = useTranslations("foodOrigin");
  if (food.origin === "typical" && !food.archived) return null;
  return (
    <span className="ui-badges">
      {food.origin === "user" ? <Badge tone="own">{t("badge.own")}</Badge> : null}
      {food.origin === "table" ? <Badge>{origin("badge.table")}</Badge> : null}
      {food.origin === "recipe" ? (
        <>
          <Badge>{origin("badge.dish")}</Badge>
          <Badge tone="outline">{origin("badge.estimate")}</Badge>
        </>
      ) : null}
      {food.archived ? <Badge tone="archived">{t("badge.archived")}</Badge> : null}
    </span>
  );
}

/** Whether `food`'s values come from the MEXT tables (directly, or through a recipe's components). */
export function usesTableValues(food: Pick<Food, "origin">): boolean {
  return food.origin === "table" || food.origin === "recipe";
}

/** The citation line the tables require wherever their values are shown (DESIGN-8 3.7): muted, never a link. */
export function TableSource() {
  const t = useTranslations("foodOrigin");
  return <p className="fd-source">{t("source.mext")}</p>;
}
