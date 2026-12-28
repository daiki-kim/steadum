"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { useSaveField } from "@/client/use-save-field";
import { FoodPicker } from "@/features/foods/food-browser";
import { foodName } from "@/features/foods/model";
import { MENU_ITEMS_MAX, MENU_NAME_MAX, MENU_NOTE_MAX } from "@/shared/menus";
import { ENTRY_QUANTITY_DECIMALS, ENTRY_QUANTITY_MAX } from "@/shared/nutrition";
import { Badge, Button, Dialog, FormSubmitBar, ListItem, NumberField, TextField, useListPresence, useToast } from "@/ui";
import { ConflictNotice, SaveStatus } from "@/ui/save";

import { addItem, draftFromMenu, draftItemFromFood, draftTotals, EMPTY_DRAFT, itemsChanged, menuPath, MENUS_API, moveItem, toCreateBody, toUpdateBody, validateDraft, type DraftErrors, type Menu, type MenuDraft } from "./model";
import { MenuTotals } from "./parts";
import { menuDetailKey, MENUS_KEY } from "./queries";
import { menuHref } from "./routes";

import "@/features/foods/foods.css";
import "./menus.css";

export type MenuFormProps = { mode: "create" } | { mode: "edit"; menu: Menu };

const itemKey = (item: MenuDraft["items"][number]) => item.foodId;

/**
 * Create or edit a menu (spec 7.5): name, optional note, foods in order with
 * their default amounts, through the save queue (src/client) as one slot sent
 * on submit. Foods are added with the catalog's `FoodPicker` (common and own
 * live foods); the unit is each food's g/ml. The totals of the amounts typed
 * show as they change. A 409 offers latest vs mine.
 */
