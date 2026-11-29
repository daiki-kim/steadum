"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useSyncExternalStore, type FormEvent } from "react";

import { useMutationQueue } from "@/client/provider";
import { useSaveAction, useSaveField } from "@/client/use-save-field";
import { SERVINGS_PER_FOOD_MAX } from "@/shared/foods";
import { Button, useToast } from "@/ui";
import { ConfirmDialog, SaveStatus } from "@/ui/save";

import { EMPTY_SERVING, moveId, servingBody, servingLabel, validateServing, type Food, type FoodServing, type ServingDraft } from "./model";
import { ServingInputs } from "./food-form";
import { FOODS_KEY, foodDetailKey, foodPath } from "./queries";

import "./foods.css";

type NewServing = Omit<ServingDraft, "key">;

/**
 * Whether an add or delete of this food's candidates may still reach the
 * server (queued, sending, or failed and waiting to be resent). A reorder
 * sends every current id, so it would be refused (409) once such a change
 * lands; the move buttons wait for them instead.
 */
function useUnsettledCandidateChanges(foodId: string): boolean {
  const queue = useMutationQueue();
  const prefix = `foods:${foodId}:servings:`;
  return useSyncExternalStore(
    queue.subscribe,
    () => queue.snapshot().jobs.some((job) => job.slot.startsWith(prefix) && !job.slot.endsWith(":order") && (job.status === "queued" || job.status === "sending" || job.status === "failed")),
    () => false,
  );
}

/** A refused candidate change (404: deleted elsewhere, 409: changed elsewhere): re-read the food so the list is the latest. */
function useReloadWhenRefused(refused: boolean) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (refused) void queryClient.invalidateQueries({ queryKey: [...FOODS_KEY] });
  }, [refused, queryClient]);
}

/** Every candidate change answers the whole food: show it at once, then refresh the lists. */
function useAcceptFood() {
  const queryClient = useQueryClient();
  return (data: unknown) => {
    const food = data as Food;
    queryClient.setQueryData(foodDetailKey(food.id), food);
  };
}

function ServingRow({ food, serving, index, onMove, moving }: { food: Food; serving: FoodServing; index: number; onMove: (id: string, delta: -1 | 1) => void; moving: boolean }) {
  const t = useTranslations("foods");
  const locale = useLocale();
  const toast = useToast();
  const accept = useAcceptFood();
  const label = servingLabel(serving, locale);
  const unit = t(`unit.${food.baseUnit}`);
  const remove = useSaveAction({
    slot: `foods:${food.id}:servings:${serving.id}:delete`,
    label: t("servings.removeLabel", { label }),
    request: { method: "DELETE", path: `${foodPath(food.id)}/servings/${encodeURIComponent(serving.id)}` },
    confirm: true,
    invalidates: [[...FOODS_KEY]],
    onSaved: (data) => {
      accept(data);
      toast.show(t("servings.deleted", { label }));
    },
  });
  // A refusal (e.g. already deleted elsewhere) is reported once at the top of the screen; the list is re-read.
  useReloadWhenRefused(remove.pageError !== null);
  return (
    <li className="fd-serving">
      <div className="fd-serving__body">
        <span className="fd-serving__label">{label}</span>
        <span className="fd-row__meta">
          {serving.quantity} {unit} · {t(`servingKind.${serving.kind}`)}
        </span>
      </div>
      <div className="fd-actions">
        <Button variant="ghost" aria-label={t("servings.moveUp", { label })} disabled={index === 0 || moving} onClick={() => onMove(serving.id, -1)}>
          <span aria-hidden="true">↑</span>
        </Button>
        <Button variant="ghost" aria-label={t("servings.moveDown", { label })} disabled={index === food.servings.length - 1 || moving} onClick={() => onMove(serving.id, 1)}>
          <span aria-hidden="true">↓</span>
        </Button>
        <Button variant="ghost" aria-label={t("servings.removeLabel", { label })} busy={remove.state === "saving" || remove.state === "retrying"} onClick={remove.run}>
          {t("servings.remove")}
        </Button>
      </div>
      {remove.state !== "idle" && remove.state !== "saved" && remove.pageError === null ? (
        <SaveStatus state={remove.state} label={t("servings.removeLabel", { label })} reason={remove.reason} onRetry={remove.retry} onDiscard={remove.discard} />
      ) : null}
      <ConfirmDialog
        open={remove.confirming}
        title={t("servings.deleteTitle", { label })}
        description={t("servings.deleteBody")}
        confirmLabel={t("servings.deleteConfirm")}
        onConfirm={remove.confirm}
        onCancel={remove.cancel}
      />
    </li>
  );
}

