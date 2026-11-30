"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { useRefusedChanges, useSaveField, type SaveField } from "@/client/use-save-field";
import { ArchiveSection, Button, Card, FormSubmitBar, Notice, PageNotices, TextField } from "@/ui";
import { ConflictNotice, PageError, SaveStatus } from "@/ui/save";

import { addExercise, nameError, noteTooLong, sameExercises, TEMPLATE_EXERCISES_MAX, TEMPLATE_NAME_MAX, TEMPLATE_NOTE_MAX, templatePath, exerciseIdsOf, type Template, type TemplateExercise } from "./model";
import { AddExerciseDialog, ExerciseItems, useExerciseNames } from "./parts";
import { TEMPLATES_KEY } from "./queries";

import "./templates.css";

/** Pause after the last keystroke before a name or note is saved. */
const TYPING_MS = 800;
const INVALIDATES: unknown[][] = [[...TEMPLATES_KEY]];

/**
 * One PATCH per change, each on its own slot: name, note and the exercise
 * list. All carry the template row's `version`; the save queue (B-006)
 * hands the version a save returns on to the later unsent PATCHes of the
 * same path, so editing the name and the exercises in a row (also offline)
 * never conflicts with itself.
 */
const patch = (template: Template, body: Record<string, unknown>) => ({ method: "PATCH" as const, path: templatePath(template.id), body: { version: template.version, ...body } });

const slotOf = (id: string, part: string) => `templates:${id}:${part}`;

function FieldStatus({ field, label, format }: { field: SaveField<string>; label: string; format: (value: string) => string }) {
  return (
    <>
      <SaveStatus state={field.state} label={label} reason={field.reason} onRetry={field.retry} onDiscard={field.discard} />
      {field.conflict ? (
        <ConflictNotice
          label={label}
          latest={field.conflict.latest === undefined ? "—" : format(field.conflict.latest)}
          mine={format(field.conflict.mine)}
          onUseLatest={field.conflict.useLatest}
          onKeepMine={field.conflict.keepMine}
        />
      ) : null}
    </>
  );
}

function useNameField(template: Template) {
  const t = useTranslations("templates");
  return useSaveField<string>({
    slot: slotOf(template.id, "name"),
    label: t("form.name"),
    value: template.name,
    autosaveMs: TYPING_MS,
    validate: (draft) => {
      const error = nameError(draft);
      return error ? t(`form.errors.name.${error}`, { max: TEMPLATE_NAME_MAX }) : null;
    },
    toRequest: (draft) => patch(template, { name: draft.trim() }),
    fromCurrent: (current) => (current as Template).name,
    invalidates: INVALIDATES,
  });
}

function useNoteField(template: Template) {
  const t = useTranslations("templates");
  return useSaveField<string>({
    slot: slotOf(template.id, "note"),
    label: t("form.note"),
    value: template.note,
    autosaveMs: TYPING_MS,
    validate: (draft) => (noteTooLong(draft) ? t("form.errors.note", { max: TEMPLATE_NOTE_MAX }) : null),
    toRequest: (draft) => patch(template, { note: draft }),
    fromCurrent: (current) => (current as Template).note,
    invalidates: INVALIDATES,
  });
}

/**
 * The exercise list is one slot whose draft is the whole list: adding,
 * removing and moving each change that draft and save it at once (the API
 * replaces the list with `exerciseIds`). A move made while an add is still
 * unsent is built on the list that already holds the added exercise and
 * queues behind it, so after reconnecting both arrive in order
 * (B-011U).
 */
function useExercisesField(template: Template) {
  const t = useTranslations("templates");
  return useSaveField<TemplateExercise[]>({
    slot: slotOf(template.id, "exercises"),
    label: t("exercises.title"),
    value: template.exercises,
    autosaveMs: 0,
    equals: sameExercises,
    toRequest: (draft) => patch(template, { exerciseIds: exerciseIdsOf(draft) }),
    fromCurrent: (current) => (current as Template).exercises,
    invalidates: INVALIDATES,
  });
}

