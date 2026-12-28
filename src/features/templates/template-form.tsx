"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { useSaveField } from "@/client/use-save-field";
import { Button, FormSubmitBar, Notice, PageNotices, TextField, useListPresence, useToast } from "@/ui";
import { ConflictNotice, PageError, SaveStatus } from "@/ui/save";

import {
  addExercise,
  draftFromTemplate,
  EMPTY_DRAFT,
  exercisesChanged,
  templatePath,
  TEMPLATE_EXERCISES_MAX,
  TEMPLATE_NAME_MAX,
  TEMPLATE_NOTE_MAX,
  TEMPLATES_API,
  toCreateBody,
  toUpdateBody,
  validateDraft,
  type Template,
  type TemplateDraft,
  type TemplateExercise,
} from "./model";
import { AddExerciseDialog, ExerciseItems, useExerciseNames } from "./parts";
import { templateDetailKey, TEMPLATES_KEY } from "./queries";
import { templateHref } from "./routes";

import "./templates.css";

export type TemplateFormProps = { mode: "create" } | { mode: "edit"; template: Template };

const exerciseKey = (exercise: TemplateExercise) => exercise.exerciseId;

/**
 * Create or edit a template (spec 6.3): name, optional note and exercises in
 * order, sent on submit as one slot of the save queue (src/client), like
 * every definition (DESIGN.md "Create and edit"). Exercises are chosen with
 * B-010U's `ExercisePicker`. Once created, the screen moves to the new
 * template (its id becomes the subject, lessons). An edit carries the
 * template's version; a 409 offers latest vs mine. Input not yet saved stays
 * on the page only: leaving drops it, a saved but unsent change stays queued.
 */
