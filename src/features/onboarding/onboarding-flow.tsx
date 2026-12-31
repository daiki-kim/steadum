"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type ReactNode } from "react";

import type { IntroOutcome, LogFocus } from "@/shared/onboarding";
import type { TimeZoneChoice } from "@/shared/profile";
import { Button, Logo, Reveal, Stepper } from "@/ui";

import { FinishStep, type FinishAction } from "./steps/finish";
import { TimeZoneStep } from "./steps/time-zone";
import { TryMealStep } from "./steps/try-meal";
import { TryWorkoutStep } from "./steps/try-workout";
import { WelcomeStep } from "./steps/welcome";

import "./onboarding.css";

export type IntroStep = "welcome" | "tryWorkout" | "tryMeal" | "timeZone" | "finish";

/**
 * The five steps (spec 4.5) in the order the answer gives: the area chosen in step 1 is tried first (Meals puts
 * the meal sample at 2; Workouts, Both and unanswered the workout one). Both samples are always shown.
 */
export function introSteps(focus: LogFocus | null): readonly IntroStep[] {
  return focus === "meals" ? ["welcome", "tryMeal", "tryWorkout", "timeZone", "finish"] : ["welcome", "tryWorkout", "tryMeal", "timeZone", "finish"];
}

/** How the intro ended: the outcome, the answer of step 1 (`null` unanswered), and what step 5 asked for next. */
export type IntroEnd = { outcome: IntroOutcome; focus: LogFocus | null; then?: "start" | "meals" };

/**
 * The intro after the first sign-up (spec 4.5): one step at a time, Skip on every step, Back from the second.
 * Moving between steps puts focus on the new step's heading. Next to a step not yet shown in this round plays
 * the intro-step moment (Moments E1: the stepper's segment fills and the step's parts are revealed in order),
 * and on the last step the payoff (E2, its sample map); step 1, Back and a revisit are always at rest. What has
 * been shown is kept in memory for the life of the flow (a replay is a new round, so a new flow).
 */
export function OnboardingFlow({
  timeZones,
  today,
  focus: stored,
  onEnd,
}: {
  timeZones: readonly TimeZoneChoice[];
  today: string;
  /** The stored answer: a replay starts from it. */
  focus: LogFocus | null;
  onEnd: (end: IntroEnd) => void;
}) {
  const t = useTranslations("onboarding.flow");
  const tTry = useTranslations("onboardingTry");
  const [focus, setFocus] = useState<LogFocus | null>(stored);
  const [at, setAt] = useState<{ index: number; play: boolean }>({ index: 0, play: false });
  const shown = useRef(new Set<IntroStep>(["welcome"]));
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current) heading.current?.focus();
  }, [at]);

  const steps = introSteps(focus);
  const index = at.index;
  const step = steps[index]!;
  const go = (next: number, forward: boolean) => {
    const target = steps[next]!;
    const play = forward && !shown.current.has(target);
    shown.current.add(target);
    moved.current = true;
    setAt({ index: next, play });
  };
  const finish = (action: FinishAction) =>
    onEnd({ outcome: "completed", focus, ...(action === "start" ? { then: "start" as const } : action === "meals" ? { then: "meals" as const } : {}) });

  const copy: Record<IntroStep, { title: string; body: string }> = {
    welcome: { title: t("welcome.title"), body: t("welcome.body") },
    tryWorkout: { title: tTry("workout.title"), body: tTry("sampleLine") },
    tryMeal: { title: tTry("meal.title"), body: tTry("sampleLine") },
    timeZone: { title: t("timeZone.title"), body: t("timeZone.body") },
    finish: { title: t("finish.title"), body: t("finish.body") },
  };
  const parts: Record<IntroStep, () => ReactNode> = {
    welcome: () => <WelcomeStep today={today} focus={focus} onFocus={setFocus} />,
    tryWorkout: () => <TryWorkoutStep today={today} />,
    tryMeal: () => <TryMealStep today={today} />,
    timeZone: () => <TimeZoneStep timeZones={timeZones} today={today} focus={focus} />,
    finish: () => <FinishStep today={today} focus={focus} play={at.play} onAction={finish} />,
  };

  return (
    <div className="onb" data-step={step}>
      <header className="onb-top">
        <Logo size={24} />
        <Button variant="ghost" className="onb-skip" onClick={() => onEnd({ outcome: "skipped", focus })}>
          {t("skip")}
        </Button>
      </header>
      <main id="main" className="onb-main" tabIndex={-1} aria-label={t("label")}>
        {/* Its children are the panel's own grid items (onboarding.css), revealed in order on E1. */}
        <Reveal key={step} play={at.play} className="onb-reveal">
          <Stepper step={index + 1} total={steps.length} play={at.play} />
          <h1 ref={heading} className="onb-title" tabIndex={-1}>
            {copy[step].title}
          </h1>
          <p className="onb-body">{copy[step].body}</p>
          {parts[step]()}
        </Reveal>
        <div className="onb-actions">
          {index > 0 ? (
            <Button variant="secondary" onClick={() => go(index - 1, false)}>
              {t("back")}
            </Button>
          ) : null}
          {step === "finish" ? null : (
            <Button variant="primary" className="onb-next" onClick={() => go(index + 1, true)}>
              {index === 0 ? t("start") : t("next")}
            </Button>
          )}
        </div>
      </main>
    </div>
  );
}
