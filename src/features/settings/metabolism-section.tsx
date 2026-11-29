"use client";

import { useQuery } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import type { MouseEvent } from "react";

import { apiFetch } from "@/client/api";
import { BODY_QUERY_KEY } from "@/features/body";
import type { BodyRecordList } from "@/shared/body";
import { computeMetabolism, type MetabolismInputKey } from "@/shared/metabolism";
import type { Profile } from "@/shared/profile";
import { Card, Loading, Unavailable } from "@/ui";

import { BODY_FIELD_IDS } from "./profile-fields";

import "./metabolism.css";

/**
 * Under the body composition key on purpose (as B-031's goals): every body record save or
 * correction invalidates `BODY_QUERY_KEY`, so BMR/TDEE follow the newest
 * weight (spec 17.3) without the body screens knowing about this section.
 */
export const latestBodyKey = [...BODY_QUERY_KEY, "latest"] as const;

async function fetchLatestBody(): Promise<BodyRecordList> {
  return (await apiFetch<BodyRecordList>({ method: "GET", path: "/api/v1/body-records?limit=1" })).data;
}

/**
 * Moves focus to the settings input a missing item names (the checked radio
 * of a segmented control), so keyboard and screen-reader users land on it, not
 * just scroll past it. The `href` stays for opening in a new tab.
 */
function focusField(event: MouseEvent<HTMLAnchorElement>, id: string) {
  const target = document.getElementById(id);
  if (!target) return;
  const focusable = target.matches("input, select, textarea, button") ? target : target.querySelector<HTMLElement>('[role="radio"][tabindex="0"], input');
  if (!focusable) return;
  event.preventDefault();
  focusable.focus();
  focusable.scrollIntoView({ block: "center" });
}

function MissingLink({ item }: { item: MetabolismInputKey }) {
  const t = useTranslations("metabolism");
  const label = t(`missing_${item}`);
  if (item === "weightKg") {
    // Another screen (Body): a move, so a button-shaped link (copy guidelines 4, UX-4).
    return (
      <Link className="ui-button ui-button--secondary" href="/progress/body">
        {label}
      </Link>
    );
  }
  const id = BODY_FIELD_IDS[item];
  return (
    <a className="settings-metabolism__link" href={`#${id}`} onClick={(event) => focusField(event, id)}>
      {label}
    </a>
  );
}

/**
 * BMR & TDEE reference values (spec 10): computed here from the profile and the newest
 * body record, never written anywhere (not to the daily nutrition targets).
 * Missing inputs are listed with a way to each (spec 17.3); the spec 15
 * disclaimer is always shown.
 */
export function MetabolismSection({ profile }: { profile: Profile }) {
  const t = useTranslations("metabolism");
  const tSettings = useTranslations("settings");
  const format = useFormatter();
  const latest = useQuery({ queryKey: latestBodyKey, queryFn: fetchLatestBody });

  const kcal = (value: number) => t("kcalPerDay", { value: format.number(value, { maximumFractionDigits: 0 }) });
  const number = (value: number) => format.number(value, { maximumFractionDigits: 2 });
  const date = (local: string) => format.dateTime(new Date(`${local}T00:00:00Z`), { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" });

  let content;
  if (latest.isPending) {
    content = <Loading />;
  } else if (!latest.data) {
    content = <Unavailable description={t("weightUnavailable")} onRetry={() => void latest.refetch()} />;
  } else {
    const record = latest.data.items[0] ?? null;
    const result = computeMetabolism({
      weightKg: record?.weightKg ?? null,
      heightCm: profile.heightCm,
      birthDate: profile.birthDate,
      bmrSex: profile.bmrSex,
      activityFactor: profile.activityFactor,
      today: latest.data.today,
    });
    content = (
      <>
        {result.bmr !== null && record && profile.heightCm !== null && profile.bmrSex !== null && result.ageYears !== null ? (
          <>
            <dl className="settings-metabolism__figures">
              <div className="settings-metabolism__figure">
                <dt>{t("bmr")}</dt>
                <dd data-testid="metabolism-bmr">{kcal(result.bmr)}</dd>
              </div>
              {result.tdee !== null ? (
                <div className="settings-metabolism__figure">
                  <dt>{t("tdee")}</dt>
                  <dd data-testid="metabolism-tdee">{kcal(result.tdee)}</dd>
                </div>
              ) : null}
            </dl>
            <p className="settings-metabolism__basis" data-testid="metabolism-basis">
              {t(profile.activityFactor === null ? "basisNoFactor" : "basis", {
                weight: number(record.weightKg),
                date: date(record.date),
                height: number(profile.heightCm),
                age: result.ageYears,
                sex: tSettings(`sex_${profile.bmrSex}`),
                factor: profile.activityFactor === null ? "" : number(profile.activityFactor),
              })}
            </p>
            <p className="ui-field__hint">{t("formula")}</p>
          </>
        ) : null}
        {result.implausible ? (
          <p className="settings-metabolism__notice" role="status">
            {t("implausible")}
          </p>
        ) : null}
        {result.missing.length > 0 ? (
          <div className="settings-metabolism__missing" data-testid="metabolism-missing">
            <p className="settings-metabolism__notice">{t(result.bmr === null ? "missingLead" : "missingTdeeLead")}</p>
            {/* The inputs on this screen as a list of jumps; the weight, recorded elsewhere, as a button after it. */}
            {result.missing.some((item) => item !== "weightKg") ? (
              <ul>
                {result.missing
                  .filter((item) => item !== "weightKg")
                  .map((item) => (
                    <li key={item}>
                      <MissingLink item={item} />
                    </li>
                  ))}
              </ul>
            ) : null}
            {result.missing.includes("weightKg") ? (
              <p className="settings-metabolism__record">
                <MissingLink item="weightKg" />
              </p>
            ) : null}
          </div>
        ) : null}
        {/* A failed refetch keeps the last figures but says they may be out of date. */}
        {latest.isError ? <Unavailable description={t("weightUnavailable")} onRetry={() => void latest.refetch()} /> : null}
      </>
    );
  }

  return (
    <Card title={t("title")} region data-testid="metabolism-section">
      {content}
      <p className="ui-field__hint">{t("notApplied")}</p>
      <p className="settings-metabolism__disclaimer">{t("disclaimer")}</p>
    </Card>
  );
}
