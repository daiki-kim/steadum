"use client";

import { useTranslations } from "next-intl";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from "react";

import { useMutationQueue } from "@/client/provider";

import { useSaveAction, useSaveField } from "@/client/use-save-field";
import type { SaveState } from "@/client/save-state";
import type { BodyRecord } from "@/shared/body";
import { Button, List, ListRow } from "@/ui";
import { ConfirmDialog, ConflictNotice, SaveStatus } from "@/ui/save";

import { BodyFields, useBodyDraftValidator, useBodyFieldErrors } from "./body-fields";
import { toBody, toDraft, type BodyDraft } from "./draft";
import { useBodyFormat } from "./format";
import { BODY_API, BODY_QUERY_KEY, storeSavedRecord } from "./queries";

import "./body.css";

/** States in which an unsent correction must stay visible (spec 13: never hide retained input). */
const OPEN_STATES: ReadonlySet<SaveState> = new Set(["editing", "saving", "validationError", "networkError", "retrying", "conflict"]);

/**
 * The record a 409 `version_conflict` on `slot` reports (`error.current`): what
 * the day holds now, after a correction or re-entry made elsewhere.
 */
function useConflictCurrent(slot: string): BodyRecord | null {
  const queue = useMutationQueue();
  const snapshot = useSyncExternalStore(queue.subscribe, () => queue.snapshot(), () => null);
  return useMemo(() => {
    const job = snapshot?.jobs.find((candidate) => candidate.slot === slot && candidate.status === "conflict");
    return (job?.error?.current as BodyRecord | undefined) ?? null;
  }, [snapshot, slot]);
}

