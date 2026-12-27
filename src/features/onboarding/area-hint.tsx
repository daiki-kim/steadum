"use client";

import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";

import { useSaveAction } from "@/client/use-save-field";
import { hintAreaOf, type HintArea } from "@/shared/onboarding";
import { Button, Notice } from "@/ui";

import { useOnboardingHints } from "./onboarding-gate";

import "./onboarding.css";

export const HINTS_PATH = "/api/v1/onboarding/hints";

function HintNote({ area }: { area: HintArea }) {
  const t = useTranslations("onboarding.hint");
  const { dismiss } = useOnboardingHints();
  const save = useSaveAction({ slot: `onboarding.hint.${area}`, label: t("saveLabel"), request: { method: "POST", path: HINTS_PATH, body: { area } } });
  const text: Record<HintArea, string> = { today: t("today"), workouts: t("workouts"), meals: t("meals"), progress: t("progress") };
  return (
    <Notice
      className="onb-hint"
      role="note"
      aria-label={t("label")}
      data-area={area}
      action={
        <Button
          variant="ghost"
          aria-label={t("dismissLabel")}
          onClick={() => {
            save.run();
            dismiss(area);
            // The button goes with the note: focus starts again at the screen's content.
            document.getElementById("main")?.focus({ preventScroll: true });
          }}
        >
          {t("dismiss")}
        </Button>
      }
    >
      <p>{text[area]}</p>
    </Notice>
  );
}

/**
 * The one first-visit hint of the area the URL is in (spec 4.5), above the
 * screen until it is dismissed; then never again, on any device (the
 * dismissal is stored on the server through the app-wide queue). Settings
 * and the admin screen have none. No standing help text otherwise.
 */
export function AreaHint() {
  const area = hintAreaOf(usePathname());
  const { hints } = useOnboardingHints();
  if (!area || !hints.includes(area)) return null;
  return <HintNote key={area} area={area} />;
}
