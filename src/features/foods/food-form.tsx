"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { useSaveField } from "@/client/use-save-field";
import {
  FOOD_BASE_UNITS,
  FOOD_NAME_MAX,
  NUTRIENT_KEYS,
  REQUIRED_NUTRIENT_KEYS,
  SERVING_KINDS,
  SERVING_LABEL_MAX,
  SERVING_QUANTITY_DECIMALS,
  SERVING_QUANTITY_MAX,
  SERVINGS_PER_FOOD_MAX,
  type NutrientKey,
  type ServingKind,
} from "@/shared/foods";
import { Button, FormSubmitBar, NumberField, SegmentedControl, SelectField, TextField, useToast } from "@/ui";
import { ConflictNotice } from "@/ui/save";

import {
  activeBasis,
  convertedCalories,
  draftFromFood,
  EMPTY_DRAFT,
  formatNutrient,
  isPerServing,
  PER_100_BASIS,
  EMPTY_SERVING,
  FOODS_API,
  moveId,
  parseAmount,
  quantityError,
  nutrientDecimals,
  nutrientMax,
  toCreateBody,
  toUpdateBody,
  validateDraft,
  type BasisDraft,
  type DraftErrors,
  type NutrientError,
  type Food,
  type FoodDraft,
  type ServingDraft,
  type ServingErrors,
} from "./model";
import { nutrientUnitKey, usePer100 } from "./parts";
import { FOODS_KEY, foodDetailKey, foodPath } from "./queries";
import { foodHref } from "./routes";

import "./foods.css";

export type FoodFormProps =
  | {
      mode: "create";
      /** The name to start from (the search text that found nothing, UX-3). */
      initialName?: string;
      /** The whole draft to start from (a copy of a common food, FOOD-18); wins over `initialName`. */
      initialDraft?: FoodDraft;
      /** The save slot (default `foods:create`): a copy has its own, so an unsent create never replaces it. */
      slot?: string;
      /** Where to go once created (default: the new food's screen). */
      onCreated?: (food: Food) => void;
    }
  | { mode: "edit"; food: Food };

const REQUIRED: ReadonlySet<NutrientKey> = new Set(REQUIRED_NUTRIENT_KEYS);

/** A g/ml amount as the user reads it (up to 3 decimals, the candidate scale). */
function formatQuantity(value: number, locale: string): string {
  return new Intl.NumberFormat(locale === "en" ? "en-US" : "ja-JP", { maximumFractionDigits: SERVING_QUANTITY_DECIMALS }).format(value);
}

let nextKey = 0;
const newServingKey = () => `serving-${Date.now().toString(36)}-${(nextKey += 1)}`;

/** A select in the field look of `src/ui` (label always visible). */
export function ServingKindSelect({ value, onChange }: { value: ServingKind; onChange: (kind: ServingKind) => void }) {
  const t = useTranslations("foods");
  return (
    <SelectField label={t("servings.kind")} value={value} onChange={(event) => onChange(event.target.value as ServingKind)}>
      {SERVING_KINDS.map((kind) => (
        <option key={kind} value={kind}>
          {t(`servingKind.${kind}`)}
        </option>
      ))}
    </SelectField>
  );
}

/** Translated messages for a candidate's errors. */
export function useServingErrorText() {
  const t = useTranslations("foods.form.errors");
  return (errors: ServingErrors | undefined) => ({
    label: errors?.label ? t(`label.${errors.label}`, { max: SERVING_LABEL_MAX }) : undefined,
    quantity: errors?.quantity ? t(`amount.${errors.quantity}`, { max: SERVING_QUANTITY_MAX, places: SERVING_QUANTITY_DECIMALS }) : undefined,
  });
}

/** The candidate inputs (kind, label, amount), shared by the create form and the edit screen's add form. */
export function ServingInputs({ value, unit, errors, onChange }: { value: Omit<ServingDraft, "key">; unit: string; errors: ServingErrors | undefined; onChange: (value: Omit<ServingDraft, "key">) => void }) {
  const t = useTranslations("foods");
  const text = useServingErrorText()(errors);
  return (
    <div className="fd-serving-inputs">
      <ServingKindSelect value={value.kind} onChange={(kind) => onChange({ ...value, kind })} />
      <TextField label={t("servings.label")} hint={t("servings.labelHint")} value={value.label} error={text.label} autoComplete="off" onChange={(event) => onChange({ ...value, label: event.target.value })} />
      <NumberField label={t("servings.quantity")} unit={unit} value={value.quantity} error={text.quantity} onChange={(event) => onChange({ ...value, quantity: event.target.value })} />
    </div>
  );
}

