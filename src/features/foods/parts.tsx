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
 */
export function NutrientList({ values, exact = false, label }: { values: Nutrients; exact?: boolean; label?: string }) {
  const t = useTranslations("foods");
  return (
    <dl className="fd-nutrients" aria-label={label}>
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

/** Badges in words, so kind and state never rest on color (spec 14). */
export function FoodBadges({ food }: { food: Food }) {
  const t = useTranslations("foods");
  return (
    <span className="ui-badges">
      <Badge tone={food.common ? undefined : "own"}>{food.common ? t("badge.common") : t("badge.own")}</Badge>
      {food.kind ? <Badge>{t(`badge.${food.kind}`)}</Badge> : null}
      {food.archived ? <Badge tone="archived">{t("badge.archived")}</Badge> : null}
    </span>
  );
}
