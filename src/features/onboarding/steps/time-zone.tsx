"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { apiFetch } from "@/client/api";
import { useDayText } from "@/client/use-day-text";
import { useOwnerToday } from "@/client/use-owner-today";
import { PROFILE_QUERY, TimeZoneField } from "@/features/settings";
import type { LogFocus } from "@/shared/onboarding";
import type { Profile, TimeZoneChoice } from "@/shared/profile";
import { Button, Loading, Unavailable } from "@/ui";

import { OwnMaps } from "./maps";

const noSubscription = () => () => undefined;

/** The browser's time zone, the step's starting value (spec 4.5); none in the server render. */
function useBrowserTimeZone(): string | undefined {
  return useSyncExternalStore(
    noSubscription,
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    () => undefined,
  );
}

const strong = (chunks: ReactNode) => <strong>{chunks}</strong>;

/**
 * Step 4 (spec 4.5): the time zone, one plain row (its name and today in it). Change opens the Settings field
 * in its place: search, select, and the profile's own autosave and states. The field is mounted from the start
 * (hidden until Change), so a profile never saved before is saved with the browser's zone when the step is
 * shown, as the Settings field does with a suggestion; if that save needs the user (refused, failed, in
 * conflict), the field is shown with its state, as if Change had been pressed. The preview's map and caption follow the saved zone:
 * a save re-renders the route in the new zone, and today moves with it.
 */
export function TimeZoneStep({ timeZones, today, focus }: { timeZones: readonly TimeZoneChoice[]; today: string; focus: LogFocus | null }) {
  const t = useTranslations("onboarding.flow");
  const ts = useTranslations("settings");
  const dayText = useDayText();
  const ownerToday = useOwnerToday(today);
  const browserZone = useBrowserTimeZone();
  // Change opens the field and moves focus into it; a pre-save that needs the user only shows it (focus stays).
  const [open, setOpen] = useState<"closed" | "pressed" | "shown">("closed");
  const field = useRef<HTMLDivElement>(null);
  const profile = useQuery({
    queryKey: PROFILE_QUERY,
    queryFn: async () => (await apiFetch<Profile>({ method: "GET", path: "/api/v1/profile" })).data,
  });
  // The pressed Change is gone: focus goes to the field's search box.
  useEffect(() => {
    if (open === "pressed") field.current?.querySelector<HTMLElement>("input")?.focus();
  }, [open]);
  const date = dayText(ownerToday);

  let controls: ReactNode;
  if (profile.isPending) controls = <Loading />;
  else if (profile.isError && !profile.data) controls = <Unavailable headingLevel={2} onRetry={() => void profile.refetch()} />;
  else {
    const data = profile.data!;
    controls = (
      <>
        <div className="onb-tz__row" hidden={open !== "closed"}>
          <div className="onb-tz__text">
            <span className="onb-tz__label">{ts("timeZone")}</span>
            <span className="onb-tz__value">{data.timezone}</span>
            <span className="onb-tz__today">{t("timeZone.today", { date })}</span>
          </div>
          <Button variant="secondary" className="onb-tz__change" onClick={() => setOpen("pressed")}>
            {t("timeZone.change")}
          </Button>
        </div>
        <div ref={field} className="onb-tz__field" hidden={open === "closed"}>
          <TimeZoneField
            profile={data}
            choices={timeZones}
            today={today}
            suggested={data.version === 1 ? browserZone : undefined}
            onAttention={() => setOpen((now) => (now === "closed" ? "shown" : now))}
          />
        </div>
      </>
    );
  }

  return (
    <>
      <div className="onb-controls onb-tz">{controls}</div>
      <div className="onb-preview">
        <OwnMaps kinds={[focus === "meals" ? "meals" : "workouts"]} today={ownerToday} caption={t.rich("timeZone.caption", { date, strong })} />
      </div>
    </>
  );
}
