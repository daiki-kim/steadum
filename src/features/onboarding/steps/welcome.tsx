"use client";

import { useTranslations } from "next-intl";
import { useId, type ReactNode } from "react";

import { useDayText } from "@/client/use-day-text";
import { useOwnerToday } from "@/client/use-owner-today";
import type { ContributionKind } from "@/shared/contributions";
import { LOG_FOCUSES, type LogFocus } from "@/shared/onboarding";

import { OwnMaps } from "./maps";

/** The maps the first step shows for an answer: both until one area is chosen (unanswered reads as Both). */
export function mapsFor(focus: LogFocus | null): readonly ContributionKind[] {
  if (focus === "workouts") return ["workouts"];
  if (focus === "meals") return ["meals"];
  return ["workouts", "meals"];
}

const strong = (chunks: ReactNode) => <strong>{chunks}</strong>;

/**
 * Step 1 (spec 4.5): what the user will log most, optional. Nothing is preselected (a replay preselects the
 * stored answer); the native radios give one tab stop, arrows that move and select, and Space. The checked
 * option leads with ✓, so the state is never colour alone. The maps follow the answer.
 */
export function WelcomeStep({ today, focus, onFocus }: { today: string; focus: LogFocus | null; onFocus: (focus: LogFocus) => void }) {
  const t = useTranslations("onboarding.flow");
  const nav = useTranslations("nav");
  const dayText = useDayText();
  const ownerToday = useOwnerToday(today);
  const name = useId();
  const labels: Record<LogFocus, string> = { workouts: nav("workouts"), meals: nav("meals"), both: t("welcome.both") };
  return (
    <>
      <fieldset className="onb-controls onb-focus">
        <legend className="onb-label">{t("welcome.question")}</legend>
        <div className="onb-focus__options">
          {LOG_FOCUSES.map((value) => (
            <label key={value} className="onb-focus__option" data-checked={focus === value ? "" : undefined}>
              <input type="radio" className="onb-focus__input" name={name} value={value} checked={focus === value} onChange={() => onFocus(value)} />
              {focus === value ? (
                <span className="onb-focus__mark" aria-hidden="true">
                  ✓
                </span>
              ) : null}
              <span className="onb-focus__label">{labels[value]}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="onb-preview">
        <OwnMaps kinds={mapsFor(focus)} today={ownerToday} caption={t.rich("welcome.from", { date: dayText(ownerToday), strong })} />
      </div>
    </>
  );
}
