"use client";

import { useTranslations } from "next-intl";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from "react";

import { useMutationQueue } from "@/client/provider";

import { useSaveAction, useSaveField } from "@/client/use-save-field";
import type { BodyRecord } from "@/shared/body";
import { Button, Dialog, List, ListRow, useToast, type PresenceRow } from "@/ui";
import { ConfirmDialog, ConflictNotice, SaveStatus } from "@/ui/save";

import { BodyFields, useBodyDraftValidator, useBodyFieldErrors } from "./body-fields";
import { checkDraft, toBody, toDraft, type BodyDraft } from "./draft";
import { formatBodyFat, useBodyFormat, withBodyUnit } from "./format";
import { BODY_API, BODY_QUERY_KEY, bodyDeleteSlot, storeSavedRecord } from "./queries";

import "./body.css";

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

type CorrectionFormProps = {
  /** What the inputs start from: the unsent correction, else the record. */
  initial: BodyDraft;
  label: string;
  busy: boolean;
  /** The server's 422 `fields` of the last send. */
  serverFields: Record<string, string> | undefined;
  onSave: (draft: BodyDraft) => void;
};

/**
 * The correction inside the dialog: weight and body fat, checked before
 * sending (the errors next to the inputs, focus on the first). Its input is
 * its own until saved, so closing the dialog drops what was not saved.
 */
