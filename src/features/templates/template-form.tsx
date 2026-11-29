"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { useSaveField } from "@/client/use-save-field";
import { Button, TextField, useToast } from "@/ui";
import { SaveStatus } from "@/ui/save";

import { addExercise, EMPTY_DRAFT, TEMPLATE_EXERCISES_MAX, TEMPLATE_NAME_MAX, TEMPLATE_NOTE_MAX, TEMPLATES_API, toCreateBody, validateDraft, type Template, type TemplateDraft } from "./model";
import { AddExerciseDialog, ExerciseItems } from "./parts";
import { templateDetailKey, TEMPLATES_KEY } from "./queries";
import { templateHref } from "./routes";

import "./templates.css";

/**
 * Create a template (spec 6.3): name, optional note and exercises in order,
 * sent on submit as one slot of the save queue (src/client). Exercises are
 * chosen with B-010U's `ExercisePicker`. Once created, the screen moves to
 * the new template (its id becomes the subject, lessons), where further
 * edits save automatically.
 */
export function CreateTemplateForm() {
  const t = useTranslations("templates");
  const tSave = useTranslations("save");
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const label = t("form.createLabel");
  const [picking, setPicking] = useState(false);

  const field = useSaveField<TemplateDraft>({
    slot: "templates:create",
    label,
    value: EMPTY_DRAFT,
    validate: (draft) => (Object.keys(validateDraft(draft)).length > 0 ? t("form.errors.server") : null),
    toRequest: (draft) => ({ method: "POST", path: TEMPLATES_API, body: toCreateBody(draft) }),
    invalidates: [[...TEMPLATES_KEY]],
    clearOnSaved: true,
    onSaved: (data) => {
      const created = data as Template;
      queryClient.setQueryData(templateDetailKey(created.id), created);
      toast.show(t("created", { name: created.name }));
      router.push(templateHref(created.id));
    },
  });

  const draft = field.draft;
  const set = (changes: Partial<TemplateDraft>) => field.setDraft({ ...draft, ...changes });

  // Errors under each input: the local check after a refused submit, or the API's 422.
  const serverKeys = new Set(Object.keys(field.fieldErrors ?? {}).map((key) => key.split(".")[0]!));
  const errors = field.fieldErrors === undefined && field.error !== null ? validateDraft(draft) : {};
  const nameError = errors.name ? t(`form.errors.name.${errors.name}`, { max: TEMPLATE_NAME_MAX }) : serverKeys.has("name") ? t("form.errors.server") : undefined;
  const noteError = errors.note ? t("form.errors.note", { max: TEMPLATE_NOTE_MAX }) : serverKeys.has("note") ? t("form.errors.server") : undefined;
  const exercisesError = serverKeys.has("exerciseIds") ? t("form.errors.server") : undefined;
  const generalError = field.fieldErrors !== undefined && [...serverKeys].some((key) => !["name", "note", "exerciseIds"].includes(key));
  const full = draft.exercises.length >= TEMPLATE_EXERCISES_MAX;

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

  return (
    <>
      <form ref={formRef} className="tp-form" onSubmit={onSubmit} noValidate aria-label={label}>
        <TextField label={t("form.name")} hint={t("form.nameHint", { max: TEMPLATE_NAME_MAX })} value={draft.name} error={nameError} autoComplete="off" onChange={(event) => set({ name: event.target.value })} />
        <TextField label={t("form.note")} hint={t("form.noteHint")} value={draft.note} error={noteError} autoComplete="off" onChange={(event) => set({ note: event.target.value })} />

        <section className="tp-exercises" aria-labelledby="tp-create-exercises">
          <h2 className="ui-field__label" id="tp-create-exercises">
            {t("exercises.title")}
          </h2>
          <p className="tp-hint">{t("exercises.hint", { max: TEMPLATE_EXERCISES_MAX })}</p>
          <ExerciseItems exercises={draft.exercises} onChange={(exercises) => set({ exercises })} />
          {exercisesError ? <p className="ui-field__error">{exercisesError}</p> : null}
          {full ? <p className="tp-hint">{t("exercises.full", { max: TEMPLATE_EXERCISES_MAX })}</p> : null}
          <div>
            <Button variant="secondary" disabled={full} onClick={() => setPicking(true)}>
              <span aria-hidden="true">+</span> {t("exercises.add")}
            </Button>
          </div>
        </section>

        <div className="tp-feedback">
          <SaveStatus state={field.state} label={label} reason={field.reason} onRetry={field.retry} onDiscard={field.discard} />
          {generalError ? <p className="ui-field__error">{t("form.errors.server")}</p> : null}
        </div>
        {/* Sticky on a phone: only the button and a one-line state (the announced one is above). */}
        <div className="tp-bar">
          <Button type="submit" busy={field.state === "saving" || field.state === "retrying"}>
            {t("form.create")}
          </Button>
          {field.state === "idle" ? null : (
            <span className="tp-bar__state" aria-hidden="true" data-state={field.state}>
              {tSave(`state.${field.state}`)}
            </span>
          )}
        </div>
      </form>

      {/* Outside the form: Enter in the dialog's search must not submit the template. */}
      <AddExerciseDialog
        open={picking}
        exercises={draft.exercises}
        onClose={() => setPicking(false)}
        onPick={(exercise) => {
          set({ exercises: addExercise(draft.exercises, exercise) });
          setPicking(false);
        }}
      />
    </>
  );
}