function TemplateArchive({ template }: { template: Template }) {
  const t = useTranslations("templates");
  return (
    <ArchiveSection
      item={template}
      slot={`templates:${template.id}`}
      path={templatePath(template.id)}
      invalidates={INVALIDATES}
      label={t("archive.label")}
      restoreLabel={t("archive.restoreLabel")}
      description={t("archive.description")}
      archivedNote={t("archive.archivedNote")}
    />
  );
}

/**
 * Edit one template (spec 6.3): name and note save as typed, the exercise
 * list on every add / remove / move, and the archive card last. Refusals
 * no input can show (404...) go to the frame's notices, once; a refused
 * exercise list is then re-read from the server.
 */
export function TemplateEditor({ template }: { template: Template }) {
  const t = useTranslations("templates");
  const queryClient = useQueryClient();
  const names = useExerciseNames();
  const name = useNameField(template);
  const note = useNoteField(template);
  const exercises = useExercisesField(template);
  const [picking, setPicking] = useState(false);

  const exercisesSlot = slotOf(template.id, "exercises");
  const refused = useRefusedChanges(`templates:${template.id}:`);
  const exercisesRefused = exercises.pageError !== null;
  useEffect(() => {
    // The list the server refused is not what it holds: show the latest one under the notice.
    if (exercisesRefused) void queryClient.invalidateQueries({ queryKey: [...TEMPLATES_KEY] });
  }, [exercisesRefused, queryClient]);

  const list = exercises.draft;
  const full = list.length >= TEMPLATE_EXERCISES_MAX;
  const exercisesLabel = t("exercises.title");

  return (
    <>
      <PageNotices>
        {refused.map((change) => (
          <PageError key={change.slot} kind={change.kind} onDismiss={change.slot === exercisesSlot ? exercises.discard : change.discard} />
        ))}
      </PageNotices>
      <Card title={t("detail.basicsTitle")} region>
        <div className="tp-fields">
          <Notice plain>{t("detail.basicsHint")}</Notice>
          <div>
            <TextField
              label={t("form.name")}
              hint={t("form.nameHint", { max: TEMPLATE_NAME_MAX })}
              value={name.draft}
              error={name.error ?? undefined}
              autoComplete="off"
              onChange={(event) => name.setDraft(event.target.value)}
              onBlur={name.submit}
            />
            <FieldStatus field={name} label={t("form.name")} format={(value) => value.trim()} />
          </div>
          <div>
            <TextField
              label={t("form.note")}
              hint={t("form.noteHint")}
              value={note.draft}
              error={note.error ?? undefined}
              autoComplete="off"
              onChange={(event) => note.setDraft(event.target.value)}
              onBlur={note.submit}
            />
            <FieldStatus field={note} label={t("form.note")} format={(value) => value || "—"} />
          </div>
        </div>
      </Card>

      <Card title={exercisesLabel} region>
        <div className="tp-exercises">
          <Notice plain>{t("exercises.hintAutosave", { max: TEMPLATE_EXERCISES_MAX })}</Notice>
          <ExerciseItems exercises={list} onChange={exercises.setDraft} />
          {full ? <Notice plain>{t("exercises.full", { max: TEMPLATE_EXERCISES_MAX })}</Notice> : null}
          <SaveStatus state={exercises.state} label={exercisesLabel} reason={exercises.reason} onRetry={exercises.retry} onDiscard={exercises.discard} />
          {exercises.conflict ? (
            <ConflictNotice
              label={exercisesLabel}
              latest={exercises.conflict.latest === undefined ? "—" : names(exercises.conflict.latest)}
              mine={names(exercises.conflict.mine)}
              onUseLatest={exercises.conflict.useLatest}
              onKeepMine={exercises.conflict.keepMine}
            />
          ) : null}
          {/* Sticky on a phone: the screen's main action and a one-line state (the announced one is above). */}
          <FormSubmitBar state={exercises.state}>
            <Button variant="primary" disabled={full} onClick={() => setPicking(true)}>
              <span aria-hidden="true">+</span> {t("exercises.add")}
            </Button>
          </FormSubmitBar>
        </div>
      </Card>

      <TemplateArchive template={template} />

      <AddExerciseDialog
        open={picking}
        exercises={list}
        onClose={() => setPicking(false)}
        onPick={(exercise) => {
          exercises.setDraft(addExercise(list, exercise));
          setPicking(false);
        }}
      />
    </>
  );
}
