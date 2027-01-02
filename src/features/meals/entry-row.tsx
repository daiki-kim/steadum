"use client";

import { useLocale, useTranslations } from "next-intl";
import { Fragment, useEffect, useRef, useState } from "react";

import { useSaveAction, useSaveField } from "@/client/use-save-field";
import { MEALS, type FoodEntry, type Meal } from "@/shared/nutrition";
import { compareDate, formatDay, isValidLocalDate } from "@/shared/time";
import { Badge, Button, Dialog, FirstRecordMark, ListRow, Loading, SegmentedControl, TextField, useToast } from "@/ui";
import { ConfirmDialog, ConflictNotice, SaveStatus } from "@/ui/save";

import { FoodPicker, foodName, formatNutrient, NutrientList, NutrientValue, useFood, type Food } from "../foods";
import { entryDeleteSlot, entryEditSlot } from "./entry-slots";
import { useDayHold } from "./day-hold";
import { correctionBody, correctionOf, entryAsFood, type Correction } from "./model";
import { ENTRY_INVALIDATES, entryPath } from "./queries";

const SHORT_KEYS = ["proteinG", "fatG", "carbG"] as const;

function useFormatQuantity() {
  const locale = useLocale();
  return (quantity: number) => new Intl.NumberFormat(locale === "en" ? "en-US" : "ja-JP", { maximumFractionDigits: 3 }).format(quantity);
}

/** "Lunch · 110 g · 2026/06/10": a correction or entry in words, for pending, conflict and confirm texts. */
export function useCorrectionText() {
  const t = useTranslations("meals");
  const tFoods = useTranslations("foods");
  const quantity = useFormatQuantity();
  return (value: Correction, unit: FoodEntry["unit"]) =>
    t("entry.summary", { meal: t(`meal.${value.meal}`), quantity: quantity(value.quantity), unit: tFoods(`unit.${unit}`), date: formatDay(value.localDate) });
}

type EditBodyProps = {
  entry: FoodEntry;
  draft: Correction;
  today: string;
  busy: boolean;
  error: string | null;
  onSave: (correction: Correction) => void;
  onUnchanged: () => void;
};

/** The correction form: slot and day, then the amount on the logged snapshot (FoodPicker locked to the food). */
function EditBody({ entry, draft, today, busy, error, onSave, onUnchanged, live }: EditBodyProps & { live: Pick<Food, "servings" | "common"> | null }) {
  const t = useTranslations("meals");
  const [meal, setMeal] = useState<Meal>(draft.meal);
  const [date, setDate] = useState(draft.localDate);
  const [dateError, setDateError] = useState<string | null>(null);
  const food = entryAsFood(entry, live);

  const onPick = ({ quantity, servingId }: { quantity: number; servingId?: string }) => {
    if (!isValidLocalDate(date)) return setDateError(t("edit.errors.dateRequired"));
    // Keeping the record's own day is allowed even when a time zone change made it the future (B-021); moving to a future day is not.
    if (date !== entry.localDate && compareDate(date, today) > 0) return setDateError(t("edit.errors.dateFuture"));
    const correction: Correction = servingId === undefined ? { quantity, meal, localDate: date } : { quantity, meal, localDate: date, servingId };
    if (correctionBody(entry, correction) === null) return onUnchanged();
    onSave(correction);
  };

  return (
    <div className="ml-edit">
      <SegmentedControl label={t("edit.meal")} options={MEALS.map((value) => ({ value, label: t(`meal.${value}`) }))} value={meal} onChange={setMeal} />
      <TextField
        type="date"
        label={t("edit.date")}
        value={date}
        max={compareDate(entry.localDate, today) > 0 ? entry.localDate : today}
        error={dateError ?? undefined}
        onChange={(event) => {
          setDate(event.target.value);
          setDateError(null);
        }}
      />
      <FoodPicker initial={{ food, quantity: draft.quantity, portionEstimate: entry.portionEstimate }} lockFood onPick={onPick} pickLabel={t("edit.save")} busy={busy} />
      {error ? <p className="ui-field__error">{error}</p> : null}
    </div>
  );
}

/** Waits for the live food's conversion candidates (if the food still exists and can be read) before showing the amount step. */
function EditBodyWithLiveFood(props: EditBodyProps & { foodId: string }) {
  const live = useFood(props.foodId);
  // Offline (the read is paused) the correction still works, without the candidates.
  if (live.isPending && live.fetchStatus === "fetching") return <Loading />;
  return <EditBody {...props} live={live.data ?? null} />;
}

