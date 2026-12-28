"use client";

import { useTranslations } from "next-intl";

import { ExercisePicker, useExerciseCatalog } from "@/features/exercises";
import { Badge, Button, Dialog, ListItem, Notice, type ListPresence } from "@/ui";

import { exerciseFromCatalog, exerciseIdsOf, moveExercise, removeExercise, type TemplateExercise } from "./model";

import "./templates.css";

export function ArchivedBadge() {
  const t = useTranslations("templates");
  return (
    <span className="ui-badges">
      <Badge tone="archived">{t("archivedBadge")}</Badge>
    </span>
  );
}

/** The exercises' names in order, for a list row or a conflict summary. */
export function useExerciseNames() {
  const t = useTranslations("templates");
  return (list: readonly TemplateExercise[]) => (list.length === 0 ? t("exercises.none") : list.map((exercise) => exercise.name).join(" · "));
}

/**
 * The template's exercises in order with ↑ / ↓ / Remove per row. Every button
 * hands the whole new list to `onChange` (the API replaces the list, B-011).
 * Moves use buttons rather than drag (keyboard and one-handed use, spec 14).
 * `presence` (over `exercises`, held by the form) marks the ones the user adds or removes (DESIGN.md Motion).
 */
export function ExerciseItems({
  exercises,
  presence,
  onChange,
}: {
  exercises: readonly TemplateExercise[];
  presence: ListPresence<TemplateExercise>;
  onChange: (next: TemplateExercise[]) => void;
}) {
  const t = useTranslations("templates");
  if (presence.rows.length === 0) return <Notice plain>{t("exercises.empty")}</Notice>;
  return (
    <ol className="tp-items" aria-label={t("exercises.label")}>
      {presence.rows.map(({ key, item: exercise, index: place, entered, leaving }) => {
        const name = exercise.name;
        // A removed one still leaving is no longer in the list: its buttons do nothing, and its number is the place it had (`place`).
        const index = exercises.indexOf(exercise);
        const move = (delta: -1 | 1) => {
          const next = moveExercise(exercises, index, delta);
          if (next) onChange(next);
        };
        return (
          <ListItem key={key} className="tp-item" entered={entered} leaving={leaving}>
            <span className="tp-item__index" aria-hidden="true">
              {place + 1}
            </span>
            <div className="tp-item__body">
              <span className="tp-item__name">{name}</span>
              {exercise.archived ? (
                <>
                  <ArchivedBadge />
                  <Notice plain>{t("exercises.archivedHint")}</Notice>
                </>
              ) : null}
            </div>
            <div className="tp-item__actions">
              <Button variant="ghost" aria-label={t("exercises.moveUp", { name })} disabled={index <= 0} onClick={() => move(-1)}>
                <span aria-hidden="true">↑</span>
              </Button>
              <Button variant="ghost" aria-label={t("exercises.moveDown", { name })} disabled={index === -1 || index === exercises.length - 1} onClick={() => move(1)}>
                <span aria-hidden="true">↓</span>
              </Button>
              <Button
                variant="ghost"
                aria-label={t("exercises.removeLabel", { name })}
                disabled={index === -1}
                onClick={() => {
                  presence.markRemoved(exercise.exerciseId);
                  onChange(removeExercise(exercises, exercise.exerciseId));
                }}
              >
                {t("exercises.remove")}
              </Button>
            </div>
          </ListItem>
        );
      })}
    </ol>
  );
}

/**
 * "Add exercise": B-010U's `ExercisePicker` (live exercises only) in a dialog,
 * leaving out the exercises already in the list (a template holds each once).
 * The catalog is read as soon as the screen mounts, so exercises can be
 * added while offline and saved after reconnecting.
 */
export function AddExerciseDialog({ open, exercises, onClose, onPick }: { open: boolean; exercises: readonly TemplateExercise[]; onClose: () => void; onPick: (exercise: TemplateExercise) => void }) {
  const t = useTranslations("templates");
  // Read the catalog with the screen, not when the dialog opens: the picker then works offline too.
  useExerciseCatalog();
  return (
    <Dialog open={open} onClose={onClose} title={t("exercises.pickTitle")} description={t("exercises.pickDescription")} className="tp-dialog">
      {open ? <ExercisePicker addedIds={exerciseIdsOf(exercises)} hideAdded onSelect={(exercise) => onPick(exerciseFromCatalog(exercise))} /> : null}
    </Dialog>
  );
}
