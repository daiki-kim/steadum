"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, type FormEvent } from "react";

import { useSaveField } from "@/client/use-save-field";
import { EQUIPMENT, EXERCISE_CATEGORIES, RECORD_MODES, type MuscleTag, type RecordMode } from "@/shared/exercises";
import { Button, FormSubmitBar, Notice, SegmentedControl, TextField, useToast } from "@/ui";
import { ConflictNotice, SaveStatus } from "@/ui/save";

import { MUSCLE_TAG_GROUPS } from "./labels";
import { draftFromExercise, EMPTY_DRAFT, toCreateBody, toUpdateBody, validateDraft, withCategory, withRecordMode, type Exercise, type ExerciseDraft } from "./model";
import { EXERCISES_API, EXERCISES_KEY, exercisePath } from "./queries";
import { exerciseHref } from "./routes";

import "./exercises.css";

export type ExerciseFormProps = { mode: "create" } | { mode: "edit"; exercise: Exercise };

/** Form fields the API reports in 422 `fields` and the form shows next to an input. */
const FIELD_KEYS = ["name", "category", "equipment", "muscleTags", "recordMode", "sideMultiplier"] as const;
type FieldKey = (typeof FIELD_KEYS)[number];

/** The select of a required vocabulary value, starting on an explicit "choose" option. */
function VocabularySelect<T extends string>({
  label,
  value,
  values,
  labelOf,
  error,
  onChange,
}: {
  label: string;
  value: T | "";
  values: readonly T[];
  labelOf: (value: T) => string;
  error?: string;
  onChange: (value: T | "") => void;
}) {
  const t = useTranslations("exercises.form");
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="ui-field">
      <label className="ui-field__label" htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        className="ui-field__input ex-select"
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(event) => onChange(event.target.value as T | "")}
      >
        <option value="">{t("choose")}</option>
        {values.map((option) => (
          <option key={option} value={option}>
            {labelOf(option)}
          </option>
        ))}
      </select>
      {error ? (
        <p className="ui-field__error" id={errorId}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

function MuscleTagPicker({ value, onChange }: { value: readonly MuscleTag[]; onChange: (tags: MuscleTag[]) => void }) {
  const t = useTranslations("exercises");
  const toggle = (tag: MuscleTag, checked: boolean) => onChange(checked ? [...value, tag] : value.filter((current) => current !== tag));
  return (
    <fieldset className="ex-fieldset">
      <legend className="ui-field__label">{t("form.muscleTags")}</legend>
      {MUSCLE_TAG_GROUPS.map((group) => (
        <div key={group.region} className="ex-tag-group" role="group" aria-label={t(`category.${group.region}`)}>
          <span className="ex-tag-group__title" aria-hidden="true">
            {t(`category.${group.region}`)}
          </span>
          <div className="ex-tags">
            {group.tags.map((tag) => {
              const checked = value.includes(tag);
              return (
                <label key={tag} className={`ex-tag${checked ? " is-checked" : ""}`}>
                  <input type="checkbox" className="ex-tag__input" checked={checked} onChange={(event) => toggle(tag, event.target.checked)} />
                  <span className="ex-tag__mark" aria-hidden="true">
                    {checked ? "✓" : "+"}
                  </span>
                  {t(`muscle.${tag}`)}
                </label>
              );
            })}
          </div>
        </div>
      ))}
    </fieldset>
  );
}

/**
 * Create or edit an own exercise (spec 6.1) through the save queue
 * (src/client): the whole form is one slot, sent on submit. All nine save
 * states show in `SaveStatus` next to the submit button; field errors (local
 * or the API's 422) sit under their inputs; a 409 offers latest vs mine.
 *
 * An exercise in use (recorded in a session) keeps its record mode and side
 * multiplier: those inputs are disabled with the reason beside them, show the
 * stored values, and the request always carries the stored values.
 */
export function ExerciseForm(props: ExerciseFormProps) {
  const t = useTranslations("exercises");
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const inUseId = useId();
  const exercise = props.mode === "edit" ? props.exercise : null;
  const label = exercise ? t("form.editLabel", { name: exercise.name }) : t("form.createLabel");

  const field = useSaveField<ExerciseDraft, Exercise | null>({
    slot: exercise ? `exercises:${exercise.id}:edit` : "exercises:create",
    label,
    value: exercise ? draftFromExercise(exercise) : EMPTY_DRAFT,
    // The version is that of the exercise the draft was started from (FIX-1); the
    // in-use lock and its stored values stay the latest read (they never unlock).
    record: exercise,
    recordOf: exercise ? (representation) => representation as Exercise : undefined,
    validate: (draft) => (Object.keys(validateDraft(draft)).length > 0 ? t("form.errors.server") : null),
    toRequest: (draft, base) =>
      exercise && base
        ? { method: "PATCH", path: exercisePath(exercise.id), body: toUpdateBody(draft, { ...exercise, version: base.version }) }
        : { method: "POST", path: EXERCISES_API, body: toCreateBody(draft) },
    fromCurrent: (current) => draftFromExercise(current as Exercise),
    invalidates: [[...EXERCISES_KEY]],
    clearOnSaved: !exercise,
    onSaved: exercise
      ? undefined
      : (data) => {
          const created = data as Exercise;
          toast.show(t("created", { name: created.name }));
          // The created id becomes the screen's subject (lessons: never keep editing a "new" record).
          router.push(exerciseHref(created.id));
        },
  });

  const draft = field.draft;
  const set = (changes: Partial<ExerciseDraft>) => field.setDraft({ ...draft, ...changes });
  const inUse = exercise?.inUse ?? false;
  const recordMode: RecordMode = inUse && exercise ? exercise.recordMode : draft.recordMode;
  // The record-mode options scroll sideways when narrow (exercises.css): keep the checked one fully in view,
  // also when the category picked it. Only the track scrolls, never the page.
  const recordModesRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const checked = recordModesRef.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]');
    const track = checked?.parentElement;
    if (!checked || !track) return;
    const left = checked.offsetLeft - track.offsetLeft;
    if (left < track.scrollLeft) track.scrollLeft = left;
    else if (left + checked.offsetWidth > track.scrollLeft + track.clientWidth) track.scrollLeft = left + checked.offsetWidth - track.clientWidth;
  }, [recordMode]);
  const side = inUse && exercise ? (String(exercise.sideMultiplier) as "1" | "2") : draft.sideMultiplier;

  // The API refused a record-mode or side-multiplier change: the exercise was
  // recorded after the form was read. Re-read it so the inputs lock.
  const serverFields = field.fieldErrors;
  const refusedAsInUse = serverFields !== undefined && ("recordMode" in serverFields || "sideMultiplier" in serverFields);
  useEffect(() => {
    if (refusedAsInUse && !inUse) void queryClient.invalidateQueries({ queryKey: [...EXERCISES_KEY] });
  }, [refusedAsInUse, inUse, queryClient]);

  // Once locked, put the stored record mode and side multiplier back into the
  // draft. The refused change then differs from the draft, so pressing save
  // again sends the rest of the edit without retyping anything (a draft equal
  // to the refused one would not be resent).
  const storedMode = exercise?.recordMode;
  const storedSide = exercise ? (String(exercise.sideMultiplier) as "1" | "2") : undefined;
  const { setDraft } = field;
  useEffect(() => {
    if (!inUse || storedMode === undefined || storedSide === undefined) return;
    if (draft.recordMode === storedMode && draft.sideMultiplier === storedSide) return;
    setDraft({ ...draft, recordMode: storedMode, sideMultiplier: storedSide });
  }, [inUse, storedMode, storedSide, draft, setDraft]);

  // Errors under each input: the local check after a refused submit, or the API's 422.
  const errors: Partial<Record<FieldKey, string>> = {};
  if (serverFields) {
    for (const key of FIELD_KEYS) {
      if (key in serverFields) errors[key] = key === "recordMode" || key === "sideMultiplier" ? t("form.errors.inUse") : t("form.errors.server");
    }
  } else if (field.error !== null) {
    for (const [key, message] of Object.entries(validateDraft(draft))) errors[key as FieldKey] = t(`form.errors.${message}`);
  }
  // A refusal no input can show (unknown keys, or a 422 without fields) is reported by the submit button.
  const generalError =
    field.error !== null && (serverFields ? Object.keys(serverFields).some((key) => !(FIELD_KEYS as readonly string[]).includes(key)) : Object.keys(errors).length === 0);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    field.submit();
  };

  const summary = (value: ExerciseDraft) =>
    t("form.summary", {
      name: value.name.trim(),
      category: value.category ? t(`category.${value.category}`) : "—",
      equipment: value.equipment ? t(`equipment.${value.equipment}`) : "—",
      recordMode: t(`recordMode.${value.recordMode}`),
      side: value.sideMultiplier,
    });

  return (
    <form className="ex-form" onSubmit={onSubmit} noValidate aria-label={label}>
      <TextField label={t("form.name")} hint={t("form.nameHint")} value={draft.name} error={errors.name} autoComplete="off" onChange={(event) => set({ name: event.target.value })} />
      <div className="ex-form__pair">
        <VocabularySelect
          label={t("form.category")}
          value={draft.category}
          values={EXERCISE_CATEGORIES}
          labelOf={(value) => t(`category.${value}`)}
          error={errors.category}
          onChange={(category) => field.setDraft(withCategory(draft, category, inUse))}
        />
        <VocabularySelect
          label={t("form.equipment")}
          value={draft.equipment}
          values={EQUIPMENT}
          labelOf={(value) => t(`equipment.${value}`)}
          error={errors.equipment}
          onChange={(equipment) => set({ equipment })}
        />
      </div>

      <fieldset className="ex-fieldset ex-fixed" disabled={inUse} aria-describedby={inUse ? inUseId : undefined}>
        {inUse ? (
          <Notice id={inUseId} title={t("form.inUseTitle")}>
            {t("form.inUseBody")}
          </Notice>
        ) : null}
        <div ref={recordModesRef}>
          <SegmentedControl
            className="ex-record-modes"
            label={t("form.recordMode")}
            options={RECORD_MODES.map((mode) => ({ value: mode, label: t(`recordMode.${mode}`) }))}
            value={recordMode}
            onChange={(value) => field.setDraft(withRecordMode(draft, value))}
          />
          <p className="ui-field__hint">{t(`recordModeHint.${recordMode}`)}</p>
          {errors.recordMode ? <p className="ui-field__error">{errors.recordMode}</p> : null}
        </div>
        {/* Cardio has no sides (WK-3): no side input, and one side is sent. */}
        {recordMode === "cardio" ? null : (
          <div>
            <SegmentedControl
              label={t("form.sideMultiplier")}
              options={(["1", "2"] as const).map((value) => ({ value, label: t(`side.${value}`) }))}
              value={side}
              onChange={(value) => set({ sideMultiplier: value })}
            />
            <p className="ui-field__hint">{t("sideHint")}</p>
            {errors.sideMultiplier ? <p className="ui-field__error">{errors.sideMultiplier}</p> : null}
          </div>
        )}
      </fieldset>

      <MuscleTagPicker value={draft.muscleTags} onChange={(muscleTags) => set({ muscleTags })} />
      {errors.muscleTags ? <p className="ui-field__error">{errors.muscleTags}</p> : null}

      {field.conflict ? (
        <ConflictNotice
          label={label}
          latest={field.conflict.latest ? summary(field.conflict.latest) : "—"}
          mine={summary(field.conflict.mine)}
          onUseLatest={field.conflict.useLatest}
          onKeepMine={field.conflict.keepMine}
        />
      ) : null}

      {/* The full state (reason, retry, discard) and form-wide errors stay in the form's flow. */}
      <div className="ex-form__feedback">
        <SaveStatus state={field.state} label={label} reason={field.reason} onRetry={field.retry} onDiscard={field.discard} />
        {generalError ? <p className="ui-field__error">{t("form.errors.server")}</p> : null}
      </div>
      {/* Sticky on a phone: only the button and a one-line state (the announced one is above),
          so the bar stays short and never hides the control that has focus (WCAG 2.4.11). */}
      <FormSubmitBar state={field.state}>
        <Button type="submit" busy={field.state === "saving" || field.state === "retrying"}>
          {exercise ? t("form.save") : t("form.create")}
        </Button>
      </FormSubmitBar>
    </form>
  );
}
