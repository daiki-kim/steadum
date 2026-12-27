"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { useSaveAction } from "@/client/use-save-field";
import { Button, Card } from "@/ui";
import { SaveStatus } from "@/ui/save";

import "./onboarding.css";

export const REPLAY_PATH = "/api/v1/onboarding/replay";

/**
 * Settings' "show the intro again" (spec 4.5, 12.1): starts a new round on
 * the server (the intro and every area hint again), then re-reads the frame,
 * which shows the intro in place of the app.
 */
export function OnboardingReplay() {
  const t = useTranslations("onboarding.replay");
  const router = useRouter();
  const replay = useSaveAction({
    slot: "onboarding.replay",
    label: t("label"),
    request: { method: "POST", path: REPLAY_PATH },
    onSaved: () => router.refresh(),
  });
  return (
    <Card title={t("title")} region>
      <div className="onb-replay">
        <Button variant="secondary" busy={replay.state === "saving"} onClick={replay.run}>
          {t("action")}
        </Button>
        <SaveStatus state={replay.state === "saved" ? "idle" : replay.state} label={t("label")} reason={replay.reason} onRetry={replay.retry} onDiscard={replay.discard} />
      </div>
    </Card>
  );
}
