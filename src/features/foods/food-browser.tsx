"use client";

import { useLocale, useTranslations } from "next-intl";
import { useId, useState, type ReactNode } from "react";

import { citesTables, FOOD_LIST_LIMIT_MAX, NUTRIENT_KEYS } from "@/shared/foods";
import { ENTRY_QUANTITY_DECIMALS, ENTRY_QUANTITY_MAX, scaleNutrients } from "@/shared/nutrition";
import { Button, Checkbox, Chip, EmptyState, List, ListRow, Loading, Notice, NumberField, TextField, Unavailable, type EmptyStateAction } from "@/ui";

import { foodName, formatNutrient, NO_FILTERS, parseAmount, quantityError, servingLabel, type Food, type FoodFilters } from "./model";
import { FoodBadges, NutrientList, TableSource, usePer100 } from "./parts";
import { useFoodSearch } from "./queries";

import "./foods.css";

/** What a row does: open the food (catalog screen) or hand it to the caller (picker). */
export type FoodRowAction = { kind: "link"; href: (food: Food) => string } | { kind: "select"; onSelect: (food: Food) => void };

export type FoodBrowserProps = {
  filters: FoodFilters;
  onFiltersChange: (filters: FoodFilters) => void;
  action: FoodRowAction;
  /** Offer the "show archived" switch (the catalog screen; a picker only offers live foods). */
  allowArchived?: boolean;
  /**
   * The one next step offered when nothing matches (e.g. a link to create a
   * food), instead of clearing the search (FIX-27). A function gets the search
   * text, so the step can carry it (UX-3).
   */
  emptyAction?: EmptyStateAction | ((query: string) => EmptyStateAction);
  /** Level of the list's own heading, under the screen's or dialog's title. */
  headingLevel?: 2 | 3;
};

/**
 * The row's line for the food's first portion and its kcal (「茶碗1杯 約 150 g 234 kcal」, DESIGN-8 4; 約 for an estimate, FOOD-14), or `null`
 * without one. An estimated portion reads 約 before its grams (「1個 約 110 g 185 kcal」, FOOD-14).
 */
function usePortionLine(food: Food): string | null {
  const t = useTranslations("foods");
  const search = useTranslations("foodSearch");
  const portion = useTranslations("foodPortion");
  const locale = useLocale();
  const [first] = food.servings;
  if (!first) return null;
  const values = { label: servingLabel(first, locale), quantity: first.quantity, unit: t(`unit.${food.baseUnit}`) };
  const calories = formatNutrient(food.calories === null ? null : (food.calories * first.quantity) / 100, "calories", locale);
  if (first.provenance === "estimate") return calories === null ? portion("rowNoData", values) : portion("row", { ...values, calories });
  return calories === null ? search("rowPortionNoData", values) : search("rowPortion", { ...values, calories });
}

function FoodRow({ food, action }: { food: Food; action: FoodRowAction }) {
  const t = useTranslations("foods");
  const locale = useLocale();
  const per100 = usePer100();
  const portion = usePortionLine(food);
  const name = foodName(food, locale);
  // A recipe dish's values are an estimate: shown at the usual precision, not to the computed decimals (FOOD-16).
  const calories = formatNutrient(food.calories, "calories", locale, { exact: food.origin !== "recipe" });
  const perHundred = calories === null ? `${per100(food.baseUnit)} ${t("nutrient.calories")} ${t("noData")}` : t("browser.summary", { per: per100(food.baseUnit), calories });
  return (
    <ListRow
      title={name}
      meta={[portion, perHundred]}
      badges={<FoodBadges food={food} />}
      {...(action.kind === "link" ? { href: action.href(food) } : { onSelect: () => action.onSelect(food), targetLabel: t("browser.select", { name }) })}
    />
  );
}

/**
 * The catalog's list with search (spec 7.1): common and own foods, matched by
 * the API against the Japanese and English names. Reused as is by
 * `FoodPicker`. The caller owns the filters, so the catalog screen can keep
 * them in its URL.
 *
 * Read states: loading, populated (with a note when the API cut the list),
 * nothing matching (with the next step), unavailable (with retry).
 */
