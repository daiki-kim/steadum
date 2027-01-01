"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { CONTRIBUTION_KINDS, type ContributionKind } from "@/shared/contributions";
import { Card, Loading, Unavailable } from "@/ui";

import { ContributionHeatmap } from "./contribution-heatmap";
import { useOwnChange } from "./own-change";
import { CONTRIBUTIONS_QUERY_KEY, fetchContributions } from "./queries";

import "./heatmap.css";

export type ContributionMapsProps = {
  /** Which maps to show, in order (the Today screen may show one). */
  kinds?: readonly ContributionKind[];
  /** Level of each map's heading. */
  headingLevel?: 2 | 3;
};

/**
 * The consistency map read surface (spec 11): loads `/api/v1/contributions` once and
 * shows one card per kind, with the loading and unavailable states of
 * DESIGN.md States. A map with no records shows what to record next. Today's square fades only on the
 * first read after the user's own save (useOwnChange, GAP-19).
 */
export function ContributionMaps({ kinds = CONTRIBUTION_KINDS, headingLevel = 2 }: ContributionMapsProps) {
  const t = useTranslations("heatmap");
  const query = useQuery({ queryKey: CONTRIBUTIONS_QUERY_KEY, queryFn: fetchContributions });
  // One flag for both kinds (one read carries both): the read after a meals save may also fade a workout square
  // another device changed in between. Rare, and accepted (GAP-19).
  const ownChange = useOwnChange();

  if (query.isPending) return <Loading label={t("loading")} />;
  if (query.isError && !query.data) return <Unavailable headingLevel={headingLevel} onRetry={() => void query.refetch()} />;

  const data = query.data!;
  return (
    <div className="hm-maps">
      {kinds.map((kind) => (
        <Card key={kind} className="hm-maps__card">
          <ContributionHeatmap kind={kind} today={data.today} days={data[kind]} headingLevel={headingLevel} ownChange={ownChange} />
        </Card>
      ))}
      {/* A failed refetch keeps the last maps on screen and offers another try. */}
      {query.isError ? <Unavailable headingLevel={headingLevel} onRetry={() => void query.refetch()} /> : null}
    </div>
  );
}
