"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import { useRefusedChanges } from "@/client/use-save-field";
import type { MuscleTag } from "@/shared/exercises";
import { ArchiveSection, Card, FloatingAction, Notice, Page, ResourceView } from "@/ui";
import { PageError } from "@/ui/save";

import { ExerciseBadges, ExerciseBrowser } from "./exercise-browser";
import { ExerciseForm } from "./exercise-form";
import { filtersToSearchParams, type Exercise, type ExerciseFilters } from "./model";
import { EXERCISES_KEY, exercisePath, useExercise } from "./queries";
import { CATALOG_HREF, exerciseHref, exerciseProgressHref, NEW_EXERCISE_HREF } from "./routes";

import "./exercises.css";

/** Changes of this screen the server refused for a reason no input can show (404, 403...), once at the top (spec 13). */
function RefusedChanges({ slotPrefix }: { slotPrefix: string }) {
  const refused = useRefusedChanges(slotPrefix);
  return (
    <>
      {refused.map((change) => (
        <PageError key={change.slot} kind={change.kind} onDismiss={change.discard} />
      ))}
    </>
  );
}

/**
 * `/workouts/exercises`: the catalog with search and filters. The filters live
 * in the URL query (`?q=&category=&equipment=&archived=1`), so a reload keeps
 * them. They are written with `history.replaceState`: typing must not add a
 * history entry per key or re-render the server page.
 */
export function ExerciseCatalogScreen({ initialFilters }: { initialFilters: ExerciseFilters }) {
  const t = useTranslations("exercises");
  const [filters, setFilters] = useState(initialFilters);
  const onFiltersChange = (next: ExerciseFilters) => {
    setFilters(next);
    const query = filtersToSearchParams(next).toString();
    window.history.replaceState(window.history.state, "", query ? `${CATALOG_HREF}?${query}` : CATALOG_HREF);
  };
  return (
    <Page title={t("title")} primary={<FloatingAction href={NEW_EXERCISE_HREF}>{t("create")}</FloatingAction>}>
      <Card>
        <ExerciseBrowser
          filters={filters}
          onFiltersChange={onFiltersChange}
          action={{ kind: "link", href: (exercise) => exerciseHref(exercise.id) }}
          allowArchived
          emptyAction={
            // The primary create is already on screen (the floating action): this one is secondary (UI-3).
            <Link className="ui-button ui-button--secondary" href={NEW_EXERCISE_HREF}>
              {t("create")}
            </Link>
          }
        />
      </Card>
    </Page>
  );
}

/** `/workouts/exercises/new`. */
export function NewExerciseScreen() {
  const t = useTranslations("exercises");
  return (
    <Page layout="form" back={{ href: CATALOG_HREF, label: t("backToCatalog") }} title={t("newTitle")} notices={<RefusedChanges slotPrefix="exercises:create" />}>
      <Card>
        <ExerciseForm mode="create" />
      </Card>
    </Page>
  );
}

function ExerciseArchive({ exercise }: { exercise: Exercise }) {
  const t = useTranslations("exercises");
  return (
    <ArchiveSection
      item={exercise}
      slot={`exercises:${exercise.id}`}
      path={exercisePath(exercise.id)}
      invalidates={[[...EXERCISES_KEY]]}
      label={t("archive.label")}
      restoreLabel={t("archive.restoreLabel")}
      description={t("archive.description")}
      archivedNote={t("archive.archivedNote")}
    />
  );
}

function CommonExerciseDetails({ exercise }: { exercise: Exercise }) {
  const t = useTranslations("exercises");
  const rows: Array<[string, ReactNode]> = [
    [t("form.name"), exercise.name],
    [t("form.category"), t(`category.${exercise.category}`)],
    [t("form.equipment"), t(`equipment.${exercise.equipment}`)],
    [t("form.recordMode"), t(`recordMode.${exercise.recordMode}`)],
    // Cardio has no sides (WK-3): no side multiplier row.
    ...(exercise.recordMode === "cardio" ? [] : ([[t("form.sideMultiplier"), t(`side.${exercise.sideMultiplier === 2 ? "2" : "1"}`)]] as Array<[string, ReactNode]>)),
    [t("form.muscleTags"), exercise.muscleTags.map((tag) => t(`muscle.${tag as MuscleTag}`)).join("、") || "—"],
  ];
  return (
    <>
      <Notice>{t("detail.commonNote")}</Notice>
      <dl className="ex-details">
        {rows.map(([term, value]) => (
          <div key={term}>
            <dt>{term}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

/**
 * `/workouts/exercises/[id]`: a common exercise read-only, an own one editable
 * and archivable (the archive card last). Read states come from
 * `ResourceView`: loading, unavailable (retry), not found (404 for unknown
 * and other users' ids alike, spec 4.2).
 */
export function ExerciseDetailScreen({ id }: { id: string }) {
  const t = useTranslations("exercises");
  const tp = useTranslations("workoutProgress");
  const query = useExercise(id);
  const exercise = query.data ?? null;
  return (
    <Page
      layout="form"
      back={{ href: CATALOG_HREF, label: t("backToCatalog") }}
      title={exercise ? exercise.name : t("detailTitle")}
      meta={exercise ? <ExerciseBadges exercise={exercise} /> : null}
      secondary={
        // A cardio exercise has no progress chart yet (WK-5).
        exercise && exercise.recordMode !== "cardio" ? (
          <Link className="ui-button ui-button--secondary" href={exerciseProgressHref(exercise.id)}>
            {tp("progressLink")}
          </Link>
        ) : null
      }
      notices={<RefusedChanges slotPrefix={`exercises:${id}:`} />}
    >
      <ResourceView query={query} notFound={{ title: t("detail.notFoundTitle"), backHref: CATALOG_HREF, backLabel: t("backToCatalog") }}>
        {(exercise) => (
          <>
            <Card title={exercise.common ? t("detailTitle") : t("editTitle")} region>
              {exercise.common ? <CommonExerciseDetails exercise={exercise} /> : <ExerciseForm mode="edit" exercise={exercise} />}
            </Card>
            {exercise.common ? null : <ExerciseArchive exercise={exercise} />}
          </>
        )}
      </ResourceView>
    </Page>
  );
}
