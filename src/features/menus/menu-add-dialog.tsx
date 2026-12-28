"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { useDayText } from "@/client/use-day-text";
import type { MenuExpansion } from "@/shared/menus";
import type { Meal } from "@/shared/nutrition";
import { Dialog } from "@/ui";

import { MenuAdder } from "./menu-adder";

import "./menus.css";

export type MenuAddPanelProps = {
  /** The day the foods are logged to (YYYY-MM-DD), said above the steps (「記録先: …」). */
  date: string;
  initialMenuId?: string;
  initialMeal?: Meal;
  onAdded?: (expansion: MenuExpansion) => void;
};

/** "Add from a menu" with the day it logs to: the body of `MenuAddDialog` (UI-3; the menu detail opens the dialog too, FIX-30). */
export function MenuAddPanel({ date, initialMenuId, initialMeal, onAdded }: MenuAddPanelProps) {
  const t = useTranslations("menus");
  const dayText = useDayText();
  return (
    <div className="mn-add">
      <p className="mn-add__date">{t("adder.date", { date: dayText(date) })}</p>
      <MenuAdder date={date} initialMenuId={initialMenuId} initialMeal={initialMeal} onAdded={onAdded} headingLevel={3} />
    </div>
  );
}

export type MenuAddDialogProps = Omit<MenuAddPanelProps, "onAdded"> & {
  /** Called for the close button, Escape, and once the server has the foods. */
  onClose: () => void;
  /** False while it leaves (`useDialogPresence`): the dialog runs its exit, then calls `onExited`. */
  open?: boolean;
  onExited?: () => void;
};

/**
 * 「メニューから追加」 in a dialog, the one Today, the Meals day and the Menus
 * list open (UI-3): one title, one day line, the dialog's own width. The day
 * is fixed when it opens (crossing midnight while it is open does not move the
 * foods to another day). It closes once the server has the foods. It is drawn
 * in the meal accent wherever it opens (UX-8).
 */
export function MenuAddDialog({ date: openedOn, initialMenuId, initialMeal, onClose, open = true, onExited }: MenuAddDialogProps) {
  const t = useTranslations("menus");
  const [date] = useState(openedOn);
  return (
    <Dialog open={open} onExited={onExited} onClose={onClose} title={t("adder.title")} className="mn-add-dialog ui-area--meal">
      <MenuAddPanel date={date} initialMenuId={initialMenuId} initialMeal={initialMeal} onAdded={onClose} />
    </Dialog>
  );
}
