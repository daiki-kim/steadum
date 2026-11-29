"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { NUTRIENT_KEYS, type FoodBaseUnit, type NutrientKey, type Nutrients } from "@/shared/foods";

import { formatNutrient, type Food } from "./model";

import "./foods.css";

export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link className="fd-back" href={href}>
      <span aria-hidden="true">←</span> {children}
    </Link>
  );
}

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
    <span className="fd-badges">
      <span className={`fd-badge ${food.common ? "" : "fd-badge--own"}`}>{food.common ? t("badge.common") : t("badge.own")}</span>
      {food.kind ? <span className="fd-badge">{t(`badge.${food.kind}`)}</span> : null}
      {food.archived ? <span className="fd-badge fd-badge--archived">{t("badge.archived")}</span> : null}
    </span>
  );
}
