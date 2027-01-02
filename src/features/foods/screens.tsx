"use client";

import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import { useRefusedChanges } from "@/client/use-save-field";
import { ArchiveSection, Card, FloatingAction, Notice, Page, ResourceView } from "@/ui";
import { PageError } from "@/ui/save";

import { FoodBrowser } from "./food-browser";
import { FoodForm } from "./food-form";
import { copyDraft, filtersToSearchParams, foodName, servingLabel, type Food, type FoodFilters } from "./model";
import { FoodBadges, FoodSources, NutrientList, usePer100 } from "./parts";
import { FOODS_KEY, foodPath, useFood } from "./queries";
import { foodHref, FOODS_HREF, newFoodHref, resumeAddHref, type ReturnToAdd } from "./routes";
import { ServingsEditor } from "./servings-editor";

import "./foods.css";

/**
 * Changes of this screen the server refused for a reason no input can show
 * (404, 403, a reorder over changed candidates...), once at the top (spec 13).
 */
function RefusedChanges({ slotPrefix }: { slotPrefix: string }) {
  const t = useTranslations("foods");
  const refused = useRefusedChanges(slotPrefix);
  return (
    <>
      {refused.map((change) => (
        <PageError
          key={change.slot}
          kind={change.kind}
          description={change.kind === "conflict" && change.slot.endsWith(":servings:order") ? t("servings.changed") : undefined}
          onDismiss={change.discard}
        />
      ))}
    </>
  );
}

/**
 * `/meals/foods`: the catalog with search. The filters live in the URL query
 * (`?q=&archived=1`), so a reload keeps them. They are written with
 * `history.replaceState`: typing must not add a history entry per key or
 * re-render the server page.
 */
export function FoodCatalogScreen({ initialFilters }: { initialFilters: FoodFilters }) {
  const t = useTranslations("foods");
  const [filters, setFilters] = useState(initialFilters);
  const onFiltersChange = (next: FoodFilters) => {
    setFilters(next);
    const query = filtersToSearchParams(next).toString();
    window.history.replaceState(window.history.state, "", query ? `${FOODS_HREF}?${query}` : FOODS_HREF);
  };
  // The empty list's create carries the search text (UX-3) and says so, so it is not a copy of the screen's primary (FIX-27).
  const emptyCreate = (query: string) => ({ label: query.trim() === "" ? t("create") : t("browser.createNamed", { name: query.trim() }), href: newFoodHref({ name: query }) });
  // On a phone the create action floats above the bottom navigation (thumb reach); from 1024px it sits in the header.
  return (
    <Page title={t("title")} primary={<FloatingAction href={newFoodHref({ name: "" })}>{t("create")}</FloatingAction>}>
      <Card>
        <FoodBrowser filters={filters} onFiltersChange={onFiltersChange} action={{ kind: "link", href: (food) => foodHref(food.id) }} allowArchived emptyAction={emptyCreate} />
      </Card>
    </Page>
  );
}

/**
 * `/meals/foods/new`. `name` is the search text that found nothing (UX-3).
 * Reached from "Add food" (`returnTo`), the way back is that day, and once
 * created the add goes on there: the day opens "Add food" for the same
 * meal on the new food's amount step. The day replaces this screen
 * in the history, so "Back" does not come back to an emptied form.
 */
export function NewFoodScreen({ name = "", returnTo = null, copyOf = null }: { name?: string; returnTo?: ReturnToAdd | null; copyOf?: string | null }) {
  const t = useTranslations("foods");
  const router = useRouter();
  if (copyOf) return <CopyFoodScreen id={copyOf} />;
  return (
    <Page
      layout="form"
      back={returnTo ? { href: `/meals/${returnTo.date}`, label: t("backToMeals") } : { href: FOODS_HREF, label: t("backToCatalog") }}
      title={t("newTitle")}
      notices={<RefusedChanges slotPrefix="foods:create" />}
    >
      <Card>
        <FoodForm mode="create" initialName={name} onCreated={returnTo ? (created) => router.replace(resumeAddHref(returnTo, created.id)) : undefined} />
      </Card>
    </Page>
  );
}

/**
 * `/meals/foods/new?copy=<id>` ("Copy to my foods", FOOD-18): the new-food
 * form filled with the food's values per 100, so a user who disagrees with a
 * common value corrects their own copy. It is created like any own food
 * (every value `user`); the food it came from is not touched. The created
 * food replaces this screen in the history, so "Back" returns to the food
 * copied rather than to a form that would copy it again.
 */
function CopyFoodScreen({ id }: { id: string }) {
  const t = useTranslations("foods");
  const tCopy = useTranslations("foodCopy");
  const locale = useLocale();
  const router = useRouter();
  const query = useFood(id);
  const source = query.data ?? null;
  const slot = `foods:copy:${id}`;
  // Named after the food once read; while it loads or when it is not found, the one way back is the catalog.
  return (
    <Page
      layout="form"
      back={source ? { href: foodHref(id), label: tCopy("back", { name: foodName(source, locale) }) } : { href: FOODS_HREF, label: t("backToCatalog") }}
      title={source ? tCopy("title", { name: foodName(source, locale) }) : t("newTitle")}
      notices={<RefusedChanges slotPrefix={slot} />}
    >
      <ResourceView query={query} notFound={{ title: t("detail.notFoundTitle"), backHref: FOODS_HREF, backLabel: t("backToCatalog") }}>
        {(source) => (
          <Card>
            <FoodForm mode="create" slot={slot} initialDraft={copyDraft(source, locale)} onCreated={(created) => router.replace(foodHref(created.id))} />
          </Card>
        )}
      </ResourceView>
    </Page>
  );
}

