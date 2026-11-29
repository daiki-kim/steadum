"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useId, useState, type ReactNode } from "react";

import { EQUIPMENT, EXERCISE_CATEGORIES, type Equipment, type ExerciseCategory } from "@/shared/exercises";
import { Button, EmptyState, Loading, SegmentedControl, TextField, Unavailable } from "@/ui";

import { filterExercises, hasFilters, hasNonLatinLetters, NO_FILTERS, type Exercise, type ExerciseFilters } from "./model";
import { useExerciseCatalog } from "./queries";

import "./exercises.css";

/** What a row does: open the exercise (catalog screen) or hand it to the caller (picker). */
export type ExerciseRowAction = { kind: "link"; href: (exercise: Exercise) => string } | { kind: "select"; onSelect: (exercise: Exercise) => void };

export type ExerciseBrowserProps = {
  filters: ExerciseFilters;
  onFiltersChange: (filters: ExerciseFilters) => void;
  action: ExerciseRowAction;
  /** Offer the "show archived" switch (the catalog screen; a picker only offers live exercises). */
  allowArchived?: boolean;
  /** Exercises already in the caller's session or template: badged "Added", or left out with `hideAdded`. */
  addedIds?: readonly string[];
  hideAdded?: boolean;
  /** The next step offered when nothing matches (e.g. a link to create an exercise). */
  emptyAction?: ReactNode;
  /** Level of the list's own heading, under the screen's or dialog's title. */
  headingLevel?: 2 | 3;
};

const ALL = "all";
/** How long the result count waits for typing to settle before it is announced. */
const ANNOUNCE_AFTER_MS = 700;

/** Badges in words, so kind and state never rest on color (spec 14). */
export function ExerciseBadges({ exercise, added = false, id }: { exercise: Exercise; added?: boolean; id?: string }) {
  const t = useTranslations("exercises");
  const badges: Array<{ key: string; text: string; tone?: string }> = [
    exercise.common ? { key: "common", text: t("badge.common") } : { key: "own", text: t("badge.own"), tone: "own" },
    ...(exercise.recordMode === "bodyweight" ? [{ key: "bodyweight", text: t("recordMode.bodyweight") }] : []),
    ...(exercise.sideMultiplier === 2 ? [{ key: "side", text: t("sideBadge") }] : []),
    ...(!exercise.common && exercise.inUse ? [{ key: "inUse", text: t("badge.inUse") }] : []),
    ...(exercise.archived ? [{ key: "archived", text: t("badge.archived"), tone: "archived" }] : []),
    ...(added ? [{ key: "added", text: t("badge.added"), tone: "added" }] : []),
  ];
  return (
    <span className="ex-badges" id={id}>
      {badges.map((badge, index) => (
        <span key={badge.key} className={["ex-badge", badge.tone && `ex-badge--${badge.tone}`].filter(Boolean).join(" ")}>
          {badge.text}
          {/* Read as separate words, not run together (e.g. "Common" and "Bodyweight"). */}
          {index < badges.length - 1 ? <span className="sr-only"> · </span> : null}
        </span>
      ))}
    </span>
  );
}

/**
 * One row. Its accessible name is the exercise name alone (what a voice user
 * says, WCAG 2.5.3); category, equipment and badges are its description.
 */
function ExerciseRow({ exercise, action, added }: { exercise: Exercise; action: ExerciseRowAction; added: boolean }) {
  const t = useTranslations("exercises");
  const id = useId();
  const nameId = `${id}-name`;
  const metaId = `${id}-meta`;
  const badgesId = `${id}-badges`;
  const body = (
    <>
      <span className="ex-row__name" id={nameId}>
        {exercise.name}
      </span>
      <span className="ex-row__meta" id={metaId}>
        {t(`category.${exercise.category}`)} · {t(`equipment.${exercise.equipment}`)}
      </span>
      <ExerciseBadges exercise={exercise} added={added} id={badgesId} />
    </>
  );
  const naming = { "aria-labelledby": nameId, "aria-describedby": `${metaId} ${badgesId}` };
  return (
    <li className="ex-row">
      {action.kind === "link" ? (
        <Link className="ex-row__target" href={action.href(exercise)} {...naming}>
          {body}
        </Link>
      ) : (
        <button type="button" className="ex-row__target" onClick={() => action.onSelect(exercise)} {...naming}>
          {body}
        </button>
      )}
    </li>
  );
}

/** A native select in the field look of `src/ui` (label always visible). */
function EquipmentSelect({ value, onChange }: { value: Equipment | null; onChange: (value: Equipment | null) => void }) {
  const t = useTranslations("exercises");
  const id = useId();
  return (
    <div className="ui-field">
      <label className="ui-field__label" htmlFor={id}>
        {t("browser.equipment")}
      </label>
      <select id={id} className="ui-field__input ex-select" value={value ?? ALL} onChange={(event) => onChange(event.target.value === ALL ? null : (event.target.value as Equipment))}>
        <option value={ALL}>{t("browser.allEquipment")}</option>
        {EQUIPMENT.map((equipment) => (
          <option key={equipment} value={equipment}>
            {t(`equipment.${equipment}`)}
          </option>
        ))}
      </select>
    </div>
  );
}

/**
 * The visible count, plus a polite announcement of it once typing has paused,
 * so a screen reader hears the result instead of a count per keystroke.
 */
function ResultCount({ count }: { count: number }) {
  const t = useTranslations("exercises");
  const [announced, setAnnounced] = useState<number | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setAnnounced(count), ANNOUNCE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [count]);
  return (
    <>
      <p className="ex-count" aria-hidden="true">
        {t("browser.count", { count })}
      </p>
      <p className="sr-only" role="status">
        {announced === null ? "" : t("browser.count", { count: announced })}
      </p>
    </>
  );
}