/**
 * What the label's values are given per (FOOD-17): per 100 of the unit (the
 * default), or per a named amount, typed as printed and converted on save.
 */
function BasisInputs({ basis, unit, baseUnit, errors, onChange }: { basis: BasisDraft; unit: string; baseUnit: Food["baseUnit"]; errors: DraftErrors["basis"]; onChange: (basis: BasisDraft) => void }) {
  const t = useTranslations("foodBasis");
  const tFoods = useTranslations("foods");
  const per100 = usePer100();
  const labelError = errors?.label === "required" ? t("errors.labelRequired") : errors?.label === "tooLong" ? t("errors.labelTooLong", { max: SERVING_LABEL_MAX }) : undefined;
  const quantityError =
    errors?.quantity === "required"
      ? t("errors.quantityRequired")
      : errors?.quantity
        ? tFoods(`form.errors.amount.${errors.quantity}`, { max: SERVING_QUANTITY_MAX, places: SERVING_QUANTITY_DECIMALS })
        : undefined;
  return (
    <div className="fd-field-group fd-basis">
      <SegmentedControl
        fill
        label={t("basis")}
        options={[
          { value: "per100", label: per100(baseUnit) },
          { value: "serving", label: t(`perServing.${baseUnit}`) },
        ]}
        value={basis.mode}
        onChange={(mode) =>
          // Choosing per serving starts from the usual name and brings the candidate back if it was removed.
          onChange(mode === "serving" ? { ...basis, mode, label: basis.label.trim() === "" ? t("labelDefault") : basis.label, asServing: true } : { ...basis, mode })
        }
      />
      {basis.mode === "serving" ? (
        <div className="fd-basis-inputs">
          <TextField label={t("label")} value={basis.label} error={labelError} autoComplete="off" onChange={(event) => onChange({ ...basis, label: event.target.value })} />
          <NumberField label={t("quantity")} unit={unit} value={basis.quantity} error={quantityError} onChange={(event) => onChange({ ...basis, quantity: event.target.value })} />
        </div>
      ) : null}
    </div>
  );
}

