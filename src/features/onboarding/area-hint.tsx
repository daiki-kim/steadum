"use client";

import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";

import { useSaveAction } from "@/client/use-save-field";
import { hintAreaOf, type HintArea } from "@/shared/onboarding";
import { Button, Notice } from "@/ui";

import { TodayFirstRecords } from "./first-records-card";
import { useOnboardingHints } from "./onboarding-gate";

import "./onboarding.css";

export const HINTS_PATH = "/api/v1/onboarding/hints";

/**
 * Dismisses an area's hint for good: sent through the app-wide queue, hidden at once, and focus starts again at
 * the screen's content (the button goes with the hint).
 */
function useDismissHint(area: HintArea): () => void {
  const t = useTranslations("onboarding.hint");
  const { dismiss } = useOnboardingHints();
  const save = useSaveAction({ slot: `onboarding.hint.${area}`, label: t("saveLabel"), request: { method: "POST", path: HINTS_PATH, body: { area } } });
  return () => {
    save.run();
    dismiss(area);
    document.getElementById("main")?.focus({ preventScroll: true });
  };
}

type NoteArea = Exclude<HintArea, "today">;

function HintNote({ area }: { area: NoteArea }) {
  const t = useTranslations("onboarding.hint");
  const onDismiss = useDismissHint(area);
  const text: Record<NoteArea, string> = { workouts: t("workouts"), meals: t("meals"), progress: t("progress") };
  return (
    <Notice
      tone="help"
      role="note"
      aria-label={t("label")}
      data-area={area}
      action={
        <Button variant="ghost" aria-label={t("dismissLabel")} onClick={onDismiss}>
          {t("dismiss")}
        </Button>
      }
    >
      <p>{text[area]}</p>
    </Notice>
  );
}

/** Today's hint is the 最初の記録 card (ONB-7); dismissing it is the same stored "today" dismissal. */
function TodayHint() {
  return <TodayFirstRecords onDismiss={useDismissHint("today")} />;
}

/**
 * The one first-visit hint of the area the URL is in (spec 4.5), above the
 * screen until it is dismissed; then never again, on any device (the
 * dismissal is stored on the server through the app-wide queue). Settings
 * and the admin screen have none. No standing help text otherwise.
 *
 * Today's is the 最初の記録 card, shown if and only if "today" is still among
 * the undismissed hints: this is its one path (no other condition shows or
 * hides it).
 */
export function AreaHint() {
  const area = hintAreaOf(usePathname());
  const { hints } = useOnboardingHints();
  if (!area || !hints.includes(area)) return null;
  if (area === "today") return <TodayHint key={area} />;
  return <HintNote key={area} area={area} />;
}
