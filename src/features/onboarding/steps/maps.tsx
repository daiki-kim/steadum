"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { CONTRIBUTIONS_QUERY_KEY, fetchContributions, useOwnChange } from "@/features/heatmap";
import { contributionLevel, type ContributionKind } from "@/shared/contributions";
import { ContributionGrid, Loading, Unavailable } from "@/ui";

/* The maps the intro's steps share (ONB-4): step 1 and step 4 show the owner's own, step 5 a sample in the same frame. */

/** The area class of a map: the workout accent (green) or the meal accent (sky) for its squares, ring and line. */
export const mapArea = (kind: ContributionKind) => (kind === "meals" ? "ui-area--meal" : "ui-area--workout");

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
  // The same server read as the real maps: today's square fades only on the first read after the user's own save (GAP-19).
  const ownChange = useOwnChange();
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
            <ContributionGrid weeks="fit" today={today} levelOf={(date) => contributionLevel(kind, counts.get(date) ?? 0)} ownChange={ownChange} pulse={index === kinds.length - 1} />
          </div>
        );
      })}
      <p className="onb-caption">{caption}</p>
    </>
  );
}
