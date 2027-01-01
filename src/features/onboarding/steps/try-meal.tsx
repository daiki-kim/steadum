"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";

import { useOwnerToday } from "@/client/use-owner-today";
import { contributionLevel } from "@/shared/contributions";
import { MEALS } from "@/shared/nutrition";
import { Badge, Button, ChangedFigure, ContributionGrid, ListItem } from "@/ui";

import "./try.css";

/** The tiles of the sample, in the order of the meals screen's own. */
const TILES = ["calories", "proteinG", "fatG", "carbG"] as const;
type Tile = (typeof TILES)[number];

/** One sample add: oatmeal 40 g. The figures are the sample's own (labelled as one), not the catalog's. */
export const MEAL_SAMPLE: Readonly<Record<Tile, number>> = { calories: 152, proteinG: 5.4, fatG: 2.8, carbG: 27 };

/**
 * Step 2 or 3 (spec 4.5): logging a meal, with sample data only, in the meal area. Each press adds the same food
 * to the next meal (朝食, 昼食, 夕食, then 間食: at most 4 adds); the head names the meal just added to, with its one
 * row under it (so the preview keeps its height and the desktop action row its place). The day's tiles sum (a
 * changed figure fades in, no counting), and today's square takes the level the 継続マップ gives that many meals
 * (spec 11.3, the server's function), said in the caption, a polite live region. The tiles carry the §15 nutrition note. The sample is this
 * component's state: it starts over each time the step is shown, and it is never saved, cached or sent.
 */
export function TryMealStep({ today }: { today: string }) {
  const t = useTranslations("onboardingTry");
  const meals = useTranslations("meals");
  const foods = useTranslations("foods");
  const day = useTranslations("today");
  const heatmap = useTranslations("heatmap");
  const format = useFormatter();
  const ownerToday = useOwnerToday(today);
  const [added, setAdded] = useState(0);
  const full = added >= MEALS.length;
  const level = contributionLevel("meals", added);
  const shownMeal = MEALS[Math.max(0, added - 1)]!;
  // The next meal to add to; at the cap the label stays the one just pressed.
  const nextMeal = MEALS[Math.min(added, MEALS.length - 1)]!;
  const figure = (tile: Tile) => format.number(MEAL_SAMPLE[tile] * added, { maximumFractionDigits: 1 });
  return (
    <div className="onb-preview ui-area--meal" data-sample="meal">
      <div className="onb-preview__head">
        <p className="onb-map__title">
          {t("meal.slot", { meal: meals(`meal.${shownMeal}`), state: added === 0 ? day("meals.notLogged") : day("meals.logged", { count: 1 }) })}
        </p>
        <Badge tone="outline">{t("sample")}</Badge>
      </div>
      {added > 0 ? (
        <ul className="onb-try__rows" aria-label={meals("section.listLabel", { meal: meals(`meal.${shownMeal}`) })}>
          {/* A new meal's row is a new row: it enters as an added one. */}
          <ListItem key={shownMeal} className="onb-try__row onb-try__row--meal" entered>
            <span>{t("meal.row")}</span>
            <span className="onb-try__aside">
              {format.number(MEAL_SAMPLE.calories)} {foods("nutrientUnit.calories")}
            </span>
          </ListItem>
        </ul>
      ) : null}
      <Button variant="secondary" block className="onb-try__add" aria-disabled={full || undefined} onClick={() => setAdded((count) => Math.min(count + 1, MEALS.length))}>
        <span aria-hidden="true">＋</span> {added === 0 ? t("meal.addFood") : meals("section.add", { meal: meals(`meal.${nextMeal}`) })}
      </Button>
      <dl className="onb-try__tiles">
        {TILES.map((tile) => (
          <div key={tile} className="onb-try__tile" data-nutrient={tile}>
            <dt>{foods(`nutrient.${tile}`)}</dt>
            <dd>
              <ChangedFigure value={added}>
                {figure(tile)} {foods(tile === "calories" ? "nutrientUnit.calories" : "nutrientUnit.gram")}
              </ChangedFigure>
            </dd>
          </div>
        ))}
      </dl>
      <p className="onb-try__disclaimer" role="note">
        {meals("disclaimerNote")}
      </p>
      <ContributionGrid weeks="fit" today={ownerToday} levelOf={(date) => (date === ownerToday ? level : 0)} ownChange />
      <p className="onb-caption" role="status">
        <strong>{day("title")}</strong> {heatmap(`meals.legend.level${level}`)}
      </p>
    </div>
  );
}
