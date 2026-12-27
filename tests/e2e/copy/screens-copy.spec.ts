import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { multiSentenceLines } from "../support/copy";
import { signIn } from "../support/login";
import { fixContributions, NOW, seedOwner, type Locale } from "../visual/seed";

/**
 * The last pass over the screen words (UX-4, the copy rules in DESIGN.md,
 * PO 2026-11-29): on every screen, in Japanese and in English, with records
 * and without, no visible line strings two or more sentences together, the
 * one-line notes and the shortened states read as decided, and the main moves
 * inside the content are buttons, not underlined links in a sentence.
 */

const LOCALES: Locale[] = ["ja", "en"];

const COPY = {
  ja: {
    activeHint: "セットは保存済みです",
    nutritionNote: "栄養値は参考情報です(医療診断・治療・専門家の助言の代わりではなく、完全性や適合も保証しません)。",
    goalNote: "身体目標は参考情報です(医療診断・治療・専門家の助言の代わりではありません)。",
    recordBody: "体組成を記録する",
    targets: "栄養目標",
    allExercises: "すべての種目",
    exportFirst: "先にデータをエクスポート",
    noSession: "進行中のセッションはありません",
  },
  en: {
    activeHint: "Your sets are saved",
    nutritionNote: "Nutrition values are for reference only (not medical diagnosis, treatment or advice, and not guaranteed complete or suited to you).",
    goalNote: "Body goal figures are for reference only (not medical diagnosis, treatment or advice).",
    recordBody: "Record body composition",
    targets: "Nutrition targets",
    allExercises: "All exercises",
    exportFirst: "Export data first",
    noSession: "No session in progress",
  },
} as const;

async function setLocale(page: Page, locale: Locale) {
  if (locale === "ja") return;
  const response = await page.request.patch("/api/v1/profile", {
    headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() },
    data: { version: 1, locale: "en" },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

/** Opens `path` and waits until nothing on it is loading any more. */
async function open(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await expect(page.locator("main .ui-loading")).toHaveCount(0);
}

async function expectShortLines(page: Page, path: string) {
  await open(page, path);
  expect(await multiSentenceLines(page.locator("main")), path).toEqual([]);
}

/** A link that looks and acts as a button (copy rule 4), visible. */
async function expectButtonLink(page: Page, name: string) {
  const link = page.locator("main").getByRole("link", { name, exact: true });
  await expect(link).toBeVisible();
  await expect(link).toHaveClass(/\bui-button\b/);
}

for (const locale of LOCALES) {
  test.describe(`screen words ${locale}`, () => {
    test("every screen with records: one sentence per line, the decided notes, button-shaped moves", async ({ page, context }) => {
      test.setTimeout(180_000);
      await page.clock.setFixedTime(NOW);
      await fixContributions(page);
      const { sessionId } = await seedOwner(page, context, locale);
      const copy = COPY[locale];
      const exercises = (await (await page.request.get("/api/v1/exercises")).json()) as { items: { id: string }[] };
      const templates = (await (await page.request.get("/api/v1/workout-templates")).json()) as { items: { id: string }[] };
      const foods = (await (await page.request.get(`/api/v1/foods?q=${encodeURIComponent("バナナ")}`)).json()) as { items: { id: string }[] };
      const exercise = exercises.items[0]!.id;

      await expectShortLines(page, "/today");
      const workout = page.getByTestId("today-workout");
      await expect(workout.getByText(copy.activeHint, { exact: true })).toBeVisible();
      const note = page.getByRole("note").filter({ hasText: copy.nutritionNote });
      await expect(note).toBeVisible();
      await expect(note).toHaveText(copy.nutritionNote);
      await expect(page.locator("main").getByText(copy.goalNote, { exact: true })).toBeVisible();

      await expectShortLines(page, "/progress");
      await expectButtonLink(page, copy.recordBody);
      await expectButtonLink(page, copy.targets);
      await expectButtonLink(page, copy.allExercises);
      await expect(page.getByTestId("nutrition-trend").getByText(copy.nutritionNote, { exact: true })).toBeVisible();

      await expectShortLines(page, "/settings");
      await expectButtonLink(page, copy.exportFirst);

      for (const path of [
        "/progress/body",
        "/progress/goals",
        "/workouts",
        "/workouts/history",
        "/workouts/exercises",
        `/workouts/exercises/${exercise}`,
        `/workouts/exercises/${exercise}/progress`,
        "/workouts/exercises/new",
        `/workouts/sessions/${sessionId}`,
        "/workouts/templates",
        `/workouts/templates/${templates.items[0]!.id}`,
        "/workouts/templates/new",
        "/meals",
        "/meals/foods",
        `/meals/foods/${foods.items[0]!.id}`,
        "/meals/foods/new",
        "/meals/menus",
        "/meals/menus/new",
        "/meals/targets",
        "/no-such-page",
      ]) {
        await expectShortLines(page, path);
      }
    });

    test("the screens without records: empty states are a heading and the next step", async ({ page, context }) => {
      test.setTimeout(120_000);
      await signIn(context);
      await setLocale(page, locale);
      const copy = COPY[locale];

      await expectShortLines(page, "/today");
      await expect(page.getByTestId("today-workout").getByText(copy.noSession, { exact: true })).toBeVisible();

      await expectShortLines(page, "/progress");
      await expectShortLines(page, "/progress/body");
      await expectShortLines(page, "/progress/goals");
      await expectButtonLink(page, copy.recordBody);
      for (const path of ["/settings", "/admin", "/workouts", "/workouts/history", "/workouts/templates", "/meals", "/meals/menus", "/meals/targets"]) {
        await expectShortLines(page, path);
      }
    });

    test("the login screen", async ({ page, context }) => {
      await context.addCookies([{ name: "steadum_locale", value: locale, url: process.env.E2E_BASE_URL! }]);
      await page.goto("/login");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      expect(await multiSentenceLines(page.locator("body"))).toEqual([]);
      await expect(page.getByText(locale === "ja" ? "記録は本人だけが閲覧できます。" : "Only you can see your records.", { exact: true })).toBeVisible();
    });
  });
}