export function FoodBrowser({ filters, onFiltersChange, action, allowArchived = false, emptyAction, headingLevel = 2 }: FoodBrowserProps) {
  const t = useTranslations("foods");
  const effective = allowArchived ? filters : { ...filters, archived: false };
  const search = useFoodSearch(effective);
  const archivedId = useId();
  const listHeadingId = useId();
  const Heading = `h${headingLevel}` as const;
  const set = (changes: Partial<FoodFilters>) => onFiltersChange({ ...filters, ...changes });

  let content: ReactNode;
  if (search.isPending) {
    content = <Loading />;
  } else if (search.isError && !search.data) {
    content = <Unavailable onRetry={() => void search.refetch()} />;
  } else {
    const { items, hasMore } = search.data!;
    const noMatchAction: EmptyStateAction | undefined =
      typeof emptyAction === "function"
        ? emptyAction(filters.query)
        : (emptyAction ?? (filters.query.trim() !== "" ? { label: t("browser.clearFilters"), onClick: () => onFiltersChange({ ...NO_FILTERS, archived: filters.archived }) } : undefined));
    content = (
      <>
        {search.isError ? <Unavailable onRetry={() => void search.refetch()} /> : null}
        <p className="fd-count" role="status">
          {t("browser.count", { count: items.length })}
        </p>
        {hasMore ? <Notice>{t("browser.hasMore", { count: Math.min(items.length, FOOD_LIST_LIMIT_MAX) })}</Notice> : null}
        {items.length === 0 ? (
          <EmptyState headingLevel={3} title={t("browser.noMatchTitle")} action={noMatchAction} />
        ) : (
          <List columns={2} aria-labelledby={listHeadingId} aria-busy={search.isPlaceholderData || undefined}>
            {items.map((food) => (
              <FoodRow key={food.id} food={food} action={action} />
            ))}
          </List>
        )}
        {/* A row shows the food's kcal (per 100 and per portion): the line follows iff one of those rests on the tables. */}
        {items.some((food) => citesTables(food.sources, ["calories"])) ? <TableSource /> : null}
      </>
    );
  }

  return (
    <div className="fd-browser">
      <div className="fd-filters" role="search" aria-label={t("browser.filtersLabel")}>
        <TextField type="search" label={t("browser.search")} value={filters.query} autoComplete="off" onChange={(event) => set({ query: event.target.value })} />
        {allowArchived ? (
          <Checkbox id={archivedId} label={t("browser.showArchived")} checked={filters.archived} onChange={(event) => set({ archived: event.target.checked })} />
        ) : null}
      </div>
      <Heading className="sr-only" id={listHeadingId}>
        {t("browser.listLabel")}
      </Heading>
      {content}
    </div>
  );
}

/**
 * What `FoodPicker` hands over: the food and the amount in its base unit
 * (g/ml). A conversion candidate only fills the amount (`POST
 * /api/v1/food-entries` takes `quantity` in g/ml, B-021); `servingId` names
 * an estimated portion when the amount is still its grams, so the server can
 * mark the record with 「約」 (FOOD-14). The user's own candidates are not named.
 */
export type FoodPick = { food: Food; quantity: number; servingId?: string };

/**
 * The amount step of the picker: candidates (spec 7.3) fill the g/ml input,
 * the user may adjust it, and the seven nutrients are shown scaled to it
 * (value × amount / 100, missing ones as "No data").
 */
