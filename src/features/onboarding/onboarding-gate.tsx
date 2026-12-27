"use client";

import { useTranslations } from "next-intl";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { useSaveAction } from "@/client/use-save-field";
import type { HintArea, IntroOutcome, OnboardingView } from "@/shared/onboarding";
import type { TimeZoneChoice } from "@/shared/profile";

import { OnboardingFlow } from "./onboarding-flow";

/** What the intro's profile step needs from the server; given only while the intro is pending. */
export type IntroData = { timeZones: readonly TimeZoneChoice[]; today: string };

type Hints = { hints: readonly HintArea[]; dismiss: (area: HintArea) => void };

const HintsContext = createContext<Hints>({ hints: [], dismiss: () => undefined });

/** The areas whose first-visit hint is still to show (`AreaHint`). */
export function useOnboardingHints(): Hints {
  return useContext(HintsContext);
}

export const INTRO_PATH = "/api/v1/onboarding/intro";

/**
 * First-run onboarding in the app frame (spec 4.5). The server reads the
 * user's state on every page load (`view`); while the intro is pending it is
 * shown in place of the app (`children`), with no navigation, until it is
 * completed or skipped. Ending it is sent through the app-wide queue and the
 * app is shown at once: a send that fails waits in the queue like any other
 * change (spec 13), and the intro shows again on the next load only if the
 * server never took it. The app opens on the URL the intro was shown on (a
 * deep link stays where it led; no request, so offline too).
 *
 * `view.round` names the current showing: ending it here hides that round
 * and is sent with it (an ending queued for an earlier round is ignored by
 * the server), and a replay from Settings (a new round, read by `router.refresh()`) shows
 * the intro and every hint again.
 */
export function OnboardingGate({ view, intro, children }: { view: OnboardingView; intro: IntroData | null; children: ReactNode }) {
  const t = useTranslations("onboarding.flow");
  const [endedRound, setEndedRound] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<{ round: string; areas: readonly HintArea[] }>({ round: view.round, areas: [] });
  if (dismissed.round !== view.round) setDismissed({ round: view.round, areas: [] });
  const ending = useRef<{ outcome: IntroOutcome; round: string }>({ outcome: "completed", round: view.round });
  const end = useSaveAction({
    slot: "onboarding.intro",
    label: t("endLabel"),
    request: () => ({ method: "POST", path: INTRO_PATH, body: ending.current }),
  });
  const showIntro = view.introPending && intro !== null && endedRound !== view.round;

  // Once the intro has ended here, focus starts at the app's main content, not on a removed button.
  const focusMain = useRef(false);
  useEffect(() => {
    if (showIntro || !focusMain.current) return;
    focusMain.current = false;
    document.getElementById("main")?.focus({ preventScroll: true });
  }, [showIntro]);

  const onEnd = (how: IntroOutcome) => {
    ending.current = { outcome: how, round: view.round };
    end.run();
    focusMain.current = true;
    setEndedRound(view.round);
  };

  const hints: Hints = {
    hints: view.hints.filter((area) => !dismissed.areas.includes(area)),
    dismiss: (area) => setDismissed((current) => ({ round: current.round, areas: [...current.areas, area] })),
  };

  return (
    <HintsContext.Provider value={hints}>
      {showIntro ? <OnboardingFlow key={view.round} timeZones={intro.timeZones} today={intro.today} onEnd={onEnd} /> : children}
    </HintsContext.Provider>
  );
}