function CorrectionForm({ initial, label, busy, serverFields, onSave }: CorrectionFormProps) {
  const t = useTranslations("body");
  const idPrefix = useId();
  const [draft, setDraft] = useState(initial);
  const [checked, setChecked] = useState(false);
  const errors = useBodyFieldErrors(draft, checked, serverFields);
  const formRef = useRef<HTMLFormElement>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  useEffect(() => {
    if (focusRequest > 0) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [focusRequest]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (Object.keys(checkDraft(draft)).length > 0) return setFocusRequest((n) => n + 1);
    onSave(draft);
  };

  return (
    <form ref={formRef} className="body-edit" onSubmit={onSubmit} aria-label={label} noValidate>
      <BodyFields idPrefix={idPrefix} draft={draft} onChange={setDraft} errors={errors} />
      <Button type="submit" busy={busy}>
        {t("list.save")}
      </Button>
    </form>
  );
}

/**
 * A figure of the row and its unit as every body screen joins them (withBodyUnit / formatBodyFat: a no-break
 * space), the figure drawn larger; the pair never parts at a line end (FIX-32).
 */
function Figure({ text }: { text: string }) {
  const [value, unit] = text.split("\u00a0");
  return (
    <span className="body-figure">
      <span className="body-value">{value}</span>
      {"\u00a0"}
      {unit}
    </span>
  );
}

const sameDraft = (a: BodyDraft, b: BodyDraft) => a.weight === b.weight && a.bodyFat === b.bodyFat;

/**
 * One past record: its values, 「訂正」 opening the correction in a dialog (a
 * bottom sheet on a phone), the same pattern as a meal entry's (UI-6), and
 * 「削除」 after confirmation. The correction's state, conflict and retry stay
 * in the row once the dialog is closed; the delete's conflict is answered
 * in the row too.
 */
function BodyRecordRow({ record, entered, leaving }: { record: BodyRecord; entered: boolean; leaving: boolean }) {
  const t = useTranslations("body");
  const fmt = useBodyFormat();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [openCount, setOpenCount] = useState(0);
  // The record the dialog opened on: a correction is sent on its version, so a newer record read while
  // the dialog is open (reconnect, another change) makes it a conflict instead of a silent overwrite.
  // Reopened over an unsent correction, the hook keeps that correction's version instead (FIX-1).
  const [opened, setOpened] = useState<BodyRecord | null>(null);
  const validate = useBodyDraftValidator();
  const queryClient = useQueryClient();
  const day = fmt.date(record.date);
  const path = `${BODY_API}/${record.date}`;
  const editLabel = t("list.editFormLabel", { date: day });

  const field = useSaveField<BodyDraft, BodyRecord>({
    slot: `body-edit:${record.date}`,
    label: editLabel,
    value: toDraft(record),
    record: opened ?? record,
    recordOf: (representation) => representation as BodyRecord,
    // Sent once, when the dialog's save is pressed (setDraft is only called then).
    autosaveMs: 0,
    validate,
    toRequest: (draft, base) => ({ method: "PUT", path, body: toBody(draft, base.version) }),
    fromCurrent: (current) => toDraft(current as BodyRecord),
    fieldError: () => t("errors.server"),
    invalidates: [[...BODY_QUERY_KEY]],
    // The saved record is stored at once (below), so the row and the next correction start from it.
    clearOnSaved: true,
    onSaved: (saved) => {
      setEditing(false);
      storeSavedRecord(queryClient, saved as BodyRecord);
      toast.show(t("list.done", { date: day }));
    },
  });
  const busy = field.state === "saving" || field.state === "retrying";
  const pending = field.state !== "idle" && field.state !== "saved" && !sameDraft(field.draft, toDraft(record));

  const save = (draft: BodyDraft) => {
    if (!sameDraft(draft, field.draft)) return field.setDraft(draft);
    // The same input again: resend what could not be sent; otherwise there is nothing new to send, so
    // the dialog closes (as a meal correction's does) and the row keeps any conflict or refusal.
    if (field.state === "networkError") return field.retry();
    setEditing(false);
  };

  // What the delete dialog names: the listed record, or the newer one a 409 reported.
  const [deleteTarget, setDeleteTarget] = useState<BodyRecord | null>(null);
  const target = deleteTarget ?? record;
  const targetRef = useRef(target);
  useEffect(() => {
    targetRef.current = target;
  });
  const deleteSlot = bodyDeleteSlot(record.date);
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

  return (
    <ListRow
      data-testid={`body-record-${record.date}`}
      entered={entered}
      leaving={leaving}
      titleAs="h3"
      title={day}
      inlineActions
      meta={
        <span className="body-values">
          <Figure text={withBodyUnit(fmt.number(record.weightKg), "kg")} />
          {record.bodyFatPercent === null ? (
            <span>
              {t("bodyFat")} {t("list.noBodyFat")}
            </span>
          ) : (
            <Figure text={formatBodyFat(fmt.number(record.bodyFatPercent))} />
          )}
        </span>
      }
      actions={
        <>
          <Button
            variant="secondary"
            aria-label={t("list.editLabel", { date: day })}
            onClick={() => {
              setOpened(record);
              setOpenCount((count) => count + 1);
              setEditing(true);
            }}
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
          {pending ? <p className="body-pending-edit">{t("list.pending", { summary: fmt.draftSummary(field.draft) })}</p> : null}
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
    >
      <Dialog open={editing} onClose={() => setEditing(false)} title={t("list.editLabel", { date: day })}>
        {editing ? (
          <CorrectionForm key={openCount} initial={field.draft} label={editLabel} busy={busy} serverFields={field.fieldErrors} onSave={save} />
        ) : null}
        {editing ? <SaveStatus state={field.state} label={editLabel} reason={field.reason} onRetry={field.retry} onDiscard={field.discard} /> : null}
      </Dialog>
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

export type BodyRecordListProps = {
  /** The records, newest first, with those the user just logged or deleted marked (`useListPresence`). */
  rows: PresenceRow<BodyRecord>[];
};

/** Past records newest first, each with "Correct" (a dialog) and "Delete" (after confirmation). */
export function BodyRecordList({ rows }: BodyRecordListProps) {
  return (
    <List className="body-records">
      {rows.map(({ key, item, entered, leaving }) => (
        <BodyRecordRow key={key} record={item} entered={entered} leaving={leaving} />
      ))}
    </List>
  );
}
