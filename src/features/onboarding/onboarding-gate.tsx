"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { requestPendingStart, useDropPendingStartAway } from "@/client/pending-start";
import { useSaveAction } from "@/client/use-save-field";
import { MEALS_HREF } from "@/features/meals";
import type { FirstRecords, HintArea, IntroOutcome, LogFocus, OnboardingView } from "@/shared/onboarding";
import type { TimeZoneChoice } from "@/shared/profile";

import { useFollowFirstRecords } from "./first-records-query";
import { OnboardingFlow, type IntroEnd } from "./onboarding-flow";

/** What the intro's time-zone step needs from the server; given only while the intro is pending. */
export type IntroData = { timeZones: readonly TimeZoneChoice[]; today: string };

type Hints = {
  hints: readonly HintArea[];
  dismiss: (area: HintArea) => void;
  /** What Today's first-records card reads from the frame's view (ONB-7): the round, the stored answer and the pair. */
  round: string;
  focus: LogFocus | null;
  firstRecords: FirstRecords | null;
};

const HintsContext = createContext<Hints>({ hints: [], dismiss: () => undefined, round: "none", focus: null, firstRecords: null });

/** The areas whose first-visit hint is still to show (`AreaHint`), and what Today's card shows. */
export function useOnboardingHints(): Hints {
  return useContext(HintsContext);
}

/**
 * Whether Today's 最初の記録 card (E5) is up: while it is, it is Today's one acknowledgement of a first record
 * (AI-16), so Today's parts show no first-record mark of their own (E4, MOTION-3). AreaHint shows the card iff
 * "today" is an undismissed hint.
 */
export function useFirstRecordsCardShown(): boolean {
  return useOnboardingHints().hints.includes("today");
}

export const INTRO_PATH = "/api/v1/onboarding/intro";

const TODAY_HREF = "/today";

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
 *
 * The answer of the first step is sent with the ending only when it was given (unanswered omits it, so the
 * server keeps what it stored). The last step's first-record actions end the round as completed and then
 * open their screen: Log a meal opens the meals screen, and Start an empty session hands a one-shot start to
 * the Today screen in memory (src/client/pending-start.ts), which starts it with its own busy, failure and
 * conflict handling; the gate drops a start Today has not taken once another screen is shown.
 */
export function OnboardingGate({ view, intro, children }: { view: OnboardingView; intro: IntroData | null; children: ReactNode }) {
  const t = useTranslations("onboarding.flow");
  const [endedRound, setEndedRound] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<{ round: string; areas: readonly HintArea[] }>({ round: view.round, areas: [] });
  if (dismissed.round !== view.round) setDismissed({ round: view.round, areas: [] });
  const router = useRouter();
  // A start the last step asked for lasts only for the navigation to Today it began.
  useDropPendingStartAway();
  // Today's first-records card stays right across the app: the user's own records re-read its pair (ONB-7).
  useFollowFirstRecords(view, dismissed.round === view.round && dismissed.areas.includes("today"));
  const ending = useRef<{ outcome: IntroOutcome; round: string; focus?: LogFocus }>({ outcome: "completed", round: view.round });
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

  const onEnd = ({ outcome, focus, then }: IntroEnd) => {
    ending.current = { outcome, round: view.round, ...(focus === null ? {} : { focus }) };
    end.run();
    // Before the app renders: Today, shown at once when the intro was on it, takes the start on its first render.
    if (then === "start") requestPendingStart();
    focusMain.current = true;
    setEndedRound(view.round);
    if (then === "start") router.push(TODAY_HREF);
    else if (then === "meals") router.push(MEALS_HREF);
  };

  const hints: Hints = {
    hints: view.hints.filter((area) => !dismissed.areas.includes(area)),
    dismiss: (area) => setDismissed((current) => ({ round: current.round, areas: [...current.areas, area] })),
    round: view.round,
    focus: view.focus,
    firstRecords: view.firstRecords,
  };

  return (
    <HintsContext.Provider value={hints}>
      {showIntro ? <OnboardingFlow key={view.round} timeZones={intro.timeZones} today={intro.today} focus={view.focus} onEnd={onEnd} /> : children}
    </HintsContext.Provider>
  );
}
