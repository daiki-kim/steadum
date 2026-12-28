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
 * Badges in words, so kind and state never rest on color (spec 14). Only what sets a food apart is marked: an
 * own food, not the common catalog's, which is the default (audit C, FIX-32).
 */
export function FoodBadges({ food }: { food: Food }) {
  const t = useTranslations("foods");
  if (food.common && !food.kind && !food.archived) return null;
  return (
    <span className="ui-badges">
      {food.common ? null : <Badge tone="own">{t("badge.own")}</Badge>}
      {food.kind ? <Badge>{t(`badge.${food.kind}`)}</Badge> : null}
      {food.archived ? <Badge tone="archived">{t("badge.archived")}</Badge> : null}
    </span>
  );
}