export function MenuForm(props: MenuFormProps) {
  const t = useTranslations("menus");
  const tFoods = useTranslations("foods");
  const tAmounts = useTranslations("menuAmounts");
  const locale = useLocale();
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const menu = props.mode === "edit" ? props.menu : null;
  const label = menu ? t("form.editLabel", { name: menu.name }) : t("form.createLabel");
  const [picking, setPicking] = useState(false);

  const field = useSaveField<MenuDraft, Menu | null>({
    slot: menu ? `menus:${menu.id}:edit` : "menus:create",
    label,
    value: menu ? draftFromMenu(menu) : EMPTY_DRAFT,
    // The version and the foods compared against are those of the menu the draft was started from (FIX-1).
    record: menu,
    recordOf: menu ? (representation) => representation as Menu : undefined,
    validate: (draft) => (Object.keys(validateDraft(draft)).length > 0 ? t("form.errors.server") : null),
    toRequest: (draft, base) =>
      menu && base ? { method: "PATCH", path: menuPath(menu.id), body: toUpdateBody(draft, base) } : { method: "POST", path: MENUS_API, body: toCreateBody(draft) },
    fromCurrent: (current) => draftFromMenu(current as Menu),
    invalidates: [[...MENUS_KEY]],
    clearOnSaved: !menu,
    onSaved: menu
      ? undefined
      : (data) => {
          const created = data as Menu;
          queryClient.setQueryData(menuDetailKey(created.id), created);
          toast.show(t("created", { name: created.name }));
          // The created id becomes the screen's subject (lessons: never keep editing a "new" record).
          router.push(menuHref(created.id));
        },
  });

  const draft = field.draft;
  const set = (changes: Partial<MenuDraft>) => field.setDraft({ ...draft, ...changes });

  // Errors under each input: the local check after a refused submit, or the API's 422.
  const serverFields = field.fieldErrors;
  const errors: DraftErrors = !serverFields && field.error !== null ? validateDraft(draft) : {};
  const serverKeys = new Set(Object.keys(serverFields ?? {}).map((key) => key.split(".")[0]!));
  const nameError = errors.name ? t(`form.errors.name.${errors.name}`, { max: MENU_NAME_MAX }) : serverKeys.has("name") ? t("form.errors.server") : undefined;
  const noteError = errors.note ? t("form.errors.note", { max: MENU_NOTE_MAX }) : serverKeys.has("note") ? t("form.errors.server") : undefined;
  const itemsError = errors.items ? t(`form.errors.items.${errors.items}`, { max: MENU_ITEMS_MAX }) : serverKeys.has("items") ? t("form.errors.server") : undefined;
  const generalError = serverFields !== undefined && [...serverKeys].some((key) => !["name", "note", "items"].includes(key));

  // A refused submit moves focus to the first input with an error (after it renders).
  const formRef = useRef<HTMLFormElement>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  useEffect(() => {
    if (focusRequest > 0) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"], .mn-items-error')?.focus();
  }, [focusRequest]);
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    field.submit();
    if (Object.keys(validateDraft(draft)).length > 0) setFocusRequest((n) => n + 1);
  };

  const summary = (value: MenuDraft) => t("form.summary", { name: value.name.trim(), count: value.items.length });
  // The menu the pending edit was built on: its request carries the foods only
  // when they differ from that menu, so "keep mine" overwrites the name and note alone otherwise.
  const base = field.record;
  const mineSummary = (value: MenuDraft) =>
    base && !itemsChanged(value, base) ? t("form.summaryNameOnly", { name: value.name.trim(), note: value.note.trim() || "—" }) : summary(value);
  const full = draft.items.length >= MENU_ITEMS_MAX;
  // The foods the user adds or removes here enter and leave (DESIGN.md Motion).
  const items = useListPresence(draft.items, itemKey);

  return (
    <>
      <form ref={formRef} className="fd-form" onSubmit={onSubmit} noValidate aria-label={label}>
        <TextField label={t("form.name")} value={draft.name} error={nameError} autoComplete="off" onChange={(event) => set({ name: event.target.value })} />
        <TextField label={t("form.note")} value={draft.note} error={noteError} autoComplete="off" onChange={(event) => set({ note: event.target.value })} />

        <fieldset className="fd-fieldset">
          <legend className="ui-field__label">{t("form.items")}</legend>
          {items.rows.length > 0 ? (
            <ol className="mn-items" aria-label={t("form.items")}>
              {items.rows.map(({ key, item, entered, leaving }) => {
                // A removed one still leaving is no longer in the list: its controls do nothing.
                const index = draft.items.indexOf(item);
                const name = foodName(item, locale);
                const unit = tFoods(`unit.${item.unit}`);
                const error = errors.quantities?.[item.foodId];
                const move = (delta: -1 | 1) => {
                  const items = moveItem(draft.items, index, delta);
                  if (items) set({ items });
                };
                return (
                  <ListItem key={key} className="mn-item" entered={entered} leaving={leaving}>
                    {/* The food, then its default amount labelled above the input (FIX-30); the unit sits beside the input. */}
                    <p className="mn-item__name" aria-hidden="true">
                      {name}
                      {item.archived ? (
                        <Badge tone="archived" className="mn-item__badge">
                          {tFoods("badge.archived")}
                        </Badge>
                      ) : null}
                    </p>
                    <NumberField
                      label={
                        <>
                          {/* Named by the food and apart from the adder's input on the detail screen (QA-3). */}
                          <span className="sr-only">{name} </span>
                          {tAmounts("formFieldLabel")}
                          {item.archived ? <span className="sr-only"> {tFoods("badge.archived")}</span> : null}
                        </>
                      }
                      unit={unit}
                      value={item.quantity}
                      error={error ? tFoods(`form.errors.amount.${error}`, { max: ENTRY_QUANTITY_MAX, places: ENTRY_QUANTITY_DECIMALS }) : undefined}
                      onChange={(event) => set({ items: draft.items.map((other) => (other.foodId === item.foodId ? { ...other, quantity: event.target.value } : other)) })}
                    />
                    <div className="fd-actions">
                      <Button variant="ghost" aria-label={t("form.moveUp", { name })} disabled={index <= 0} onClick={() => move(-1)}>
                        <span aria-hidden="true">↑</span>
                      </Button>
                      <Button variant="ghost" aria-label={t("form.moveDown", { name })} disabled={index === -1 || index === draft.items.length - 1} onClick={() => move(1)}>
                        <span aria-hidden="true">↓</span>
                      </Button>
                      <Button
                        variant="ghost"
                        aria-label={t("form.removeLabel", { name })}
                        disabled={index === -1}
                        onClick={() => {
                          items.markRemoved(item.foodId);
                          set({ items: draft.items.filter((other) => other.foodId !== item.foodId) });
                        }}
                      >
                        {t("form.remove")}
                      </Button>
                    </div>
                  </ListItem>
                );
              })}
            </ol>
          ) : (
            <p className="ui-field__hint">{t("form.noItems")}</p>
          )}
          {itemsError ? (
            <p className="ui-field__error mn-items-error" tabIndex={-1}>
              {itemsError}
            </p>
          ) : null}
          {full ? <p className="ui-field__hint">{t("form.errors.items.tooMany", { max: MENU_ITEMS_MAX })}</p> : null}
          <div>
            <Button variant="secondary" disabled={full} onClick={() => setPicking(true)}>
              <span aria-hidden="true">+</span> {t("form.addFood")}
            </Button>
          </div>
        </fieldset>

        <div className="mn-amounts__totals">
          <p className="ui-field__label">{t("form.totals")}</p>
          <MenuTotals totals={draftTotals(draft.items)} label={t("form.totals")} />
        </div>

        {field.conflict ? (
          <ConflictNotice
            label={label}
            latest={field.conflict.latest ? summary(field.conflict.latest) : "—"}
            mine={mineSummary(field.conflict.mine)}
            onUseLatest={field.conflict.useLatest}
            onKeepMine={field.conflict.keepMine}
          />
        ) : null}

        <div className="fd-form__feedback">
          <SaveStatus state={field.state} label={label} reason={field.reason} onRetry={field.retry} onDiscard={field.discard} />
          {generalError ? <p className="ui-field__error">{t("form.errors.server")}</p> : null}
        </div>
        {/* Sticky on a phone: only the button and a one-line state (the announced one is above). */}
        <FormSubmitBar state={field.state}>
          <Button type="submit" busy={field.state === "saving" || field.state === "retrying"}>
            {menu ? t("form.save") : t("form.create")}
          </Button>
        </FormSubmitBar>
      </form>

      {/* Outside the form: Enter in the dialog's search must not submit the menu. */}
      <Dialog open={picking} onClose={() => setPicking(false)} title={t("form.pickTitle")}>
        {picking ? (
          <FoodPicker
            pickLabel={t("form.pickConfirm")}
            quantityText={{ label: tAmounts("pickQuantity") }}
            onPick={({ food, quantity }) => {
              items.markAdded(food.id);
              set({ items: addItem(draft.items, draftItemFromFood(food, quantity)) });
              setPicking(false);
            }}
          />
        ) : null}
      </Dialog>
    </>
  );
}
