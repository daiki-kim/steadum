"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useRef, type ReactNode } from "react";

import { useSaveAction } from "@/client/use-save-field";

import { Button } from "./button";
import { Card } from "./card";
import { Notice } from "./parts";
import { ConfirmDialog, ConflictNotice, SaveStatus } from "./save";
import { useToast } from "./toast";

/** The fields of an archivable resource the section reads. */
export type Archivable = { name: string; version: number; archived: boolean };

export type ArchiveSectionProps = {
  item: Archivable;
  /** The resource's slot prefix (`exercises:<id>`): the actions save on `<prefix>:archive` and `<prefix>:restore`. */
  slot: string;
  /** The resource's API path; the action is a PATCH of `{ version, archived }`. */
  path: string;
  /** Queries a save (or a refusal) makes stale. */
  invalidates: unknown[][];
  /** The save-status names of the two actions (「種目のアーカイブ」 / 「種目のアーカイブ解除」). */
  label: string;
  restoreLabel: string;
  /** What archiving does, in the confirm dialog (no standing hint on the screen, DESIGN.md Copy). */
  description: ReactNode;
  /** One short note shown while the resource is archived. */
  archivedNote: ReactNode;
};

/**
 * UI-4 (audit G3): archive and restore of a catalog item, menu or template,
 * one card at the bottom of its detail screen after the edit cards. The card
 * is named by the action it holds; archiving asks first, restoring does not.
 * Both follow the save queue's states (saving, retry, conflict), and a
 * refusal (404...) re-reads the resource so the screen shows what the server
 * holds (lessons).
 */
export function ArchiveSection({ item, slot, path, invalidates, label, restoreLabel, description, archivedNote }: ArchiveSectionProps) {
  const t = useTranslations("archiveSection");
  const toast = useToast();
  const queryClient = useQueryClient();
  // The request is built when the action runs, from the version on screen then.
  const latest = useRef(item);
  useEffect(() => {
    latest.current = item;
  });
  const archive = useSaveAction({
    slot: `${slot}:archive`,
    label,
    request: () => ({ method: "PATCH", path, body: { version: latest.current.version, archived: true } }),
    confirm: true,
    invalidates,
    onSaved: () => toast.show(t("done", { name: latest.current.name })),
  });
  const restore = useSaveAction({
    slot: `${slot}:restore`,
    label: restoreLabel,
    request: () => ({ method: "PATCH", path, body: { version: latest.current.version, archived: false } }),
    invalidates,
    onSaved: () => toast.show(t("restored", { name: latest.current.name })),
  });
  const refused = archive.pageError !== null || restore.pageError !== null;
  const invalidatesRef = useRef(invalidates);
  useEffect(() => {
    invalidatesRef.current = invalidates;
  });
  useEffect(() => {
    if (!refused) return;
    for (const queryKey of invalidatesRef.current) void queryClient.invalidateQueries({ queryKey });
  }, [refused, queryClient]);

  // While one of them waits for a choice (conflict) or a retry, it stays the one shown.
  const pending = (action: typeof archive) => action.state !== "idle" && action.state !== "saved";
  const showRestore = pending(restore) || (!pending(archive) && item.archived);
  const action = showRestore ? restore : archive;
  const actionLabel = showRestore ? restoreLabel : label;
  const stateText = (current: unknown) => ((current as Partial<Archivable> | undefined)?.archived ? t("stateArchived") : t("stateActive"));
  return (
    <Card title={showRestore ? t("restore") : t("action")} region className="ui-archive-section">
      <div className="ui-archive-section__body">
        {item.archived ? <Notice>{archivedNote}</Notice> : null}
        <div className="ui-archive-section__actions">
          <Button variant={showRestore ? "secondary" : "danger"} onClick={action.run} busy={action.state === "saving" || action.state === "retrying"}>
            {showRestore ? t("restore") : t("action")}
          </Button>
          <SaveStatus state={action.state} label={actionLabel} reason={action.reason} onRetry={action.retry} onDiscard={action.discard} />
        </div>
        {action.conflict ? (
          <ConflictNotice
            label={actionLabel}
            latest={stateText(action.conflict.current)}
            mine={showRestore ? t("mineRestore") : t("mineArchive")}
            onUseLatest={action.conflict.useLatest}
            onKeepMine={action.conflict.keepMine ?? undefined}
          />
        ) : null}
      </div>
      <ConfirmDialog
        open={archive.confirming}
        title={t("title", { name: item.name })}
        description={description}
        confirmLabel={t("confirm")}
        onConfirm={archive.confirm}
        onCancel={archive.cancel}
      />
    </Card>
  );
}
