"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";

import { NUTRIENT_KEYS, type NutrientKey } from "@/shared/foods";
import type { FoodDay, NutrientTotal } from "@/shared/nutrition";
import { formatDay } from "@/shared/time";
import { Card } from "@/ui";

import { formatNutrient } from "../foods";
import { TARGET_KEYS, TARGETS_HREF, progressOf } from "./model";

import "./meals.css";

const INTAKE_ONLY = NUTRIENT_KEYS.filter((key) => !(TARGET_KEYS as readonly string[]).includes(key));

/**
 * A total in words: the known sum, or "No data" when no entry has the
 * value at all, plus "Known values only" when some entry lacks it (spec 7.2, 7.7: a
 * missing value is never shown or counted as 0).
 */
export function TotalValue({ total, nutrient }: { total: NutrientTotal; nutrient: NutrientKey }) {
  const t = useTranslations("meals");
  const tFoods = useTranslations("foods");
  const locale = useLocale();
  const unit = tFoods(`nutrientUnit.${nutrient === "calories" ? "calories" : "gram"}`);
  return (
    <span className="ml-total" data-complete={total.complete}>
      {total.value !== null ? (
        <span className="ml-value">
          {formatNutrient(total.value, nutrient, locale)}
          <span className="ml-value__unit"> {unit}</span>
        </span>
      ) : (
        <span className="ml-nodata">{tFoods("noData")}</span>
      )}
      {!total.complete && total.value !== null ? <span className="ml-partial">{t("summary.partial")}</span> : null}
    </span>
  );
}

/**
 * The day's totals (spec 7.7): calories and PFC with the target in force that
 * day and a progress bar (number and percent in words too, spec 14); sugar,
 * fiber and salt as intake only. Without a target, a way to set one.
 */
export function DaySummary({ day, title, headingLevel = 2, feature = true }: { day: FoodDay; title: string; headingLevel?: 2 | 3; feature?: boolean }) {
  const t = useTranslations("meals");
  const tFoods = useTranslations("foods");
  const locale = useLocale();
  const target = day.target;
  const Subtitle = headingLevel === 3 ? "h4" : "h3";
  const anyPartial = NUTRIENT_KEYS.some((key) => !day.totals[key].complete);

  return (
    <Card title={title} region feature={feature} headingLevel={headingLevel} className="ml-summary">
      {target ? (
        <p className="ml-summary__from">{t("summary.targetFrom", { date: formatDay(target.effectiveFrom) })}</p>
      ) : (
        <div className="ml-notarget" role="note">
          <p className="ml-notarget__title">{t("summary.noTargetTitle")}</p>
          <Link className="ui-button ui-button--secondary" href={TARGETS_HREF}>
            {t("summary.setTarget")}
          </Link>
        </div>
      )}
      <ul className="ml-macros" aria-label={title}>
        {TARGET_KEYS.map((key) => {
          const total = day.totals[key];
          const goal = target ? target[key] : null;
          const progress = goal === null ? null : progressOf(total.value, goal);
          const unit = tFoods(`nutrientUnit.${key === "calories" ? "calories" : "gram"}`);
          return (
            <li key={key} className="ml-macro" data-nutrient={key}>
              <p className="ml-macro__label">{tFoods(`nutrient.${key}`)}</p>
              <p className="ml-macro__value">
                <TotalValue total={total} nutrient={key} />
              </p>
              {goal === null ? (
                <p className="ml-macro__target">{t("summary.noTarget")}</p>
              ) : (
                <>
                  <p className="ml-macro__target">
                    {t("summary.target", { target: formatNutrient(goal, key, locale) ?? "", unit })}
                    {progress ? <span className="ml-macro__percent"> · {t("summary.percent", { percent: progress.percent })}</span> : null}
                  </p>
                  {/* A 0 target or a total no entry has (no data) has no share: no bar, the target in words only. */}
                  {progress ? (
                    <div className="ml-bar" aria-hidden="true">
                      <span className="ml-bar__fill" style={{ width: `${progress.bar}%` }} />
                    </div>
                  ) : null}
                </>
              )}
            </li>
          );
        })}
      </ul>
      <Subtitle className="ml-subtitle">{t("summary.intakeOnly")}</Subtitle>
      <dl className="ml-intake">
        {INTAKE_ONLY.map((key) => (
          <div key={key} className="ml-intake__item" data-nutrient={key}>
            <dt>{tFoods(`nutrient.${key}`)}</dt>
            <dd>
              <TotalValue total={day.totals[key]} nutrient={key} />
            </dd>
          </div>
        ))}
      </dl>
      {anyPartial ? <p className="ui-field__hint">{t("summary.partialNote")}</p> : null}
    </Card>
  );
}