function FoodArchive({ food }: { food: Food }) {
  const t = useTranslations("foods");
  return (
    <ArchiveSection
      item={food}
      slot={`foods:${food.id}`}
      path={foodPath(food.id)}
      invalidates={[[...FOODS_KEY]]}
      label={t("archive.label")}
      restoreLabel={t("archive.restoreLabel")}
      description={t("archive.description")}
      archivedNote={t("archive.archivedNote")}
    />
  );
}

/**
 * A common food: read-only names, unit, nutrients (missing ones as "No data", a derived one tagged 「算出」)
 * with their source lines, and candidates.
 */
function CommonFoodDetails({ food }: { food: Food }) {
  const t = useTranslations("foods");
  const origin = useTranslations("foodOrigin");
  const portionText = useTranslations("foodPortion");
  const locale = useLocale();
  const per100 = usePer100();
  const unit = t(`unit.${food.baseUnit}`);
  const rows: Array<[string, ReactNode]> = [
    [t("form.name"), food.name],
    [t("detail.nameEn"), food.nameEn ?? "—"],
    // A recipe dish is named a dish, as its badge does, rather than a product (FOOD-16).
    [t("detail.kind"), food.origin === "recipe" ? origin("badge.dish") : food.kind ? t(`badge.${food.kind}`) : "—"],
    [t("detail.baseUnit"), t(`baseUnit.${food.baseUnit}`)],
  ];
  return (
    <>
      <Notice>{t("detail.commonNote")}</Notice>
      <dl className="fd-details">
        {rows.map(([term, value]) => (
          <div key={term}>
            <dt>{term}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <h3 className="fd-subtitle">{t("detail.nutrients", { per: per100(food.baseUnit) })}</h3>
      {/* A dish's values are an estimate: shown at the usual precision, not to the computed decimals (FOOD-16). */}
      <NutrientList values={food} sources={food.sources} exact={food.origin !== "recipe"} label={t("detail.nutrients", { per: per100(food.baseUnit) })} />
      <FoodSources food={food} />
      {food.origin === "recipe" ? <DishComponents food={food} /> : null}
      <h3 className="fd-subtitle">{t("detail.servings")}</h3>
      {food.servings.length === 0 ? (
        <Notice plain>{t("servings.none")}</Notice>
      ) : (
        <ul className="fd-serving-list" aria-label={t("detail.servings")}>
          {food.servings.map((serving) => (
            <li key={serving.id} className="fd-serving">
              <div className="fd-serving__body">
                <span className="fd-serving__label">{servingLabel(serving, locale)}</span>
                <span className="fd-meta">
                  {/* A common food's candidates are estimates, read with 約 (FOOD-14). */}
                  {serving.provenance === "estimate" ? portionText("amount", { quantity: serving.quantity, unit }) : `${serving.quantity} ${unit}`} · {t(`servingKind.${serving.kind}`)}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * What a recipe dish is made of, in recipe order, with each component's grams in one portion, and the line
 * that its values are Steadum's estimate from them (DESIGN-8 3.2, FOOD-16). One plain line per ingredient, not a
 * card: nothing in it is a target, and a long recipe must not push the portions far down.
 */
function DishComponents({ food }: { food: Food }) {
  const t = useTranslations("foodDish");
  const locale = useLocale();
  const components = food.components ?? [];
  return (
    <>
      <h3 className="fd-subtitle">{t("components")}</h3>
      {components.length > 0 ? (
        <ul className="fd-components" aria-label={t("components")}>
          {components.map((component, position) => (
            <li key={position} className="fd-component">
              <span className="fd-component__name">{foodName(component, locale)}</span>
              <span className="fd-component__grams">{t("grams", { grams: component.grams })}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="fd-source fd-components__note">{t("note")}</p>
    </>
  );
}

/**
 * `/meals/foods/[id]`: a common food read-only; an own one editable, with its
 * conversion candidates and the archive card last. Read states come from
 * `ResourceView`: loading, unavailable (retry), not found (404 for unknown
 * and other users' ids alike, spec 4.2).
 */
export function FoodDetailScreen({ id }: { id: string }) {
  const t = useTranslations("foods");
  const tCopy = useTranslations("foodCopy");
  const locale = useLocale();
  const query = useFood(id);
  const food = query.data ?? null;
  return (
    <Page
      layout="form"
      back={{ href: FOODS_HREF, label: t("backToCatalog") }}
      title={food ? foodName(food, locale) : t("detailTitle")}
      meta={food ? <FoodBadges food={food} /> : null}
      // A common food cannot be edited: its one action is a copy the user can change (FOOD-18), at thumb reach on a phone.
      primary={food?.common ? <FloatingAction href={newFoodHref({ copyOf: food.id })}>{tCopy("action")}</FloatingAction> : undefined}
      notices={<RefusedChanges slotPrefix={`foods:${id}:`} />}
    >
      <ResourceView query={query} notFound={{ title: t("detail.notFoundTitle"), backHref: FOODS_HREF, backLabel: t("backToCatalog") }}>
        {(food) => (
          <>
            <Card title={food.common ? t("detailTitle") : t("editTitle")} region>
              {food.common ? <CommonFoodDetails food={food} /> : <FoodForm mode="edit" food={food} />}
            </Card>
            {food.common ? null : (
              <>
                <Card title={t("servings.title")} region>
                  <ServingsEditor food={food} />
                </Card>
                <FoodArchive food={food} />
              </>
            )}
          </>
        )}
      </ResourceView>
    </Page>
  );
}
