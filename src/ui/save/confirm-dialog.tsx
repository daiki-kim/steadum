"use client";

import { useTranslations } from "next-intl";
import type { ReactNode, RefObject } from "react";

import { Button } from "../button";
import { Dialog } from "../dialog";

import "./save.css";

export type ConfirmDialogProps = {
  open: boolean;
  title: ReactNode;
  description?: ReactNode;
  /** Names the action ("Delete"), never a bare "OK". */
  confirmLabel: ReactNode;
  onConfirm: () => void;
  /** Cancel button, close button and Escape. */
  onCancel: () => void;
  returnFocusTo?: RefObject<HTMLElement | null>;
  /**
   * The confirm button's look: `danger` (the default) for an action that removes or overwrites, `primary`
   * for a one-way step that is the outcome the user worked for (a goal achieved, FIX-32).
   */
  tone?: "danger" | "primary";
};

/** The confirmation state of a one-way action: nothing is sent until the user confirms. */
export function ConfirmDialog({ open, title, description, confirmLabel, onConfirm, onCancel, returnFocusTo, tone = "danger" }: ConfirmDialogProps) {
  const t = useTranslations("save.confirm");
  return (
    <Dialog open={open} onClose={onCancel} title={title} description={description} returnFocusTo={returnFocusTo}>
      <div className="ui-confirm__actions">
        <Button variant="secondary" onClick={onCancel}>
          {t("cancel")}
        </Button>
        <Button variant={tone} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}