export function TemplateForm(props: TemplateFormProps) {
  const t = useTranslations("templates");
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const names = useExerciseNames();
  const template = props.mode === "edit" ? props.template : null;
  const label = template ? t("form.editLabel", { name: template.name }) : t("form.createLabel");
  const [picking, setPicking] = useState(false);
  // The template the draft was started from: an edit is sent on its version and compared with its
  // exercises, so a newer template read meanwhile (reconnect, retry, archive) is a conflict, never
  // silently overwritten. It follows the template only while nothing is being edited (below).
  const [base, setBase] = useState(template);

  const field = useSaveField<TemplateDraft>({
    slot: template ? `templates:${template.id}:edit` : "templates:create",
    label,
    value: template ? draftFromTemplate(template) : EMPTY_DRAFT,
    validate: (draft) => (Object.keys(validateDraft(draft)).length > 0 ? t("form.errors.server") : null),
    toRequest: (draft) =>
      template ? { method: "PATCH", path: templatePath(template.id), body: toUpdateBody(draft, base ?? template) } : { method: "POST", path: TEMPLATES_API, body: toCreateBody(draft) },
    fromCurrent: (current) => draftFromTemplate(current as Template),
    invalidates: [[...TEMPLATES_KEY]],
    // The input is dropped once saved, so the form follows the template read afterwards (a change made
    // elsewhere later shows instead of a stale copy); the saved template is stored first (no flash).
    clearOnSaved: true,
    onSaved: template
      ? (data) => queryClient.setQueryData(templateDetailKey(template.id), data as Template)
      : (data) => {
          const created = data as Template;
          queryClient.setQueryData(templateDetailKey(created.id), created);
          toast.show(t("created", { name: created.name }));
          router.push(templateHref(created.id));
        },
  });

  // A refused edit (404...) is not what the server holds: read the template again under the notice.
  const refused = template !== null && field.pageError !== null;
  useEffect(() => {
    if (refused) void queryClient.invalidateQueries({ queryKey: [...TEMPLATES_KEY] });
  }, [refused, queryClient]);

  const draft = field.draft;
  const set = (changes: Partial<TemplateDraft>) => field.setDraft({ ...draft, ...changes });
  // The exercises the user adds or removes here enter and leave (DESIGN.md Motion).
  const exercisePresence = useListPresence(draft.exercises, exerciseKey);

  // Errors under each input: the local check after a refused submit, or the API's 422.
  const serverKeys = new Set(Object.keys(field.fieldErrors ?? {}).map((key) => key.split(".")[0]!));
  const errors = field.fieldErrors === undefined && field.error !== null ? validateDraft(draft) : {};
  const nameError = errors.name ? t(`form.errors.name.${errors.name}`, { max: TEMPLATE_NAME_MAX }) : serverKeys.has("name") ? t("form.errors.server") : undefined;
  const noteError = errors.note ? t("form.errors.note", { max: TEMPLATE_NOTE_MAX }) : serverKeys.has("note") ? t("form.errors.server") : undefined;
  const exercisesError = serverKeys.has("exerciseIds") ? t("form.errors.server") : undefined;
  const generalError = field.fieldErrors !== undefined && [...serverKeys].some((key) => !["name", "note", "exerciseIds"].includes(key));
  const full = draft.exercises.length >= TEMPLATE_EXERCISES_MAX;
  const validating = field.state === "validationError";

  // A refused submit moves focus to the first input with an error (after it renders).
  const formRef = useRef<HTMLFormElement>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  useEffect(() => {
    if (focusRequest > 0) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [focusRequest]);
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    field.submit();
    if (Object.keys(validateDraft(draft)).length > 0) setFocusRequest((n) => n + 1);
  };

  const summary = (value: TemplateDraft) => t("form.summary", { name: value.name.trim(), exercises: names(value.exercises) });
  // The request carries the exercises only when they differ from `base`, so "keep mine" overwrites the
  // name and note alone otherwise.
  if (template && template !== base && (field.state === "idle" || field.state === "saved")) setBase(template);
  const mineSummary = (value: TemplateDraft) =>
    base && !exercisesChanged(value, base) ? t("form.summaryNameOnly", { name: value.name.trim(), note: value.note.trim() || "—" }) : summary(value);

  const exercisesHeadingId = template ? "tp-edit-exercises" : "tp-create-exercises";
  const ExercisesHeading = template ? "h3" : "h2";

  return (
    <>
      {template ? (
        <PageNotices>{field.pageError ? <PageError kind={field.pageError} onDismiss={field.discard} /> : null}</PageNotices>
      ) : null}
      <form ref={formRef} className="tp-form" onSubmit={onSubmit} noValidate aria-label={label}>
        <TextField label={t("form.name")} hint={t("form.nameHint", { max: TEMPLATE_NAME_MAX })} value={draft.name} error={nameError} autoComplete="off" onChange={(event) => set({ name: event.target.value })} />
        <TextField label={t("form.note")} hint={t("form.noteHint")} value={draft.note} error={noteError} autoComplete="off" onChange={(event) => set({ note: event.target.value })} />

        <section className="tp-exercises" aria-labelledby={exercisesHeadingId}>
          <ExercisesHeading className="ui-field__label" id={exercisesHeadingId}>
            {t("exercises.title")}
          </ExercisesHeading>
          <Notice plain>{t("exercises.hint", { max: TEMPLATE_EXERCISES_MAX })}</Notice>
          <ExerciseItems exercises={draft.exercises} presence={exercisePresence} onChange={(exercises) => set({ exercises })} />
          {exercisesError ? <p className="ui-field__error">{exercisesError}</p> : null}
          {full ? <Notice plain>{t("exercises.full", { max: TEMPLATE_EXERCISES_MAX })}</Notice> : null}
          <div>
            <Button variant="secondary" disabled={full} onClick={() => setPicking(true)}>
              <span aria-hidden="true">+</span> {t("exercises.add")}
            </Button>
          </div>
        </section>

        {field.conflict ? (
          <ConflictNotice
            label={label}
            latest={field.conflict.latest ? summary(field.conflict.latest) : "—"}
            mine={mineSummary(field.conflict.mine)}
            onUseLatest={field.conflict.useLatest}
            onKeepMine={field.conflict.keepMine}
          />
        ) : null}

        {/* The form-level validation state is drawn once, in the submit bar with its "!" (FIX-29); this live
            region still announces it, out of sight meanwhile. Every other state keeps its full line here. */}
        <div className="tp-feedback">
          <SaveStatus state={field.state} label={label} reason={field.reason} onRetry={field.retry} onDiscard={field.discard} className={validating ? "sr-only" : undefined} />
          {generalError ? <p className="ui-field__error">{t("form.errors.server")}</p> : null}
        </div>
        {/* Sticky on a phone: only the button and a one-line state (the announced one is above). */}
        <FormSubmitBar state={validating ? "idle" : field.state}>
          <Button type="submit" busy={field.state === "saving" || field.state === "retrying"}>
            {template ? t("form.save") : t("form.create")}
          </Button>
          <div className="tp-bar-status" aria-hidden="true">
            {validating ? <SaveStatus state="validationError" label={label} /> : null}
          </div>
        </FormSubmitBar>
      </form>

      {/* Outside the form: Enter in the dialog's search must not submit the template. */}
      <AddExerciseDialog
        open={picking}
        exercises={draft.exercises}
        onClose={() => setPicking(false)}
        onPick={(exercise) => {
          exercisePresence.markAdded(exercise.exerciseId);
          set({ exercises: addExercise(draft.exercises, exercise) });
          setPicking(false);
        }}
      />
    </>
  );
}