/** Conversion candidates of a food being created: edited locally, sent with the food. */
function DraftServings({
  servings,
  basis,
  unit,
  errors,
  onChange,
  onRemoveBasis,
  limitError = false,
}: {
  servings: ServingDraft[];
  /** The per-serving basis, listed first as it will be saved (FOOD-17); `null` when there is none. */
  basis: { label: string; quantity: number } | null;
  unit: string;
  errors: DraftErrors["servings"];
  onChange: (servings: ServingDraft[]) => void;
  onRemoveBasis: () => void;
  /** The basis would be a 13th candidate: said in the list, with focus on the basis' 削除 (FOOD-17). */
  limitError?: boolean;
}) {
  const t = useTranslations("foods");
  const tRows = useTranslations("foodServingRows");
  const tBasis = useTranslations("foodBasis");
  const locale = useLocale();
  const fieldsetRef = useRef<HTMLFieldSetElement>(null);
  const limitErrorId = useId();
  // Removing the basis takes its button away: focus moves to the add button of the same list.
  const [basisRemoved, setBasisRemoved] = useState(0);
  useEffect(() => {
    if (basisRemoved > 0) fieldsetRef.current?.querySelector<HTMLElement>("[data-add-serving]")?.focus();
  }, [basisRemoved]);
  const update = (key: string, value: Omit<ServingDraft, "key">) => onChange(servings.map((serving) => (serving.key === key ? { ...value, key } : serving)));
  const move = (key: string, delta: -1 | 1) => {
    const order = moveId(
      servings.map((serving) => serving.key),
      key,
      delta,
    );
    if (order) onChange(order.map((id) => servings.find((serving) => serving.key === id)!));
  };
  const full = servings.length + (basis ? 1 : 0) >= SERVINGS_PER_FOOD_MAX;
  return (
    <fieldset ref={fieldsetRef} className="fd-fieldset">
      <legend className="ui-field__label">{t("form.servings")}</legend>
      {basis || servings.length > 0 ? (
        <ol className="fd-draft-servings">
          {basis ? (
            <li className="fd-draft-serving fd-draft-serving--basis">
              <p className="fd-basis-candidate">
                {tBasis("candidateText", { label: basis.label, quantity: formatQuantity(basis.quantity, locale), unit })}
              </p>
              <p className="ui-field__hint">{tBasis("candidate")}</p>
              <div className="fd-actions">
                <Button
                  variant="ghost"
                  aria-label={t("servings.removeLabel", { label: basis.label })}
                  aria-describedby={limitError ? limitErrorId : undefined}
                  data-error-focus={limitError ? "" : undefined}
                  onClick={() => {
                    onRemoveBasis();
                    setBasisRemoved((n) => n + 1);
                  }}
                >
                  {t("servings.remove")}
                </Button>
              </div>
            </li>
          ) : null}
          {servings.map((serving, index) => {
            // A row is named by its number ("Conversion 2"); its buttons use the label once typed, else the number (QA-3).
            const number = index + 1;
            const label = serving.label.trim();
            const moveUp = label ? t("servings.moveUp", { label }) : tRows("moveUp", { number });
            const moveDown = label ? t("servings.moveDown", { label }) : tRows("moveDown", { number });
            const remove = label ? t("servings.removeLabel", { label }) : tRows("remove", { number });
            return (
              <li key={serving.key} className="fd-draft-serving">
                <fieldset className="fd-fieldset">
                  <legend className="sr-only">{tRows("legend", { number })}</legend>
                  <ServingInputs value={serving} unit={unit} errors={errors?.[serving.key]} onChange={(value) => update(serving.key, value)} />
                  <div className="fd-actions">
                    <Button variant="ghost" aria-label={moveUp} disabled={index === 0} onClick={() => move(serving.key, -1)}>
                      <span aria-hidden="true">↑</span>
                    </Button>
                    <Button variant="ghost" aria-label={moveDown} disabled={index === servings.length - 1} onClick={() => move(serving.key, 1)}>
                      <span aria-hidden="true">↓</span>
                    </Button>
                    <Button variant="ghost" aria-label={remove} onClick={() => onChange(servings.filter((other) => other.key !== serving.key))}>
                      {t("servings.remove")}
                    </Button>
                  </div>
                </fieldset>
              </li>
            );
          })}
        </ol>
      ) : null}
      {limitError ? (
        <p className="ui-field__error" id={limitErrorId}>
          {t("servings.limit", { max: SERVINGS_PER_FOOD_MAX })}
        </p>
      ) : full ? <p className="ui-field__hint">{t("servings.limit", { max: SERVINGS_PER_FOOD_MAX })}</p> : null}
      <div>
        <Button variant="secondary" data-add-serving="" disabled={full} onClick={() => onChange([...servings, { ...EMPTY_SERVING, key: newServingKey() }])}>
          <span aria-hidden="true">+</span> {t("servings.addRow")}
        </Button>
      </div>
    </fieldset>
  );
}

/**
 * Create or edit an own food (spec 7.1, 7.2) through the save queue
 * (src/client): the whole form is one slot, sent on submit. All nine save
 * states show in `SaveStatus` next to the submit button; field errors (local
 * or the API's 422) sit under their inputs; a 409 offers latest vs mine.
 *
 * The base unit is chosen when creating and only shown when editing. An
 * optional nutrient left empty is saved as no data (`null`), never 0. A new
 * food's conversion candidates are part of the form; an existing food's are
 * edited one by one (`ServingsEditor`).
 */