/**
 * The conversion candidates of an own food (spec 7.3), changed one by one
 * through the save queue: add (`POST …/servings`), move up/down (`PUT
 * …/servings/order` with every id), delete with confirmation (`DELETE
 * …/servings/<id>`). Each answer is the whole food, shown at once. When the
 * candidates changed elsewhere, a reorder is refused (409 `servings_changed`):
 * the food is re-read and the screen's page error says why.
 */
export function ServingsEditor({ food }: { food: Food }) {
  const t = useTranslations("foods");
  const accept = useAcceptFood();
  const unit = t(`unit.${food.baseUnit}`);
  const full = food.servings.length >= SERVINGS_PER_FOOD_MAX;

  // The order to send is set right before `run`, which builds the request synchronously.
  const nextOrder = useRef<string[]>([]);
  const order = useSaveAction({
    slot: `foods:${food.id}:servings:order`,
    label: t("servings.orderLabel"),
    request: () => ({ method: "PUT", path: `${foodPath(food.id)}/servings/order`, body: { servingIds: nextOrder.current } }),
    invalidates: [[...FOODS_KEY]],
    onSaved: accept,
  });
  const waiting = useUnsettledCandidateChanges(food.id);
  const moving = order.state === "saving" || order.state === "retrying" || waiting;
  const onMove = (id: string, delta: -1 | 1) => {
    const ids = moveId(
      food.servings.map((serving) => serving.id),
      id,
      delta,
    );
    if (!ids) return;
    nextOrder.current = ids;
    order.run();
  };
  // Refused because the candidates changed meanwhile: show the latest list (the page error says why).
  useReloadWhenRefused(order.pageError !== null);

  const add = useSaveField<NewServing>({
    slot: `foods:${food.id}:servings:add`,
    label: t("servings.addLabel"),
    value: EMPTY_SERVING,
    validate: (draft) => (Object.keys(validateServing({ ...draft, key: "" })).length > 0 ? t("form.errors.server") : null),
    toRequest: (draft) => ({ method: "POST", path: `${foodPath(food.id)}/servings`, body: servingBody({ ...draft, key: "" }) }),
    invalidates: [[...FOODS_KEY]],
    clearOnSaved: true,
    onSaved: accept,
  });
  const addErrors = add.error !== null && !add.fieldErrors ? validateServing({ ...add.draft, key: "" }) : undefined;
  const onAdd = (event: FormEvent) => {
    event.preventDefault();
    add.submit();
  };

  return (
    <div className="fd-servings">
      {food.servings.length === 0 ? (
        <p className="fd-notice__body">{t("servings.none")}</p>
      ) : (
        <ol className="fd-serving-list" aria-label={t("servings.title")}>
          {food.servings.map((serving, index) => (
            <ServingRow key={serving.id} food={food} serving={serving} index={index} onMove={onMove} moving={moving} />
          ))}
        </ol>
      )}
      {waiting && food.servings.length > 1 ? <p className="ui-field__hint">{t("servings.waitPending")}</p> : null}
      {order.state !== "idle" && order.pageError === null ? <SaveStatus state={order.state} label={t("servings.orderLabel")} reason={order.reason} onRetry={order.retry} onDiscard={order.discard} /> : null}

      <form className="fd-form fd-serving-add" onSubmit={onAdd} noValidate aria-label={t("servings.addLabel")}>
        <h3 className="fd-subtitle">{t("servings.addLabel")}</h3>
        {full ? (
          <p className="fd-notice fd-notice__body">{t("servings.limit", { max: SERVINGS_PER_FOOD_MAX })}</p>
        ) : (
          <>
            <ServingInputs value={add.draft} unit={unit} errors={addErrors} onChange={add.setDraft} />
            <div className="fd-form__actions">
              <Button type="submit" variant="secondary" busy={add.state === "saving" || add.state === "retrying"}>
                <span aria-hidden="true">+</span> {t("servings.add")}
              </Button>
              <SaveStatus state={add.state} label={t("servings.addLabel")} reason={add.reason} onRetry={add.retry} onDiscard={add.discard} />
              {add.error !== null && (add.fieldErrors || Object.keys(addErrors ?? {}).length === 0) ? <p className="ui-field__error">{add.fieldErrors ? t("form.errors.server") : add.error}</p> : null}
            </div>
          </>
        )}
      </form>
    </div>
  );
}