/**
 * One logged food (spec 7.4): name, amount, kcal and PFC (missing ones as
 * "No data"), the seven nutrients on demand, and its correction (amount,
 * slot, day) and deletion. Both go through the save queue with the entry's
 * version; the queue chains a correction and a deletion made one after the
 * other (offline too) on the same path.
 */
export function EntryRow({
  entry,
  today,
  canEdit,
  entered = false,
  leaving = false,
  firstRecord = false,
}: {
  entry: FoodEntry;
  today: string;
  canEdit: boolean;
  /** Logged by the user in this tab, or deleted by them (DESIGN.md Motion, `useListPresence`). */
  entered?: boolean;
  leaving?: boolean;
  /** The add that logged this entry was the owner's first food record: the mark under the row (MOTION-3). */
  firstRecord?: boolean;
}) {
  const t = useTranslations("meals");
  const tFoods = useTranslations("foods");
  const tPortion = useTranslations("foodPortion");
  const tOrigin = useTranslations("foodOrigin");
  const tFirst = useTranslations("firstRecord");
  const locale = useLocale();
  const toast = useToast();
  const quantity = useFormatQuantity();
  const correctionText = useCorrectionText();
  const name = foodName(entry, locale);
  const unit = tFoods(`unit.${entry.unit}`);
  const [editing, setEditing] = useState(false);
  const [openCount, setOpenCount] = useState(0);
  // The entry as it was when the dialog opened: what its inputs start from (FIX-1).
  const [opened, setOpened] = useState<FoodEntry | null>(null);
  const latest = useRef(entry);
  useEffect(() => {
    latest.current = entry;
  });

  const edit = useSaveField<Correction, FoodEntry>({
    slot: entryEditSlot(entry.id),
    label: t("edit.label", { name }),
    value: correctionOf(entry),
    // The correction is compared with, and sent on the version of, the entry the
    // dialog was opened on, not one read again while it was open (FIX-1).
    record: opened ?? entry,
    recordOf: (representation) => representation as FoodEntry,
    // Sent once, when the dialog's save is pressed (setDraft is only called then).
    autosaveMs: 0,
    toRequest: (draft, base) => ({ method: "PATCH", path: entryPath(entry.id), body: correctionBody(base, draft) ?? { version: base.version } }),
    fromCurrent: (current) => correctionOf(current as FoodEntry),
    fieldError: (fields) => (fields.localDate ? t("edit.errors.dateFuture") : t("edit.errors.server")),
    invalidates: ENTRY_INVALIDATES,
    // Once saved, the input is let go of: the next opening starts from the entry as then read
    // (another device's later correction included), not from this correction (FIX-1 review).
    clearOnSaved: true,
    onSaved: () => {
      setEditing(false);
      toast.show(t("edit.done", { name }));
    },
  });

  const remove = useSaveAction({
    slot: entryDeleteSlot(entry.id),
    label: t("delete.label", { name }),
    confirm: true,
    request: () => ({ method: "DELETE", path: entryPath(entry.id), body: { version: latest.current.version } }),
    invalidates: ENTRY_INVALIDATES,
    onSaved: () => toast.show(t("delete.done", { name })),
  });

  // The shown day stays put while this record's dialogs are open (midnight on `/meals`).
  useDayHold(editing || remove.confirming);

  const saved = correctionOf(entry);
  const pendingEdit = edit.state !== "idle" && edit.state !== "saved" && JSON.stringify(edit.draft) !== JSON.stringify(saved);
  const calories = formatNutrient(entry.calories, "calories", locale);

  return (
    <ListRow
      data-entry={entry.id}
      className="ml-entry"
      inlineActions
      entered={entered}
      leaving={leaving}
      // The kcal stays beside the name's first line, and a long name wraps between phrases (FIX-30).
      title={<span className="ml-food-name">{name}</span>}
      // Logged from a recipe dish: its values are Steadum's estimate (FOOD-16), in the outline tone like the dish's badge.
      badges={entry.estimateSnapshot ? <Badge tone="outline">{tOrigin("badge.estimate")}</Badge> : undefined}
      aside={
        <span data-nutrient="calories">
          <NutrientValue value={entry.calories} nutrient="calories" />
        </span>
      }
      meta={
        <>
          {/* An estimated portion's grams read 約 (FOOD-14). The amount and each figure keep together
              (ml-amount-figure, nowrap): the line wraps only after a separator, never inside 「約 100 g」 or 「C 39.4 g」. */}
          <span className="ml-amount-figure">
            {entry.portionEstimate ? tPortion("amount", { quantity: quantity(entry.quantity), unit }) : t("entry.amount", { quantity: quantity(entry.quantity), unit })}
          </span>
          {SHORT_KEYS.map((key) => (
            <Fragment key={key}>
              {"\u00a0· "}
              <span className="ml-amount-figure" data-nutrient={key}>
                {tFoods(`nutrientShort.${key}`)} <NutrientValue value={entry[key]} nutrient={key} />
              </span>
            </Fragment>
          ))}
        </>
      }
      body={
        <>
          {/* The first-record mark (MOTION-3) right under the row's figures, before its details and actions. */}
          {firstRecord ? <FirstRecordMark>{tFirst("meal")}</FirstRecordMark> : null}
          <details className="ml-nutrients">
            <summary>{t("entry.details")}</summary>
            {/* Plain label and value lines on the row's own surface (FIX-30): the foods' list in its lines form (FIX-32). */}
            <NutrientList values={entry} sources={entry.sources} variant="lines" label={t("entry.detailsLabel", { name, quantity: quantity(entry.quantity), unit })} />
          </details>
        </>
      }
      actions={
        canEdit ? (
          <>
            <Button
              variant="secondary"
              aria-label={t("entry.editLabel", { name })}
              onClick={() => {
                setOpenCount((count) => count + 1);
                setOpened(entry);
                setEditing(true);
              }}
            >
              {t("entry.edit")}
            </Button>
            <Button variant="secondary" aria-label={t("entry.deleteLabel", { name })} onClick={remove.run} busy={remove.state === "saving" || remove.state === "retrying"}>
              {t("entry.delete")}
            </Button>
          </>
        ) : undefined
      }
      status={
        <>
          {pendingEdit ? <p className="ml-pending-edit">{t("entry.pending", { summary: correctionText(edit.draft, entry.unit) })}</p> : null}
          <SaveStatus state={edit.state} label={t("edit.label", { name })} reason={edit.reason} onRetry={edit.retry} onDiscard={edit.discard} />
          {edit.state === "validationError" && !editing ? (
            <p className="ui-field__error">
              {edit.error}{" "}
              <button type="button" className="ui-save-status__action" onClick={edit.discard}>
                {t("add.discard")}
              </button>
            </p>
          ) : null}
          {edit.conflict ? (
            <ConflictNotice
              label={t("edit.label", { name })}
              latest={edit.conflict.latest ? correctionText(edit.conflict.latest, entry.unit) : "—"}
              mine={correctionText(edit.conflict.mine, entry.unit)}
              onUseLatest={edit.conflict.useLatest}
              onKeepMine={edit.conflict.keepMine}
            />
          ) : null}
          <SaveStatus state={remove.state === "confirming" ? "idle" : remove.state} label={t("delete.label", { name })} reason={remove.reason} onRetry={remove.retry} onDiscard={remove.discard} />
          {remove.conflict ? (
            <ConflictNotice
              label={t("delete.label", { name })}
              latest={correctionText(correctionOf(remove.conflict.current as FoodEntry), entry.unit)}
              mine={t("delete.mine")}
              onUseLatest={remove.conflict.useLatest}
              onKeepMine={remove.conflict.keepMine ?? undefined}
            />
          ) : null}
        </>
      }
    >
      {/* Why the food cannot be changed is the dialog's description, not a standing line (DESIGN.md Copy, FIX-30). */}
      <Dialog
        open={editing}
        onClose={() => setEditing(false)}
        title={t("edit.title")}
        description={t("edit.description")}
        describedOnly
        className="ml-edit-dialog"
      >
        {editing ? (
          entry.foodId ? (
            <EditBodyWithLiveFood
              key={openCount}
              foodId={entry.foodId}
              entry={edit.record}
              draft={edit.draft}
              today={today}
              busy={edit.state === "saving" || edit.state === "retrying"}
              error={edit.error}
              onSave={edit.setDraft}
              onUnchanged={() => setEditing(false)}
            />
          ) : (
            <EditBody
              key={openCount}
              entry={edit.record}
              live={null}
              draft={edit.draft}
              today={today}
              busy={edit.state === "saving" || edit.state === "retrying"}
              error={edit.error}
              onSave={edit.setDraft}
              onUnchanged={() => setEditing(false)}
            />
          )
        ) : null}
        {editing ? <SaveStatus state={edit.state} label={t("edit.label", { name })} reason={edit.reason} onRetry={edit.retry} onDiscard={edit.discard} /> : null}
      </Dialog>
      <ConfirmDialog
        open={remove.confirming}
        title={t("delete.title", { name })}
        description={t("delete.description", { summary: correctionText(saved, entry.unit), calories: calories === null ? tFoods("noData") : `${calories} kcal` })}
        confirmLabel={t("delete.confirm")}
        onConfirm={remove.confirm}
        onCancel={remove.cancel}
      />
    </ListRow>
  );
}