export function FoodForm(props: FoodFormProps) {
  const t = useTranslations("foods");
  const tBasis = useTranslations("foodBasis");
  const locale = useLocale();
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const per100 = usePer100();
  const baseUnitHintId = useId();
  const food = props.mode === "edit" ? props.food : null;
  const label = food ? t("form.editLabel", { name: food.name }) : t("form.createLabel");

  const field = useSaveField<FoodDraft, Food | null>({
    slot: food ? `foods:${food.id}:edit` : props.mode === "create" && props.slot ? props.slot : "foods:create",
    label,
    value: food ? draftFromFood(food) : props.mode === "create" && props.initialName ? { ...EMPTY_DRAFT, name: props.initialName } : EMPTY_DRAFT,
    // A copy starts as input, not as a saved value: 作成する sends it even untouched (FOOD-18).
    initialDraft: props.mode === "create" ? props.initialDraft : undefined,
    // The version is that of the food the draft was started from (FIX-1).
    record: food,
    recordOf: food ? (representation) => representation as Food : undefined,
    validate: (draft) => (Object.keys(validateDraft(draft)).length > 0 ? t("form.errors.server") : null),
    toRequest: (draft, base) =>
      food && base ? { method: "PATCH", path: foodPath(food.id), body: toUpdateBody(draft, base) } : { method: "POST", path: FOODS_API, body: toCreateBody(draft) },
    fromCurrent: (current) => draftFromFood(current as Food),
    invalidates: [[...FOODS_KEY]],
    clearOnSaved: !food,
    onSaved: food
      ? undefined
      : (data) => {
          const created = data as Food;
          queryClient.setQueryData(foodDetailKey(created.id), created);
          toast.show(t("created", { name: created.name }));
          // The created id becomes the screen's subject (lessons: never keep editing a "new" record).
          if (props.mode === "create" && props.onCreated) props.onCreated(created);
          else router.push(foodHref(created.id));
        },
  });

  const draft = field.draft;
  const set = (changes: Partial<FoodDraft>) => field.setDraft({ ...draft, ...changes });
  const setNutrient = (key: NutrientKey, value: string) => set({ nutrients: { ...draft.nutrients, [key]: value } });
  const baseUnit = food ? food.baseUnit : draft.baseUnit;
  const unit = t(`unit.${baseUnit}`);
  // Create only (DESIGN-8 3.3): the edit page stays per 100.
  const basis = food ? PER_100_BASIS : (draft.basis ?? PER_100_BASIS);
  const perServing = !food && isPerServing(draft);

  // Errors under each input: the local check after a refused submit, or the API's 422.
  const serverFields = field.fieldErrors;
  let errors: DraftErrors = {};
  let serverOnly = new Set<string>();
  if (serverFields) {
    serverOnly = new Set(Object.keys(serverFields));
  } else if (field.error !== null) {
    errors = validateDraft(food ? { ...draft, servings: [] } : draft);
  }
  const serverError = (key: string) => (serverOnly.has(key) ? t("form.errors.server") : undefined);
  // Per serving, the API refuses a nutrient only when it converts past its bound.
  const nutrientServerError = (key: NutrientKey) => (perServing && serverOnly.has(key) ? tBasis("errors.tooLarge", { unit }) : serverError(key));
  const nameError = errors.name ? t(`form.errors.name.${errors.name}`, { max: FOOD_NAME_MAX }) : serverError("name");
  const amountError = (key: NutrientKey, error: NutrientError | undefined) =>
    error === "tooLarge"
      ? tBasis("errors.tooLarge", { unit })
      : error
        ? t(`form.errors.amount.${error}`, { max: nutrientMax(key, baseUnit), places: nutrientDecimals(key) })
        : nutrientServerError(key);
  const known = new Set<string>(["name", ...NUTRIENT_KEYS]);
  // A refusal no input can show (a candidate, the base unit, or a 422 without fields) is reported by the submit button.
  const generalError = field.error !== null && (serverFields ? [...serverOnly].some((key) => !known.has(key)) : Object.keys(errors).length === 0);

  // A refused submit moves focus to the first input with an error (after it renders).
  const formRef = useRef<HTMLFormElement>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  useEffect(() => {
    if (focusRequest > 0) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"], [data-error-focus]')?.focus();
  }, [focusRequest]);
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    field.submit();
    if (Object.keys(validateDraft(food ? { ...draft, servings: [] } : draft)).length > 0) setFocusRequest((n) => n + 1);
  };

  const basisLabel = basis.label.trim() || tBasis("labelDefault");
  const basisQuantity = parseAmount(basis.quantity);
  const nutrientsLegend = !perServing
    ? t("form.nutrients", { per: per100(baseUnit) })
    : basisQuantity !== null && quantityError(basis.quantity) === null
      ? tBasis("nutrients", { label: basisLabel, quantity: formatQuantity(basisQuantity, locale), unit })
      : tBasis("nutrientsNoQuantity", { label: basisLabel });
  const convertedKcal = perServing ? convertedCalories(draft) : null;

  const summary = (value: FoodDraft) =>
    t("form.summary", {
      name: value.name.trim(),
      calories: value.nutrients.calories || "—",
      proteinG: value.nutrients.proteinG || "—",
      fatG: value.nutrients.fatG || "—",
      carbG: value.nutrients.carbG || "—",
    });

  return (
    <form ref={formRef} className="fd-form" onSubmit={onSubmit} noValidate aria-label={label}>
      <TextField label={t("form.name")} value={draft.name} error={nameError} autoComplete="off" onChange={(event) => set({ name: event.target.value })} />

      {food ? (
        <div className="fd-field-group">
          <p className="ui-field__label">{t("form.baseUnit")}</p>
          <p className="fd-fixed-value" aria-describedby={baseUnitHintId}>
            {t(`baseUnit.${food.baseUnit}`)}
          </p>
          <p className="sr-only" id={baseUnitHintId}>
            {t("form.baseUnitFixed")}
          </p>
        </div>
      ) : (
        <div className="fd-field-group">
          <SegmentedControl label={t("form.baseUnit")} options={FOOD_BASE_UNITS.map((value) => ({ value, label: t(`baseUnit.${value}`) }))} value={draft.baseUnit} onChange={(value) => set({ baseUnit: value })} />
          <p className="ui-field__hint">{t("form.baseUnitHint")}</p>
        </div>
      )}

      {food ? null : <BasisInputs basis={basis} unit={unit} baseUnit={baseUnit} errors={errors.basis} onChange={(next) => set({ basis: next })} />}

      <fieldset className="fd-fieldset">
        <legend className="ui-field__label">{nutrientsLegend}</legend>
        <div className="fd-nutrient-grid">
          {NUTRIENT_KEYS.map((key) => (
            <NumberField
              key={key}
              label={REQUIRED.has(key) ? t(`nutrient.${key}`) : t("form.optionalField", { name: t(`nutrient.${key}`) })}
              unit={t(`nutrientUnit.${nutrientUnitKey(key)}`)}
              value={draft.nutrients[key]}
              error={amountError(key, errors[key])}
              placeholder={REQUIRED.has(key) ? undefined : t("noData")}
              onChange={(event) => setNutrient(key, event.target.value)}
            />
          ))}
        </div>
        {convertedKcal !== null ? <p className="ui-field__hint fd-basis-convert">{tBasis("convert", { unit, calories: formatNutrient(convertedKcal, "calories", locale, { exact: true })! })}</p> : null}
      </fieldset>

      {food ? null : (
        <DraftServings
          servings={draft.servings}
          basis={activeBasis(draft)}
          unit={unit}
          errors={errors.servings}
          limitError={errors.servingsLimit === true}
          onChange={(servings) => set({ servings })}
          onRemoveBasis={() => set({ basis: { ...basis, asServing: false } })}
        />
      )}

      {field.conflict ? (
        <ConflictNotice
          label={label}
          latest={field.conflict.latest ? summary(field.conflict.latest) : "—"}
          mine={summary(field.conflict.mine)}
          onUseLatest={field.conflict.useLatest}
          onKeepMine={field.conflict.keepMine}
        />
      ) : null}

      {generalError ? <p className="ui-field__error">{t("form.errors.server")}</p> : null}
      {/* The state is drawn once by the shared rule (FIX-32): the status line above the bar, or on a phone the sticky bar. */}
      <FormSubmitBar status={{ state: field.state, label, reason: field.reason, onRetry: field.retry, onDiscard: field.discard }}>
        <Button type="submit" busy={field.state === "saving" || field.state === "retrying"}>
          {food ? t("form.save") : t("form.create")}
        </Button>
      </FormSubmitBar>
    </form>
  );
}