/**
 * The catalog's list with search and filters (spec 6.1): common and own
 * exercises, narrowed by name, category and equipment. Reused as is by
 * `ExercisePicker` (adding an exercise to a session or template). The caller
 * owns the filters, so the catalog screen can keep them in its URL.
 *
 * Below 1024px the category / equipment / archived filters fold behind a
 * "Filters" button (with the number in use) so the list starts on the first
 * screen; the search box stays open.
 *
 * Read states: loading, populated, nothing matching (with the next step),
 * unavailable (with retry).
 */
export function ExerciseBrowser({ filters, onFiltersChange, action, allowArchived = false, addedIds = [], hideAdded = false, emptyAction, headingLevel = 2 }: ExerciseBrowserProps) {
  const t = useTranslations("exercises");
  const tSearch = useTranslations("exerciseSearch");
  const catalog = useExerciseCatalog();
  const archivedId = useId();
  const listHeadingId = useId();
  const panelId = useId();
  const Heading = `h${headingLevel}` as const;
  const set = (changes: Partial<ExerciseFilters>) => onFiltersChange({ ...filters, ...changes });
  const effective = allowArchived ? filters : { ...filters, archived: false };
  const activeFilters = [filters.category, filters.equipment, allowArchived && filters.archived ? true : null].filter((value) => value !== null && value !== false).length;
  // Filters already in use (e.g. from the URL) start open, so what narrows the list is visible.
  const [open, setOpen] = useState(() => activeFilters > 0);
  const added = new Set(addedIds);

  const categoryOptions = [
    { value: ALL, label: t("browser.allCategories") },
    ...EXERCISE_CATEGORIES.map((category) => ({ value: category, label: t(`category.${category}`) })),
  ];

  let content: ReactNode;
  if (catalog.isPending) {
    content = <Loading />;
  } else if (catalog.isError) {
    content = <Unavailable description={t("browser.unavailableBody")} onRetry={() => void catalog.refetch()} />;
  } else {
    const matches = filterExercises(catalog.data, effective).filter((exercise) => !(hideAdded && added.has(exercise.id)));
    content = (
      <>
        <ResultCount count={matches.length} />
        {matches.length === 0 ? (
          <EmptyState
            headingLevel={3}
            title={t("browser.noMatchTitle")}
            description={hasNonLatinLetters(filters.query) ? tSearch("nonLatinNoMatch") : t("browser.noMatchBody")}
            action={
              <div className="ex-actions">
                {hasFilters(filters) ? (
                  <Button variant="secondary" onClick={() => onFiltersChange({ ...NO_FILTERS, archived: filters.archived })}>
                    {t("browser.clearFilters")}
                  </Button>
                ) : null}
                {emptyAction}
              </div>
            }
          />
        ) : (
          <ul className="ex-list" aria-labelledby={listHeadingId}>
            {matches.map((exercise) => (
              <ExerciseRow key={exercise.id} exercise={exercise} action={action} added={added.has(exercise.id)} />
            ))}
          </ul>
        )}
      </>
    );
  }

  return (
    <div className="ex-browser">
      <div className="ex-filters" role="search" aria-label={t("browser.filtersLabel")}>
        <TextField type="search" label={t("browser.search")} value={filters.query} onChange={(event) => set({ query: event.target.value })} />
        <Button variant="secondary" className="ex-filters__toggle" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((value) => !value)}>
          <span aria-hidden="true">{open ? "▴" : "▾"}</span>
          {activeFilters > 0 ? t("browser.filtersToggleCount", { count: activeFilters }) : t("browser.filtersToggle")}
        </Button>
        <div className="ex-filters__panel" id={panelId} data-open={open}>
          <SegmentedControl
            className="ex-categories"
            label={t("browser.category")}
            options={categoryOptions}
            value={filters.category ?? ALL}
            onChange={(value) => set({ category: value === ALL ? null : (value as ExerciseCategory) })}
          />
          <div className="ex-filters__row">
            <EquipmentSelect value={filters.equipment} onChange={(equipment) => set({ equipment })} />
            {allowArchived ? (
              <label className="ex-check" htmlFor={archivedId}>
                <input id={archivedId} type="checkbox" checked={filters.archived} onChange={(event) => set({ archived: event.target.checked })} />
                <span>{t("browser.showArchived")}</span>
              </label>
            ) : null}
          </div>
        </div>
      </div>
      <Heading className="sr-only" id={listHeadingId}>
        {t("browser.listLabel")}
      </Heading>
      {content}
    </div>
  );
}

export type ExercisePickerProps = {
  onSelect: (exercise: Exercise) => void;
  /** Exercises already added (badged "Added", or left out with `hideAdded`). */
  addedIds?: readonly string[];
  hideAdded?: boolean;
  emptyAction?: ReactNode;
  headingLevel?: 2 | 3;
};

/**
 * Search-and-choose over live (not archived) exercises, for "add exercise" in
 * sessions and templates. Filters are local to the picker. Place it inside a
 * `Dialog`; a row's button calls `onSelect`.
 */
export function ExercisePicker({ onSelect, addedIds, hideAdded, emptyAction, headingLevel = 3 }: ExercisePickerProps) {
  const [filters, setFilters] = useState<ExerciseFilters>(NO_FILTERS);
  return (
    <ExerciseBrowser
      filters={filters}
      onFiltersChange={setFilters}
      action={{ kind: "select", onSelect }}
      addedIds={addedIds}
      hideAdded={hideAdded}
      emptyAction={emptyAction}
      headingLevel={headingLevel}
    />
  );
}
