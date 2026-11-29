"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

import { useRefusedChanges, useSaveAction, useSaveField, type SaveField } from "@/client/use-save-field";
import { Button, Card, TextField, useToast } from "@/ui";
import { ConfirmDialog, ConflictNotice, PageError, SaveStatus } from "@/ui/save";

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

function ArchiveControls({ template }: { template: Template }) {
  const t = useTranslations("templates");
  const toast = useToast();
  const latest = useRef(template);
  useEffect(() => {
    latest.current = template;
  });
  const archive = useSaveAction({
    slot: slotOf(template.id, "archive"),
    label: t("archive.label"),
    request: () => patch(latest.current, { archived: true }),
    confirm: true,
    invalidates: INVALIDATES,
    onSaved: () => toast.show(t("archive.done", { name: latest.current.name })),
  });
  const restore = useSaveAction({
    slot: slotOf(template.id, "restore"),
    label: t("archive.restoreLabel"),
    request: () => patch(latest.current, { archived: false }),
    invalidates: INVALIDATES,
    onSaved: () => toast.show(t("archive.restored", { name: latest.current.name })),
  });
  // A refused archive or restore (404...) re-reads the template, so the screen shows what the server holds (lessons).
  const queryClient = useQueryClient();
  const refused = archive.pageError !== null || restore.pageError !== null;
  useEffect(() => {
    if (refused) void queryClient.invalidateQueries({ queryKey: [...TEMPLATES_KEY] });
  }, [refused, queryClient]);
  const pending = (action: typeof archive) => action.state !== "idle" && action.state !== "saved";
  const showRestore = pending(restore) || (!pending(archive) && template.archived);
  const action = showRestore ? restore : archive;
  const label = showRestore ? t("archive.restoreLabel") : t("archive.label");
  const stateText = (current: unknown) => ((current as Partial<Template> | undefined)?.archived ? t("archive.stateArchived") : t("archive.stateActive"));
  return (
    <div className="tp-archive">
      {template.archived ? <p className="tp-notice">{t("archive.archivedNote")}</p> : <p className="tp-hint">{t("archive.hint")}</p>}
      <div className="tp-actions">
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
        title={t("archive.title", { name: template.name })}
        description={t("archive.description")}
        confirmLabel={t("archive.confirm")}
        onConfirm={archive.confirm}
        onCancel={archive.cancel}
      />
    </div>
  );
}

/**
 * Edit one template (spec 6.3): name and note save as typed, the exercise
 * list on every add / remove / move, archive and restore after the save
 * queue's states. Refusals no input can show (404...) are reported once at
 * the top; a refused exercise list is then re-read from the server.
 */
export function TemplateEditor({ template }: { template: Template }) {
  const t = useTranslations("templates");
  const tSave = useTranslations("save");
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
      {refused.map((change) => (
        <PageError key={change.slot} kind={change.kind} onDismiss={change.slot === exercisesSlot ? exercises.discard : change.discard} />
      ))}
      <Card title={t("detail.basicsTitle")} region>
        <div className="tp-fields">
          <p className="tp-hint">{t("detail.basicsHint")}</p>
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
          <p className="tp-hint">{t("exercises.hintAutosave", { max: TEMPLATE_EXERCISES_MAX })}</p>
          <ExerciseItems exercises={list} onChange={exercises.setDraft} />
          {full ? <p className="tp-hint">{t("exercises.full", { max: TEMPLATE_EXERCISES_MAX })}</p> : null}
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
          <div className="tp-bar">
            <Button variant="primary" disabled={full} onClick={() => setPicking(true)}>
              <span aria-hidden="true">+</span> {t("exercises.add")}
            </Button>
            {exercises.state === "idle" ? null : (
              <span className="tp-bar__state" aria-hidden="true" data-state={exercises.state}>
                {tSave(`state.${exercises.state}`)}
              </span>
            )}
          </div>
        </div>
      </Card>

      <Card title={template.archived ? t("archive.restore") : t("archive.action")} region>
        <ArchiveControls template={template} />
      </Card>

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