function FoodPortion({
  food,
  initialQuantity,
  initialPortionEstimate,
  onBack,
  onPick,
  pickLabel,
  quantityText,
  busy,
  disabled,
}: {
  food: Food;
  initialQuantity?: number;
  /** `false`: the initial amount was typed, so an estimated portion of equal grams is not shown as taken. */
  initialPortionEstimate?: boolean;
  onBack?: () => void;
  onPick: (pick: FoodPick) => void;
  pickLabel?: string;
  quantityText?: FoodPickerProps["quantityText"];
  busy?: boolean;
  disabled?: boolean;
}) {
  const t = useTranslations("foods");
  const portionText = useTranslations("foodPortion");
  const locale = useLocale();
  const per100 = usePer100();
  const titleId = useId();
  const [quantity, setQuantity] = useState(initialQuantity === undefined ? "" : String(initialQuantity));
  // A pressed estimate reads 約, so it starts pressed only when the record is marked (FOOD-14).
  const [servingId, setServingId] = useState<string | null>(
    () => food.servings.find((candidate) => candidate.quantity === initialQuantity && (candidate.provenance !== "estimate" || initialPortionEstimate !== false))?.id ?? null,
  );
  const [showError, setShowError] = useState(false);
  const unit = t(`unit.${food.baseUnit}`);
  const amount = parseAmount(quantity);
  const error = quantityError(quantity);
  const serving = food.servings.find((candidate) => candidate.id === servingId && parseAmount(quantity) === candidate.quantity) ?? null;

  // Not a <form>: the picker may sit inside the caller's form (B-022), so Enter in the amount confirms by hand.
  const confirm = () => {
    if (disabled || busy) return;
    if (error !== null || amount === null) {
      setShowError(true);
      return;
    }
    // Only an estimated portion is named: it decides 約 (FOOD-14); the user's own candidate is as typed.
    onPick(serving?.provenance === "estimate" ? { food, quantity: amount, servingId: serving.id } : { food, quantity: amount });
  };

  const formattedAmount = amount === null ? "" : new Intl.NumberFormat(locale === "en" ? "en-US" : "ja-JP", { maximumFractionDigits: 3 }).format(amount);

  return (
    <div className="fd-portion" role="group" aria-labelledby={titleId}>
      <div className="fd-portion__head">
        <div>
          <p className="fd-eyebrow" id={titleId}>
            {t("picker.selected")}
          </p>
          <p className="fd-portion__name">{foodName(food, locale)}</p>
          <p className="fd-meta">{per100(food.baseUnit)}</p>
        </div>
        {onBack ? (
          <Button variant="secondary" onClick={onBack}>
            {t("picker.change")}
          </Button>
        ) : null}
      </div>
      {food.servings.length > 0 ? (
        <div className="fd-field-group">
          <p className="ui-field__label">{t("picker.servings")}</p>
          <div className="fd-chips">
            {food.servings.map((candidate) => {
              const pressed = serving?.id === candidate.id;
              return (
                <Chip
                  key={candidate.id}
                  pressed={pressed}
                  offMark="+"
                  onClick={() => {
                    setServingId(candidate.id);
                    setQuantity(String(candidate.quantity));
                    setShowError(false);
                  }}
                >
                  {/* An estimated portion reads 約 before its grams (FOOD-14); the user's own candidate is as typed. */}
                  {(candidate.provenance === "estimate" ? portionText("chip", { label: servingLabel(candidate, locale), quantity: candidate.quantity, unit }) : t("servingOption", { label: servingLabel(candidate, locale), quantity: candidate.quantity, unit }))}
                </Chip>
              );
            })}
          </div>
        </div>
      ) : null}
      <NumberField
        label={quantityText?.label ?? t("picker.quantity")}
        unit={unit}
        value={quantity}
        error={showError && error ? t(`form.errors.amount.${error}`, { max: ENTRY_QUANTITY_MAX, places: ENTRY_QUANTITY_DECIMALS }) : undefined}
        onChange={(event) => {
          setQuantity(event.target.value);
          setShowError(false);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          confirm();
        }}
      />
      {amount !== null && error === null ? (
        <div className="fd-preview">
          <NutrientList values={scaleNutrients(food, amount)} sources={food.sources} label={t("picker.preview", { quantity: formattedAmount, unit })} />
          {NUTRIENT_KEYS.some((key) => food[key] === null) ? <p className="ui-field__hint">{t("picker.noDataNote")}</p> : null}
        </div>
      ) : null}
      {citesTables(food.sources) ? <TableSource /> : null}
      <div className="fd-actions">
        <Button onClick={confirm} busy={busy} disabled={disabled}>
          {pickLabel ?? t("picker.add")}
        </Button>
      </div>
    </div>
  );
}

export type FoodPickerProps = {
  /** Called with the chosen food and amount when the user confirms. */
  onPick: (pick: FoodPick) => void;
  /** The confirm button's text (default "Add"). */
  pickLabel?: string;
  /** What the amount is called when it is not an intake (default "Amount"), e.g. a menu's "default amount" (QA-3). */
  quantityText?: { label: string };
  /** The caller is saving the pick: the confirm button shows busy and does not fire again. */
  busy?: boolean;
  /** The confirm button is off (e.g. a future date). */
  disabled?: boolean;
  /**
   * Start on the amount step for this food and amount (editing a record): the
   * search step is skipped, and "Choose another food" goes back to it unless
   * `lockFood` is set.
   */
  initial?: { food: Food; quantity: number; portionEstimate?: boolean };
  /** With `initial`, the food cannot be changed (only the amount). */
  lockFood?: boolean;
  /**
   * Start on the amount step for this food with no amount yet (a food just
   * created from "Add food", UX-3); "Choose another food" goes back to the search.
   */
  initialFood?: Food;
  emptyAction?: FoodBrowserProps["emptyAction"];
  headingLevel?: 2 | 3;
};

/**
 * Search-and-choose over live (not archived) foods with the amount step, for
 * "Add food" on the meals screen (B-022). It renders no `<form>` (Enter in
 * the amount confirms), so it can sit inside the caller's form. Place it
 * inside a `Dialog`; the caller saves the pick (and closes the dialog).
 */
export function FoodPicker({ onPick, pickLabel, quantityText, busy, disabled, initial, lockFood = false, initialFood, emptyAction, headingLevel = 3 }: FoodPickerProps) {
  const [filters, setFilters] = useState<FoodFilters>(NO_FILTERS);
  const [chosen, setChosen] = useState<Food | null>(initial?.food ?? initialFood ?? null);
  if (chosen) {
    return (
      <FoodPortion
        key={chosen.id}
        food={chosen}
        initialQuantity={chosen.id === initial?.food.id ? initial.quantity : undefined}
        initialPortionEstimate={chosen.id === initial?.food.id ? initial.portionEstimate : undefined}
        onBack={lockFood && initial ? undefined : () => setChosen(null)}
        onPick={onPick}
        pickLabel={pickLabel}
        quantityText={quantityText}
        busy={busy}
        disabled={disabled}
      />
    );
  }
  return <FoodBrowser filters={filters} onFiltersChange={setFilters} action={{ kind: "select", onSelect: setChosen }} emptyAction={emptyAction} headingLevel={headingLevel} />;
}
