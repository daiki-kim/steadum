"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { useRefusedChanges, useSaveAction } from "@/client/use-save-field";
import type { MuscleTag } from "@/shared/exercises";
import { Button, Card, EmptyState, Loading, Unavailable, useToast } from "@/ui";
import { ConfirmDialog, ConflictNotice, PageError, SaveStatus } from "@/ui/save";

import { ExerciseBadges, ExerciseBrowser } from "./exercise-browser";
import { ExerciseForm } from "./exercise-form";
import { filtersToSearchParams, type Exercise, type ExerciseFilters } from "./model";
import { EXERCISES_KEY, exercisePath, useExercise } from "./queries";
import { CATALOG_HREF, exerciseHref, exerciseProgressHref, NEW_EXERCISE_HREF } from "./routes";

import "./exercises.css";


function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link className="ex-back" href={href}>
      <span aria-hidden="true">←</span> {children}
    </Link>
  );
}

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
  const createLink = (className: string) => (
    <Link className={`ui-button ui-button--primary ${className}`} href={NEW_EXERCISE_HREF}>
      {t("create")}
    </Link>
  );
  return (
    <div className="ex-page--floating-action">
      <div className="ex-header">
        <h1 className="ui-page-title ex-header__title">{t("title")}</h1>
        {createLink("ex-create")}
      </div>
      <Card>
        <ExerciseBrowser
          filters={filters}
          onFiltersChange={onFiltersChange}
          action={{ kind: "link", href: (exercise) => exerciseHref(exercise.id) }}
          allowArchived
          emptyAction={createLink("")}
        />
      </Card>
    </div>
  );
}

/** `/workouts/exercises/new`. */
export function NewExerciseScreen() {
  const t = useTranslations("exercises");
  return (
    <>
      <BackLink href={CATALOG_HREF}>{t("backToCatalog")}</BackLink>
      <h1 className="ui-page-title">{t("newTitle")}</h1>
      <RefusedChanges slotPrefix="exercises:create" />
      <Card>
        <ExerciseForm mode="create" />
      </Card>
    </>
  );
}

function ArchiveControls({ exercise }: { exercise: Exercise }) {
  const t = useTranslations("exercises");
  const toast = useToast();
  // The request is built when the action runs, from the version on screen then.
  const latest = useRef(exercise);
  useEffect(() => {
    latest.current = exercise;
  });
  const archive = useSaveAction({
    slot: `exercises:${exercise.id}:archive`,
    label: t("archive.label"),
    request: () => ({ method: "PATCH", path: exercisePath(exercise.id), body: { version: latest.current.version, archived: true } }),
    confirm: true,
    invalidates: [[...EXERCISES_KEY]],
    onSaved: () => toast.show(t("archive.done", { name: latest.current.name })),
  });
  const restore = useSaveAction({
    slot: `exercises:${exercise.id}:restore`,
    label: t("archive.restoreLabel"),
    request: () => ({ method: "PATCH", path: exercisePath(exercise.id), body: { version: latest.current.version, archived: false } }),
    invalidates: [[...EXERCISES_KEY]],
    onSaved: () => toast.show(t("archive.restored", { name: latest.current.name })),
  });
  // While one of them waits for a choice (conflict) or a retry, it stays the one shown.
  const pending = (action: typeof archive) => action.state !== "idle" && action.state !== "saved";
  const showRestore = pending(restore) || (!pending(archive) && exercise.archived);
  const action = showRestore ? restore : archive;
  const label = showRestore ? t("archive.restoreLabel") : t("archive.label");
  const stateText = (current: unknown) => {
    const value = current as Partial<Exercise> | undefined;
    return value?.archived ? t("archive.stateArchived") : t("archive.stateActive");
  };
  return (
    <div className="ex-archive">
      {exercise.archived ? <p className="ex-notice ex-notice__body">{t("detail.archivedNote")}</p> : null}
      <div className="ex-actions">
        <Button variant={showRestore ? "secondary" : "danger"} onClick={action.run} busy={action.state === "saving" || action.state === "retrying"}>
          {showRestore ? t("archive.restore") : t("archive.action")}
        </Button>
        <SaveStatus state={action.state} label={label} reason={action.reason} onRetry={action.retry} onDiscard={action.discard} />
      </div>
      {action.conflict ? (
        <ConflictNotice
          label={label}
          latest={stateText(action.conflict.current)}
          mine={showRestore ? t("archive.mineRestore") : t("archive.mineArchive")}
          onUseLatest={action.conflict.useLatest}
          onKeepMine={action.conflict.keepMine ?? undefined}
        />
      ) : null}
      <ConfirmDialog
        open={archive.confirming}
        title={t("archive.title", { name: exercise.name })}
        description={t("archive.description")}
        confirmLabel={t("archive.confirm")}
        onConfirm={archive.confirm}
        onCancel={archive.cancel}
      />
    </div>
  );
}

