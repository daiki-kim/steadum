"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";

import { apiFetch } from "@/client/api";
import { ActivityFactorField, BirthDateField, BmrSexField, HeightField, PROFILE_QUERY, TimeZoneField } from "@/features/settings";
import type { IntroOutcome } from "@/shared/onboarding";
import type { Profile, TimeZoneChoice } from "@/shared/profile";
import { Button, Icon, Loading, Logo, Unavailable, type IconName } from "@/ui";

import "./onboarding.css";

/** Welcome, the profile essentials, then the four areas in three steps (spec 4.5). */
export const INTRO_STEPS = ["welcome", "profile", "today", "record", "progress"] as const;
type Step = (typeof INTRO_STEPS)[number];

const STEP_ICONS: Partial<Record<Step, readonly IconName[]>> = {
  today: ["today"],
  record: ["workouts", "meals"],
  progress: ["progress"],
};

const noSubscription = () => () => undefined;

/** The browser's time zone, the profile step's starting value (spec 4.5); none in the server render. */
function useBrowserTimeZone(): string | undefined {
  return useSyncExternalStore(
    noSubscription,
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    () => undefined,
  );
}

/**
 * The profile essentials (spec 4.5): the Settings fields themselves, each
 * saved on its own as it changes (autosave, validation, conflicts), so a
 * field left empty is simply not sent. A profile never saved before starts
 * from the browser's time zone, saved like a choice.
 */
function ProfileStep({ timeZones, today }: { timeZones: readonly TimeZoneChoice[]; today: string }) {
  const browserZone = useBrowserTimeZone();
  const profile = useQuery({
    queryKey: PROFILE_QUERY,
    queryFn: async () => (await apiFetch<Profile>({ method: "GET", path: "/api/v1/profile" })).data,
  });
  if (profile.isPending) return <Loading />;
  if (profile.isError) return <Unavailable onRetry={() => void profile.refetch()} />;
  const data = profile.data;
  return (
    <div className="onb-profile">
      <TimeZoneField profile={data} choices={timeZones} today={today} suggested={data.version === 1 ? browserZone : undefined} />
      <HeightField profile={data} />
      <BirthDateField profile={data} />
      <BmrSexField profile={data} />
      <ActivityFactorField profile={data} />
    </div>
  );
}

/**
 * The intro after the first sign-up (spec 4.5): one step at a time, Skip on
 * every step, Back from the second. Moving between steps puts focus on the
 * new step's heading, so keyboard and screen-reader users start reading it;
 * nothing moves or fades (DESIGN.md Motion: navigation is not animated).
 */
export function OnboardingFlow({ timeZones, today, onEnd }: { timeZones: readonly TimeZoneChoice[]; today: string; onEnd: (outcome: IntroOutcome) => void }) {
  const t = useTranslations("onboarding.flow");
  const [index, setIndex] = useState(0);
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current) heading.current?.focus();
  }, [index]);
  const go = (next: number) => {
    moved.current = true;
    setIndex(next);
  };

  const step = INTRO_STEPS[index]!;
  const last = index === INTRO_STEPS.length - 1;
  const copy: Record<Step, { title: string; body: string }> = {
    welcome: { title: t("welcome.title"), body: t("welcome.body") },
    profile: { title: t("profile.title"), body: t("profile.body") },
    today: { title: t("today.title"), body: t("today.body") },
    record: { title: t("record.title"), body: t("record.body") },
    progress: { title: t("progress.title"), body: t("progress.body") },
  };
  const icons = STEP_ICONS[step];

  return (
    <div className="onb" data-step={step}>
      <header className="onb-header">
        <Logo size={24} />
        <Button variant="ghost" className="onb-skip" onClick={() => onEnd("skipped")}>
          {t("skip")}
        </Button>
      </header>
      <main id="main" className="onb-main" tabIndex={-1} aria-label={t("label")}>
        <div className="onb-step">
          <p className="onb-count">{t("stepCount", { step: index + 1, total: INTRO_STEPS.length })}</p>
          {icons ? (
            <p className="onb-icons" aria-hidden="true">
              {icons.map((name) => (
                <Icon key={name} name={name} />
              ))}
            </p>
          ) : null}
          <h1 ref={heading} id={headingId} className="onb-title" tabIndex={-1}>
            {copy[step].title}
          </h1>
          <p className="onb-body">{copy[step].body}</p>
          {step === "profile" ? <ProfileStep timeZones={timeZones} today={today} /> : null}
        </div>
        <div className="onb-actions">
          {index > 0 ? (
            <Button variant="secondary" onClick={() => go(index - 1)}>
              {t("back")}
            </Button>
          ) : null}
          <Button variant="primary" className="onb-next" onClick={() => (last ? onEnd("completed") : go(index + 1))}>
            {index === 0 ? t("start") : last ? t("finish") : t("next")}
          </Button>
        </div>
      </main>
    </div>
  );
}
