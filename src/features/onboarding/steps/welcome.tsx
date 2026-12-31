"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useId, type ReactNode } from "react";

import { useDayText } from "@/client/use-day-text";
import { useOwnerToday } from "@/client/use-owner-today";
import { CONTRIBUTIONS_QUERY_KEY, fetchContributions } from "@/features/heatmap";
import { contributionLevel, type ContributionKind } from "@/shared/contributions";
import { LOG_FOCUSES, type LogFocus } from "@/shared/onboarding";
import { ContributionGrid, Loading, Unavailable } from "@/ui";

/** The area class of a map: the workout accent (green) or the meal accent (sky) for its squares, ring and line. */
export const mapArea = (kind: ContributionKind) => (kind === "meals" ? "ui-area--meal" : "ui-area--workout");

/** The maps the first step shows for an answer: both until one area is chosen (unanswered reads as Both). */
export function mapsFor(focus: LogFocus | null): readonly ContributionKind[] {
  if (focus === "workouts") return ["workouts"];
  if (focus === "meals") return ["meals"];
  return ["workouts", "meals"];
}

/** A map's caption: the 継続マップ title of the heatmap, reused. */
export function useMapTitle(): (kind: ContributionKind) => string {
  const t = useTranslations("heatmap");
  return (kind) => (kind === "meals" ? t("meals.title") : t("workouts.title"));
}

/**
 * The user's own 継続マップ (real data, so no sample chip), one per kind: the shared grid fitted to the
 * preview's width, today ringed in the area accent, and the static Pulse line under the last one with its peak
 * over today's column. Under the maps, `caption` (a line naming today).
 */
export function OwnMaps({ kinds, today, caption }: { kinds: readonly ContributionKind[]; today: string; caption: ReactNode }) {
  const t = useTranslations("heatmap");
  const title = useMapTitle();
  const query = useQuery({ queryKey: CONTRIBUTIONS_QUERY_KEY, queryFn: fetchContributions });
  if (query.isPending) return <Loading label={t("loading")} />;
  if (query.isError && !query.data) return <Unavailable headingLevel={2} onRetry={() => void query.refetch()} />;
  const data = query.data!;
  return (
    <>
      {kinds.map((kind, index) => {
        const counts = new Map(data[kind].map((day) => [day.date, day.count]));
        return (
          <div key={kind} className={`onb-map ${mapArea(kind)}`} data-kind={kind}>
            <p className="onb-map__title">{title(kind)}</p>
            <ContributionGrid weeks="fit" today={today} levelOf={(date) => contributionLevel(kind, counts.get(date) ?? 0)} pulse={index === kinds.length - 1} />
          </div>
        );
      })}
      <p className="onb-caption">{caption}</p>
    </>
  );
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
              <span>{labels[value]}</span>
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