function BodyRecordRow({ record }: { record: BodyRecord }) {
  const t = useTranslations("body");
  const fmt = useBodyFormat();
  const formId = useId();
  const [editing, setEditing] = useState(false);
  const [checked, setChecked] = useState(false);
  const validate = useBodyDraftValidator();
  const queryClient = useQueryClient();
  const day = fmt.date(record.date);
  const path = `${BODY_API}/${record.date}`;
  const editLabel = t("list.editFormLabel", { date: day });

  const field = useSaveField<BodyDraft>({
    slot: `body-edit:${record.date}`,
    label: editLabel,
    value: toDraft(record),
    validate,
    toRequest: (draft) => ({ method: "PUT", path, body: toBody(draft, record.version) }),
    fromCurrent: (current) => toDraft(current as BodyRecord),
    fieldError: () => t("errors.server"),
    invalidates: [[...BODY_QUERY_KEY]],
    onSaved: (saved) => {
      setChecked(false);
      setEditing(false);
      storeSavedRecord(queryClient, saved as BodyRecord);
    },
  });
  const errors = useBodyFieldErrors(field.draft, checked, field.fieldErrors);

  // What the delete dialog names: the listed record, or the newer one a 409 reported.
  const [deleteTarget, setDeleteTarget] = useState<BodyRecord | null>(null);
  const target = deleteTarget ?? record;
  const targetRef = useRef(target);
  useEffect(() => {
    targetRef.current = target;
  });
  const deleteSlot = `body-delete:${record.date}`;
  const remove = useSaveAction({
    slot: deleteSlot,
    label: t("list.deleteAction", { date: day }),
    // Built on confirm: deletes only the version the dialog showed (a record changed since is a 409).
    request: () => ({ method: "DELETE", path, body: { version: targetRef.current.version } }),
    confirm: true,
    invalidates: [[...BODY_QUERY_KEY]],
  });
  const deleteConflict = useConflictCurrent(deleteSlot);
  useEffect(() => {
    if (deleteConflict) void queryClient.invalidateQueries({ queryKey: [...BODY_QUERY_KEY] });
  }, [deleteConflict, queryClient]);
  const deleteConflictId = useId();

  const open = editing || OPEN_STATES.has(field.state);
  const close = () => {
    field.discard();
    setChecked(false);
    setEditing(false);
    // The ui Button takes no ref: focus goes back to the "Correct" button by its id.
    document.getElementById(`${formId}-toggle`)?.focus();
  };
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    field.submit();
  };

  return (
    <ListRow
      data-testid={`body-record-${record.date}`}
      titleAs="h3"
      title={day}
      meta={
        <span className="body-values">
          <span>
            <span className="body-value">{fmt.number(record.weightKg)}</span> kg
          </span>
          <span>
            {record.bodyFatPercent === null ? (
              <>
                {t("bodyFat")} {t("list.noBodyFat")}
              </>
            ) : (
              <>
                <span className="body-value">{fmt.number(record.bodyFatPercent)}</span> %
              </>
            )}
          </span>
        </span>
      }
      actions={
        <>
          <Button
            id={`${formId}-toggle`}
            variant="secondary"
            aria-label={t("list.editLabel", { date: day })}
            aria-expanded={open}
            aria-controls={`${formId}-edit`}
            onClick={() => (open ? close() : setEditing(true))}
          >
            {t("list.edit")}
          </Button>
          <Button variant="secondary" aria-label={t("list.deleteLabel", { date: day })} onClick={remove.run}>
            {t("list.delete")}
          </Button>
        </>
      }
      status={
        <>
          <SaveStatus state={remove.state} label={t("list.deleteAction", { date: day })} reason={remove.reason} onRetry={remove.retry} onDiscard={remove.discard} />
          {deleteConflict ? (
            <div className="ui-conflict" role="group" aria-labelledby={deleteConflictId}>
              <p className="ui-conflict__title" id={deleteConflictId}>
                {t("list.deleteConflict", { date: day, summary: fmt.summary(deleteConflict) })}
              </p>
              <div className="ui-conflict__actions">
                <Button
                  variant="secondary"
                  onClick={() => {
                    remove.discard();
                    setDeleteTarget(null);
                  }}
                >
                  {t("list.deleteKeep")}
                </Button>
                <Button
                  variant="danger"
                  onClick={() => {
                    setDeleteTarget(deleteConflict);
                    remove.discard();
                    remove.run();
                  }}
                >
                  {t("list.deleteCurrent")}
                </Button>
              </div>
            </div>
          ) : null}
        </>
      }
      editor={
        // The inline correction until UI-6 moves it to a dialog (audit P3), under the button that opened it.
        open ? (
          <form id={`${formId}-edit`} className="body-edit" onSubmit={onSubmit} aria-label={editLabel} noValidate>
            <BodyFields idPrefix={formId} draft={field.draft} onChange={field.setDraft} errors={errors} />
            <SaveStatus state={field.state} label={editLabel} reason={field.reason} onRetry={field.retry} onDiscard={field.discard} />
            {field.conflict ? (
              <ConflictNotice
                label={editLabel}
                latest={field.conflict.latest ? fmt.draftSummary(field.conflict.latest) : null}
                mine={fmt.draftSummary(field.conflict.mine)}
                onUseLatest={field.conflict.useLatest}
                onKeepMine={field.conflict.keepMine}
              />
            ) : null}
            <div className="body-edit__actions">
              <Button type="submit">{t("list.save")}</Button>
              <Button variant="ghost" onClick={close}>
                {t("list.cancel")}
              </Button>
            </div>
          </form>
        ) : undefined
      }
    >
      <ConfirmDialog
        open={remove.confirming}
        title={t("list.deleteTitle", { date: day })}
        description={t("list.deleteBody", { summary: fmt.summary(target) })}
        confirmLabel={t("list.deleteConfirm")}
        onConfirm={remove.confirm}
        onCancel={() => {
          remove.cancel();
          setDeleteTarget(null);
        }}
      />
    </ListRow>
  );
}

export type BodyRecordListProps = { records: BodyRecord[] };

/** Past records newest first, each with "Correct" (inline form) and "Delete" (after confirmation). */
export function BodyRecordList({ records }: BodyRecordListProps) {
  return (
    <List className="body-records">
      {records.map((record) => (
        <BodyRecordRow key={record.date} record={record} />
      ))}
    </List>
  );
}
