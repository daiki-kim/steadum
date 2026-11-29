"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { ExercisePicker, useExerciseCatalog } from "@/features/exercises";
import { Button, Dialog } from "@/ui";

import { exerciseFromCatalog, exerciseIdsOf, moveExercise, removeExercise, type TemplateExercise } from "./model";

import "./templates.css";

export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link className="tp-back" href={href}>
      <span aria-hidden="true">←</span> {children}
    </Link>
  );
}

export function ArchivedBadge() {
  const t = useTranslations("templates");
  return (
    <span className="tp-badges">
      <span className="tp-badge tp-badge--archived">{t("archivedBadge")}</span>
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
 */
export function ExerciseItems({ exercises, onChange }: { exercises: readonly TemplateExercise[]; onChange: (next: TemplateExercise[]) => void }) {
  const t = useTranslations("templates");
  if (exercises.length === 0) return <p className="tp-hint">{t("exercises.empty")}</p>;
  return (
    <ol className="tp-items" aria-label={t("exercises.label")}>
      {exercises.map((exercise, index) => {
        const name = exercise.name;
        const move = (delta: -1 | 1) => {
          const next = moveExercise(exercises, index, delta);
          if (next) onChange(next);
        };
        return (
          <li key={exercise.exerciseId} className="tp-item">
            <span className="tp-item__index" aria-hidden="true">
              {index + 1}
            </span>
            <div className="tp-item__body">
              <span className="tp-item__name">{name}</span>
              {exercise.archived ? (
                <>
                  <ArchivedBadge />
                  <span className="tp-hint">{t("exercises.archivedHint")}</span>
                </>
              ) : null}
            </div>
            <div className="tp-item__actions">
              <Button variant="ghost" aria-label={t("exercises.moveUp", { name })} disabled={index === 0} onClick={() => move(-1)}>
                <span aria-hidden="true">↑</span>
              </Button>
              <Button variant="ghost" aria-label={t("exercises.moveDown", { name })} disabled={index === exercises.length - 1} onClick={() => move(1)}>
                <span aria-hidden="true">↓</span>
              </Button>
              <Button variant="ghost" aria-label={t("exercises.removeLabel", { name })} onClick={() => onChange(removeExercise(exercises, exercise.exerciseId))}>
                {t("exercises.remove")}
              </Button>
            </div>
          </li>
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
