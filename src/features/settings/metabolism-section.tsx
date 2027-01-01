"use client";

import { useQuery } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { type ReactNode, useState } from "react";

import { apiFetch } from "@/client/api";
import { BODY_QUERY_KEY } from "@/features/body";
import type { BodyRecordList } from "@/shared/body";
import { computeMetabolism, type Metabolism, type MetabolismInputKey } from "@/shared/metabolism";
import type { Profile } from "@/shared/profile";
import { formatDay } from "@/shared/time";
import { Card, ChangedFigure, Loading, Unavailable } from "@/ui";

import "./metabolism.css";

/**
 * Under the body composition key on purpose (as B-031's goals): every body record save or
 * correction invalidates `BODY_QUERY_KEY`, so BMR/TDEE follow the newest
 * weight (spec 17.3) without the body screens knowing about this section.
 */
export const latestBodyKey = [...BODY_QUERY_KEY, "latest"] as const;

export async function fetchLatestBody(): Promise<BodyRecordList> {
  return (await apiFetch<BodyRecordList>({ method: "GET", path: "/api/v1/body-records?limit=1" })).data;
}

/** BMR/TDEE of a profile and the newest body record (the Settings list's value line reads it too). */
export function metabolismOf(profile: Profile, latest: BodyRecordList): Metabolism {
  return computeMetabolism({
    weightKg: latest.items[0]?.weightKg ?? null,
    heightCm: profile.heightCm,
    birthDate: profile.birthDate,
    bmrSex: profile.bmrSex,
    activityFactor: profile.activityFactor,
    today: latest.today,
  });
}

/**
 * The missing inputs in field order, one phrase: ja 「身長・体重」, en "height and weight". Each item is kept on
 * one line (「BMR 計算用の性別」 never breaks inside); the text read is the plain phrase.
 */
function useItemList() {
  const t = useTranslations("metabolism");
  return (items: readonly MetabolismInputKey[]): ReactNode[] =>
    items.flatMap((item, index) => {
      const name = (
        <span key={item} className="settings-metabolism__item">
          {t(`item_${item}`)}
        </span>
      );
      if (index === 0) return [name];
      return [index === items.length - 1 ? t("itemLastSeparator") : t("itemSeparator"), name];
    });
}

/** A message around one placeholder filled with nodes: the text before and after it, with the nodes between. */
function around(message: (values: { items: string }) => string, nodes: ReactNode[]): ReactNode {
  const mark = "\u{e000}";
  const [before = "", after = ""] = message({ items: mark }).split(mark);
  return (
    <>
      {before}
      {nodes}
      {after}
    </>
  );
}

/**
 * One figure as a tile, label over figure (DESIGN-6): the number fades in when the user's own save changes it
 * (ChangedFigure), the unit is muted.
 */
function Figure({ label, value, testId }: { label: string; value: number; testId: string }) {
  const t = useTranslations("metabolism");
  const format = useFormatter();
  const figure = format.number(value, { maximumFractionDigits: 0 });
  const whole = t("kcalPerDay", { value: figure });
  const at = whole.indexOf(figure);
  return (
    <div className="settings-metabolism__figure">
      <dt>{label}</dt>
      <dd data-testid={testId}>
        {whole.slice(0, at)}
        <ChangedFigure value={value}>{figure}</ChangedFigure>
        <span className="settings-metabolism__unit">{whole.slice(at + figure.length)}</span>
      </dd>
    </div>
  );
}

/**
 * The new figures for a polite live region, once per change: empty for the figures the card opened with
 * (a load, a re-fetch into the same values), so only the user's own change is announced.
 */
function useAnnouncement(line: string | null, ready: boolean): string {
  // `undefined` until the first answer: the figures the card opens with are not the user's change.
  const [first, setFirst] = useState<string | null | undefined>(undefined);
  if (ready && first === undefined) setFirst(line);
  return first !== undefined && line !== null && line !== first ? line : "";
}

/**
 * The BMR・TDEE result card (spec 10, DESIGN-6): computed from the profile and the newest body
 * record, never written anywhere (not to the daily nutrition targets). While inputs are missing it is
 * the empty state: a heading naming them, and one button only for the weight, which is recorded on
 * another screen (the other inputs are the fields under this card). The spec 15 disclaimer and
 * 「栄養目標には自動で反映しません」 close the card in every state.
 */
export function MetabolismSection({ profile }: { profile: Profile }) {
  const t = useTranslations("metabolism");
  const format = useFormatter();
  const itemList = useItemList();
  const latest = useQuery({ queryKey: latestBodyKey, queryFn: fetchLatestBody });

  const number = (value: number) => format.number(value, { maximumFractionDigits: 2 });
  const kcal = (value: number) => format.number(value, { maximumFractionDigits: 0 });

  const result = latest.data ? metabolismOf(profile, latest.data) : null;
  const announcement = useAnnouncement(
    result?.bmr == null ? null : result.tdee === null ? t("changedBmr", { bmr: kcal(result.bmr) }) : t("changed", { bmr: kcal(result.bmr), tdee: kcal(result.tdee) }),
    result !== null,
  );

  let content;
  if (latest.isPending) {
    content = <Loading />;
  } else if (!latest.data || !result) {
    content = <Unavailable description={t("weightUnavailable")} onRetry={() => void latest.refetch()} headingLevel={2} />;
  } else {
    const record = latest.data.items[0] ?? null;
    content = (
      <>
        {result.bmr !== null && record && result.ageYears !== null ? (
          <>
            <dl className="settings-metabolism__figures">
              <Figure label={t("bmr")} value={result.bmr} testId="metabolism-bmr" />
              {result.tdee !== null ? <Figure label={t("tdee")} value={result.tdee} testId="metabolism-tdee" /> : null}
            </dl>
            <p className="settings-metabolism__basis" data-testid="metabolism-basis">
              {t("basis", { weight: number(record.weightKg), date: formatDay(record.date), age: result.ageYears })}
            </p>
            <p className="ui-field__hint settings-metabolism__formula">{t("formula")}</p>
          </>
        ) : null}
        {result.implausible ? (
          <p className="settings-metabolism__notice" role="status">
            {t("implausible")}
          </p>
        ) : result.missing.length > 0 ? (
          <div className="ui-empty" data-testid="metabolism-missing">
            <h2 className="ui-empty__title">{around((values) => t(result.bmr === null ? "missing" : "missingTdee", values), itemList(result.missing))}</h2>
            {result.bmr === null && result.missing.includes("weightKg") ? (
              <div className="ui-empty__action">
                {/* Another screen (Body): a move, so a button-shaped link (copy guidelines 4). */}
                <Link className="ui-button ui-button--secondary" href="/progress/body">
                  {t("recordWeight")}
                </Link>
              </div>
            ) : null}
          </div>
        ) : null}
        {/* A failed refetch keeps the last figures but says they may be out of date. */}
        {latest.isError ? <Unavailable description={t("weightUnavailable")} onRetry={() => void latest.refetch()} headingLevel={2} /> : null}
      </>
    );
  }

  return (
    <Card data-testid="metabolism-section">
      {/* Mounted before any text goes in (lessons: live regions). */}
      <p className="sr-only" role="status" data-testid="metabolism-announce">
        {announcement}
      </p>
      {content}
      <div className="settings-metabolism__foot">
        <p className="ui-field__hint">{t("notApplied")}</p>
        <p className="settings-metabolism__disclaimer">{t("disclaimer")}</p>
      </div>
    </Card>
  );
}