function CommonExerciseDetails({ exercise }: { exercise: Exercise }) {
  const t = useTranslations("exercises");
  const rows: Array<[string, ReactNode]> = [
    [t("form.name"), exercise.name],
    [t("form.category"), t(`category.${exercise.category}`)],
    [t("form.equipment"), t(`equipment.${exercise.equipment}`)],
    [t("form.recordMode"), t(`recordMode.${exercise.recordMode}`)],
    [t("form.sideMultiplier"), t(`side.${exercise.sideMultiplier === 2 ? "2" : "1"}`)],
    [t("form.muscleTags"), exercise.muscleTags.map((tag) => t(`muscle.${tag as MuscleTag}`)).join("、") || "—"],
  ];
  return (
    <>
      <p className="ex-notice ex-notice__body">{t("detail.commonNote")}</p>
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
 * and archivable. Read states: loading, unavailable (retry), not found (404
 * for unknown and other users' ids alike, spec 4.2).
 */
export function ExerciseDetailScreen({ id }: { id: string }) {
  const t = useTranslations("exercises");
  const tp = useTranslations("workoutProgress");
  const query = useExercise(id);
  let body: ReactNode;
  if (query.isPending) {
    body = <Loading />;
  } else if (query.isError) {
    body = <Unavailable description={t("detail.unavailableBody")} onRetry={() => void query.refetch()} />;
  } else if (query.data === null) {
    body = (
      <EmptyState
        title={t("detail.notFoundTitle")}
        description={t("detail.notFoundBody")}
        action={
          <Link className="ui-button ui-button--secondary" href={CATALOG_HREF}>
            {t("backToCatalog")}
          </Link>
        }
      />
    );
  } else {
    const exercise = query.data;
    body = (
      <>
        <div className="ex-header">
          <div>
            <h1 className="ui-page-title ex-header__title">{exercise.name}</h1>
            <ExerciseBadges exercise={exercise} />
          </div>
          <Link className="ui-button ui-button--secondary" href={exerciseProgressHref(exercise.id)}>
            {tp("progressLink")}
          </Link>
        </div>
        <RefusedChanges slotPrefix={`exercises:${exercise.id}:`} />
        <div className="ex-stack">
          {/* Archive sits above the long form so it is reachable without scrolling past every muscle tag. */}
          {exercise.common ? null : (
            <Card title={t("archive.heading")} region headingLevel={2}>
              <ArchiveControls exercise={exercise} />
            </Card>
          )}
          <Card title={exercise.common ? t("detailTitle") : t("editTitle")} region>
            {exercise.common ? <CommonExerciseDetails exercise={exercise} /> : <ExerciseForm mode="edit" exercise={exercise} />}
          </Card>
        </div>
      </>
    );
  }
  return (
    <>
      <BackLink href={CATALOG_HREF}>{t("backToCatalog")}</BackLink>
      {query.isPending || query.isError || query.data === null ? <h1 className="ui-page-title">{t("detailTitle")}</h1> : null}
      {body}
    </>
  );
}
