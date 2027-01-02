import type { Locator, Page } from "@playwright/test";
import postgres from "postgres";

import { expect, test } from "../fixtures";
import { waitForLayoutSettled } from "../support/layout";
import { fixLists, fixNews, NEWS_ID } from "../admin/support";
import { headers } from "../meals/support";
import { signIn, signUp } from "../support/login";
import { CARDIO_EXERCISE_ID, DAY, fixCardioProgress, fixContributions, fixStrengthProgress, NOW, seedCardioSession, seedOwner, STRENGTH_EXERCISE_ID, type Locale } from "./seed";

let sql: postgres.Sql | undefined;
function db(): postgres.Sql {
  const url = process.env.E2E_DATABASE_URL;
  if (!url) throw new Error("E2E_DATABASE_URL is not set; global-setup did not run");
  sql ??= postgres(url, { max: 2, onnotice: () => undefined });
  return sql;
}

/** Before the fixed day (so Today's own cards and the fixed maps do not show it): a record the card counts. */
const PAST = "2026-06-10";

/** A completed session with one working set on a past day (the first-records card's workout row). */
async function completedSession(ownerId: string) {
  const [exercise] = await db()<{ id: string }[]>`
    INSERT INTO exercises (owner_id, name, category, equipment, record_mode) VALUES (${ownerId}, 'Bench', 'chest', 'barbell', 'weighted') RETURNING id`;
  const [session] = await db()<{ id: string }[]>`
    INSERT INTO workout_sessions (owner_id, name, status, started_at, ended_at)
    VALUES (${ownerId}, 'Push', 'completed', ${`${PAST}T09:00:00Z`}, ${`${PAST}T10:00:00Z`}) RETURNING id`;
  const [entry] = await db()<{ id: string }[]>`
    INSERT INTO workout_session_exercises (owner_id, session_id, exercise_id, position, name_snapshot, record_mode_snapshot, side_multiplier_snapshot)
    VALUES (${ownerId}, ${session!.id}, ${exercise!.id}, 0, 'Bench', 'weighted', 1) RETURNING id`;
  await db()`INSERT INTO workout_sets (owner_id, session_exercise_id, position, weight_kg, reps) VALUES (${ownerId}, ${entry!.id}, 0, 60, 8)`;
}

/** A food entry on a past day (the first-records card's meal row). */
async function pastMeal(page: Page) {
  const foods = (await (await page.request.get(`/api/v1/foods?q=${encodeURIComponent("ごはん")}`)).json()) as { items: { id: string; name: string }[] };
  const rice = foods.items.find((food) => food.name === "ごはん(精白米)")!;
  const response = await page.request.post("/api/v1/food-entries", { headers: headers(), data: { foodId: rice.id, localDate: PAST, meal: "lunch", quantity: 150 } });
  expect(response.status()).toBe(201);
}

/** When the seeded session started (./seed.ts): 18:40 in Tokyo on the fixed day. */
const SESSION_STARTED = new Date(`${DAY}T18:40:00+09:00`).toISOString();

/**
 * Visual snapshots (B-062) of the five areas, the workouts day screen (UX-1) and the login screen, at 390px
 * and 1280px, in Japanese and English, and of the meals screen at 1024px
 * (FIX-7). Baselines are made on macOS
 * (lessons: no CI) and kept per platform (`snapshotPathTemplate`); on other
 * platforms there is no baseline, so the suite is skipped there. Run
 * `npx playwright test tests/e2e/visual --update-snapshots` after an intended
 * change, look at every changed png, and commit them (B-062).
 *
 * The data is fixed (./seed.ts), the browser clock is fixed at 2026-06-15
 * 19:30 in Tokyo, and the consistency map response is fixed to that day. Nothing
 * on these screens depends on the real time: the body goal's days to its
 * deadline and the settings' "today in this time zone" follow the browser's
 * clock since GAP-8, so they are in the images too. Only the Google button on
 * the login screen is masked (Google draws it).
 */

test.skip(process.platform !== "darwin", "visual baselines are made and compared on macOS only (decisions B-062)");

/**
 * At most 100 pixels may differ. A ratio (0.2% was tried) let a label that
 * wrapped one character differently pass on a 390×2200 page; the same build
 * renders the same pixels, so the allowance only absorbs stray antialiasing.
 */
const MAX_DIFF_PIXELS = 100;
/**
 * A pixel counts as different from a colour distance of 0.01 (Playwright's
 * default 0.2 is blind to the tonal surfaces of DESIGN.md: an input on
 * surface-high against surface-highest, #1d2024 vs #23262a, passed as equal).
 */
const PIXEL_THRESHOLD = 0.01;

const WIDTHS = [
  { name: "mobile", width: 390, height: 844 },
  { name: "desktop", width: 1280, height: 800 },
] as const;
const LOCALES: Locale[] = ["ja", "en"];

const GIS = "https://accounts.google.com/gsi/client";

/** Replaces Google's script with a plain button (the real one is drawn by Google and is masked). */
async function fakeGoogle(page: Page) {
  await page.route(GIS, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `window.google = { accounts: { id: {
        initialize(options) { window.__gisCallback = options.callback; },
        renderButton(host) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = "Google";
          button.onclick = () => window.__gisCallback({ credential: "header.payload.signature" });
          button.style.cssText = "width:280px;height:44px;border-radius:22px";
          host.replaceChildren(button);
        },
      } } };`,
    }),
  );
}

/**
 * The whole page in one image. A `fullPage` capture leaves the fixed bars
 * (bottom navigation, action bar) where the first viewport ends, over the
 * middle of the content, so the viewport is grown to the page's height
 * instead: the bars then sit at the bottom, as after scrolling to the end.
 */
async function snapshot(page: Page, name: string, mask: Locator[] = []) {
  await waitForLayoutSettled(page);
  const width = page.viewportSize()!.width;
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width, height });
  await waitForLayoutSettled(page);
  // Nothing may be hovered from loading (a hover colour would show in one run only).
  await page.mouse.move(0, 0);
  await expect(page).toHaveScreenshot(name, { maxDiffPixels: MAX_DIFF_PIXELS, threshold: PIXEL_THRESHOLD, mask });
}

/**
 * Whether the inline element sits on one line and inside `container`
 * (FIX-7: a label that wraps mid-word, or a part that sticks out, fails).
 */
async function expectOneLineInside(element: Locator, container: Locator) {
  await expect(element).toBeVisible();
  const outer = (await container.boundingBox())!;
  const { lines, right } = await element.evaluate((node) => ({ lines: node.getClientRects().length, right: node.getBoundingClientRect().right }));
  expect(lines, `${await element.textContent()} is on one line`).toBe(1);
  expect(right).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
}

for (const size of WIDTHS) {
  for (const locale of LOCALES) {
    test.describe(`${size.name} ${size.width}px ${locale}`, () => {
      test.use({ viewport: { width: size.width, height: size.height } });

      test.beforeEach(async ({ page }) => {
        await page.clock.setFixedTime(NOW);
        await fixContributions(page);
      });

      test("login", async ({ page, context }) => {
        await fakeGoogle(page);
        await context.addCookies([{ name: "steadum_locale", value: locale, url: process.env.E2E_BASE_URL! }]);
        await page.goto("/login");
        await expect(page.getByRole("button", { name: "Google" })).toBeVisible();
        await snapshot(page, `login-${size.name}-${locale}.png`, [page.locator(".login-google__button")]);
      });

      test("login coming soon", async ({ page, context }) => {
        await fakeGoogle(page);
        await page.route("**/api/v1/auth/login", (route) =>
          route.fulfill({ status: 403, json: { error: { code: "access_denied", message: "Sign-in was not accepted." } } }),
        );
        await context.addCookies([{ name: "steadum_locale", value: locale, url: process.env.E2E_BASE_URL! }]);
        await page.goto("/login");
        await page.getByRole("button", { name: "Google" }).click();
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(locale === "en" ? "Steadum is coming soon" : "Steadum はまもなく公開です");
        await snapshot(page, `login-coming-soon-${size.name}-${locale}.png`);
      });

      test("login keyboard return", async ({ page, context }) => {
        await fakeGoogle(page);
        await page.route("**/api/v1/auth/login", (route) =>
          route.fulfill({ status: 403, json: { error: { code: "access_denied", message: "Sign-in was not accepted." } } }),
        );
        await context.addCookies([{ name: "steadum_locale", value: locale, url: process.env.E2E_BASE_URL! }]);
        await page.goto("/login");
        await page.getByRole("button", { name: "Google" }).click();
        // Back from the coming-soon view by keyboard: the headline's lighter ring (UI-10) is in the image.
        await page.getByRole("button", { name: locale === "en" ? "Sign in with another account" : "別のアカウントでログイン" }).focus();
        await page.keyboard.press("Enter");
        const heading = page.getByRole("heading", { level: 1 });
        await expect(heading).toBeFocused();
        await expect(page.getByRole("button", { name: "Google" })).toBeVisible();
        await snapshot(page, `login-keyboard-return-${size.name}-${locale}.png`, [page.locator(".login-google__button")]);
      });

      for (const doc of ["privacy", "terms"] as const) {
        test(`${doc} policy page`, async ({ page, context }) => {
          await context.addCookies([{ name: "steadum_locale", value: locale, url: process.env.E2E_BASE_URL! }]);
          await page.goto(`/${doc}`);
          await expect(page.locator(".legal-section").last().locator("li, p").first()).toBeVisible();
          await snapshot(page, `${doc}-${size.name}-${locale}.png`);
        });
      }

      // FIX-13: the shared select (SelectField) and its one arrow, on an existing user of it.
      test("exercise form", async ({ page, context }) => {
        await seedOwner(page, context, locale);
        await page.goto("/workouts/exercises/new");
        await expect(page.locator("#main select")).toHaveCount(2);
        await expect(page.locator("#main .ui-field__arrow").first()).toBeVisible();
        await snapshot(page, `exercise-form-${size.name}-${locale}.png`);
      });

      test("today", async ({ page, context }) => {
        // The maps' baselines are taken under reduced motion (MOTION-2): the final state, the today ring included.
        await page.emulateMedia({ reducedMotion: "reduce" });
        await seedOwner(page, context, locale);
        await page.goto("/today");
        // The days to the deadline count from the browser's (fixed) today, not the server's.
        await expect(page.getByTestId("goal-deadline-days")).toHaveText(locale === "en" ? " (90 days left)" : "(あと 90 日)");
        await expect(page.locator(".td-date time")).toHaveAttribute("datetime", DAY);
        await expect(page.locator('#main a[href^="/workouts/sessions/"]').first()).toBeVisible();
        await expect(page.locator(".td-maps [data-level='4']").first()).toBeVisible();
        await snapshot(page, `today-${size.name}-${locale}.png`);
      });

      test("workout session", async ({ page, context }) => {
        const { sessionId } = await seedOwner(page, context, locale);
        await page.goto(`/workouts/sessions/${sessionId}`);
        await expect(page.getByRole("article")).toHaveCount(2);
        await expect(page.getByRole("article").first().getByRole("listitem").first()).toBeVisible();
        // The start breaks only between its date and its time, never inside either (FIX-7).
        const started = page.getByTestId("session-started");
        await expect(started).toHaveAttribute("datetime", SESSION_STARTED);
        const parts = started.locator(".wk-summary__part");
        await expect(parts).toHaveText(locale === "en" ? ["2026/06/15 (Mon)", "6:40 PM"] : ["2026/06/15(月)", "18:40"]);
        for (const part of await parts.all()) await expectOneLineInside(part, page.locator(".wk-summary"));
        await snapshot(page, `session-${size.name}-${locale}.png`);
      });

      test("workout session with cardio", async ({ page, context }) => {
        const { sessionId } = await seedCardioSession(page, context, locale);
        await page.goto(`/workouts/sessions/${sessionId}`);
        await expect(page.getByRole("article")).toHaveCount(2);
        // The run's entry with its pace, and its targets from last time (WK-4).
        await expect(page.locator(".wk-set__values--cardio .wk-set__volume")).toHaveText(locale === "en" ? "Pace 5:45 /km" : "ペース 5:45 /km");
        await expect(page.getByRole("article").nth(1).locator(".wk-target")).toHaveCount(2);
        await snapshot(page, `session-cardio-${size.name}-${locale}.png`);
      });

      test("exercise progress of a cardio exercise", async ({ page, context }) => {
        await signIn(context);
        if (locale === "en") {
          const res = await page.request.patch("/api/v1/profile", { headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": crypto.randomUUID() }, data: { version: 1, locale: "en" } });
          expect(res.ok()).toBe(true);
        }
        // The response is fixed to the fixed day (the server's today is the real one), as the maps' (WK-5).
        await fixCardioProgress(page);
        await page.goto(`/workouts/exercises/${CARDIO_EXERCISE_ID}/progress?metric=pace`);
        await expect(page.getByTestId("progress-chart").locator("a[data-date]")).toHaveCount(5);
        await page.locator(".wp-table summary").click();
        await expect(page.locator(".wp-table tbody tr")).toHaveCount(6);
        await snapshot(page, `exercise-progress-cardio-${size.name}-${locale}.png`);
      });

      test("exercise progress of a strength exercise", async ({ page, context }) => {
        await signIn(context);
        if (locale === "en") {
          const res = await page.request.patch("/api/v1/profile", { headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": crypto.randomUUID() }, data: { version: 1, locale: "en" } });
          expect(res.ok()).toBe(true);
        }
        // The axis column is sized by its widest label since WK-5: the strength chart is pinned too.
        await fixStrengthProgress(page);
        await page.goto(`/workouts/exercises/${STRENGTH_EXERCISE_ID}/progress`);
        await expect(page.getByTestId("progress-chart").locator("a[data-date]")).toHaveCount(6);
        await page.locator(".wp-table summary").click();
        await expect(page.locator(".wp-table tbody tr")).toHaveCount(6);
        await snapshot(page, `exercise-progress-strength-${size.name}-${locale}.png`);
      });

      test("workouts day", async ({ page, context }) => {
        await seedOwner(page, context, locale);
        await page.goto("/workouts");
        // The area nav (UX-1) above the day, the seeded session and template on the fixed day.
        await expect(page.getByRole("navigation", { name: locale === "en" ? "Workout sections" : "ワークアウトのメニュー" })).toBeVisible();
        await expect(page.locator(".wk-day__list .ui-list-row").first()).toBeVisible();
        await expect(page.locator(".wk-day__start .ui-list-row").first()).toBeVisible();
        // The shared day navigation (UX-11) on the fixed day, as today.
        await expect(page.locator(".ui-daynav time")).toHaveText(locale === "en" ? "2026/06/15 (Mon)" : "2026/06/15(月)");
        await expect(page.locator(".ui-daynav__badge")).toBeVisible();
        await snapshot(page, `workouts-${size.name}-${locale}.png`);
      });

      test("meals", async ({ page, context }) => {
        await seedOwner(page, context, locale);
        await page.goto("/meals");
        await expect(page.locator(".ml-meal .ui-list-row").first()).toBeVisible();
        await snapshot(page, `meals-${size.name}-${locale}.png`);
      });

      // FOOD-15: a derived value's 「算出」 in the lines of an expanded entry, and the day's one citation.
      test("meals entry details", async ({ page, context }) => {
        await seedOwner(page, context, locale);
        await page.goto("/meals");
        const rice = page.locator(".ml-meal").first().locator("li.ml-entry").first();
        await rice.locator("summary").click();
        await expect(rice.locator(".fd-derived")).toBeVisible();
        await snapshot(page, `meals-entry-details-${size.name}-${locale}.png`);
      });

      // FOOD-15: a table food's page, the 「算出」 tag under its sugar and both source lines.
      test("table food page", async ({ page, context }) => {
        await seedOwner(page, context, locale);
        const response = await page.request.get(`/api/v1/foods?q=${encodeURIComponent("ごはん(精白米)")}`);
        const { items } = (await response.json()) as { items: { id: string; name: string; common: boolean }[] };
        await page.goto(`/meals/foods/${items.find((food) => food.common && food.name === "ごはん(精白米)")!.id}`);
        await expect(page.locator(".fd-derived")).toBeVisible();
        await expect(page.locator(".fd-source")).toHaveCount(2);
        await snapshot(page, `table-food-${size.name}-${locale}.png`);
      });

      // FOOD-16: a recipe dish's page: 「料理」 in the kind row, its values at the usual precision, 材料 and the 目安 note.
      test("dish food page", async ({ page, context }) => {
        await seedOwner(page, context, locale);
        const response = await page.request.get(`/api/v1/foods?q=${encodeURIComponent("親子丼")}`);
        const { items } = (await response.json()) as { items: { id: string; name: string; origin: string }[] };
        await page.goto(`/meals/foods/${items.find((food) => food.origin === "recipe" && food.name === "親子丼")!.id}`);
        await expect(page.locator(".fd-components li")).toHaveCount(2);
        await snapshot(page, `dish-food-${size.name}-${locale}.png`);
      });

      // FOOD-16: an entry logged from a recipe dish carries the 「目安」 badge on the day screen.
      test("meals dish entry", async ({ page, context }) => {
        await seedOwner(page, context, locale);
        const response = await page.request.get(`/api/v1/foods?q=${encodeURIComponent("親子丼")}`);
        const { items } = (await response.json()) as { items: { id: string; name: string; origin: string }[] };
        const dish = items.find((food) => food.origin === "recipe" && food.name === "親子丼")!;
        const logged = await page.request.post("/api/v1/food-entries", { headers: headers(), data: { foodId: dish.id, localDate: DAY, meal: "dinner", quantity: 500 } });
        expect(logged.status()).toBe(201);
        await page.goto("/meals");
        await expect(page.locator("li.ml-entry .ui-list-row__badges")).toHaveCount(1);
        await snapshot(page, `meals-dish-entry-${size.name}-${locale}.png`);
      });

      // DESIGN-7: the target editor at rest on a set saved with percentages, above one saved in grams only.
      test("meals targets", async ({ page, context }) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        const me = await seedOwner(page, context, locale);
        await db()`
          INSERT INTO nutrition_targets (owner_id, effective_from, calories, protein_g, fat_g, carb_g, protein_pct, fat_pct, carb_pct)
          VALUES (${me.ownerId}, ${PAST}, 2000, 100, 56, 275, 20, 25, 55)`;
        // The server's today is the real date; the fixed day keeps the 「今日から有効」 line and 現在有効 still.
        await page.route("**/api/v1/nutrition-targets/history", async (route) => {
          const response = await route.fetch();
          const body = (await response.json()) as { today: string };
          await route.fulfill({ response, json: { ...body, today: DAY } });
        });
        await page.goto("/meals/targets");
        await expect(page.getByTestId("pfc-total")).toHaveText(locale === "en" ? "✓ Total 100 %" : "✓ 合計 100 %");
        await expect(page.getByTestId("grams-fatG")).toHaveText("56 g");
        await expect(page.locator(".ml-history__item")).toHaveCount(2);
        await snapshot(page, `meals-targets-${size.name}-${locale}.png`);
      });

      test("progress", async ({ page, context }) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await seedOwner(page, context, locale);
        await page.goto("/progress");
        await expect(page.getByTestId("goal-deadline-days")).toHaveText(locale === "en" ? " (90 days left)" : "(あと 90 日)");
        await expect(page.getByTestId("body-weight-chart")).toBeVisible();
        await expect(page.locator("[data-level='4']").first()).toBeVisible();
        await snapshot(page, `progress-${size.name}-${locale}.png`);
      });

      /**
       * Settings (DESIGN-6) at rest under reduced motion: the list, the BMR・TDEE page complete, with BMR only and
       * with inputs missing, and the other category pages. The newest weight's read is answered with the fixed day
       * as "today", so the age in the basis line does not follow the real date.
       */
      const fixLatestWeightDay = (page: Page) =>
        page.route("**/api/v1/body-records?limit=1", async (route) => {
          const response = await route.fetch();
          const body = (await response.json()) as { today: string };
          await route.fulfill({ response, json: { ...body, today: DAY } });
        });
      const profile = (page: Page, body: Record<string, unknown>) =>
        page.request.get("/api/v1/profile").then(async (current) => {
          const { version } = (await current.json()) as { version: number };
          const res = await page.request.patch("/api/v1/profile", { headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": crypto.randomUUID() }, data: { ...body, version } });
          expect(res.ok()).toBe(true);
        });
      const heading = (page: Page, name: string) => expect(page.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();

      test("settings list", async ({ page, context }) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await fixLatestWeightDay(page);
        await seedOwner(page, context, locale);
        await profile(page, { heightCm: 172, birthDate: "1992-04-01", bmrSex: "male", activityFactor: 1.55 });
        await page.goto("/settings");
        await heading(page, locale === "en" ? "Settings" : "設定");
        await expect(page.locator("#main .ui-list-row__meta").nth(1)).toHaveText(/^TDEE [\d,]+ kcal\//);
        await expect(page.locator("#main .ui-list-row__meta").nth(2)).toHaveText(/@/);
        await snapshot(page, `settings-list-${size.name}-${locale}.png`);
      });

      for (const state of ["complete", "bmr-only", "missing"] as const) {
        test(`settings metabolism ${state}`, async ({ page, context }) => {
          await page.emulateMedia({ reducedMotion: "reduce" });
          await fixLatestWeightDay(page);
          if (state === "missing") {
            await signIn(context);
            if (locale === "en") await profile(page, { locale: "en" });
          } else {
            await seedOwner(page, context, locale);
            await profile(page, { heightCm: 172, birthDate: "1992-04-01", bmrSex: "male", activityFactor: state === "complete" ? 1.55 : null });
          }
          await page.goto("/settings/metabolism");
          await heading(page, locale === "en" ? "BMR & TDEE" : "BMR・TDEE");
          if (state === "missing") await expect(page.getByTestId("metabolism-missing")).toBeVisible();
          else await expect(page.getByTestId("metabolism-basis")).toBeVisible();
          if (state === "complete") await expect(page.getByTestId("metabolism-tdee")).toBeVisible();
          await snapshot(page, `settings-metabolism-${state}-${size.name}-${locale}.png`);
        });
      }

      test("settings locale", async ({ page, context }) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await seedOwner(page, context, locale);
        await page.goto("/settings/locale");
        await expect(page.getByTestId("time-zone-today")).toContainText(locale === "en" ? "2026/06/15 (Mon)" : "2026/06/15(月)");
        await snapshot(page, `settings-locale-${size.name}-${locale}.png`);
      });

      for (const [slug, name] of [
        ["guide", { ja: "はじめのガイド", en: "Getting started" }],
        ["account", { ja: "アカウント", en: "Account" }],
        ["export", { ja: "データのエクスポート", en: "Data export" }],
        ["delete-account", { ja: "退会", en: "Delete account" }],
      ] as const) {
        test(`settings ${slug}`, async ({ page, context }) => {
          await page.emulateMedia({ reducedMotion: "reduce" });
          await seedOwner(page, context, locale);
          await page.goto(`/settings/${slug}`);
          await heading(page, name[locale]);
          await expect(page.locator("#main .ui-card").first()).toBeVisible();
          if (slug === "account") await expect(page.getByTestId("google-account")).toBeVisible();
          if (slug === "delete-account") {
            // The link to the export is not split mid-word (FIX-7: the Japanese label broke inside "export" at 390px).
            const exportLink = page.locator(".settings-delete__link");
            await expectOneLineInside(exportLink, exportLink.locator("xpath=.."));
          }
          await snapshot(page, `settings-${slug}-${size.name}-${locale}.png`);
        });
      }

      test.describe("onboarding", () => {
      // The browser's zone is the owner's default (the intro's own shots are in ./onboarding.spec.ts).
      test.use({ timezoneId: "Asia/Tokyo" });

      // Today's 最初の記録 card (ONB-7) at rest: none done (Both), one of one done (Workouts), complete (Both).
      const cards = [
        { name: "none", focus: null, workout: false, meal: false, count: "0 / 2" },
        { name: "workouts-done", focus: "workouts", workout: true, meal: false, count: "1 / 1" },
        { name: "complete", focus: "both", workout: true, meal: true, count: "2 / 2" },
      ] as const;
      for (const { name, focus, workout, meal, count } of cards) {
        test(`today first records ${name}`, async ({ page, context }) => {
          await page.emulateMedia({ reducedMotion: "reduce" });
          // The maps agree with the card: an area with no record has an empty map.
          await page.unrouteAll({ behavior: "wait" });
          await fixContributions(page, DAY, { workouts: workout, meals: meal, today: false });
          const me = await signUp(context, { locale, introSkipped: true });
          await db()`UPDATE onboarding_states SET focus = ${focus} WHERE owner_id = ${me.userId}`;
          if (workout) await completedSession(me.userId);
          if (meal) await pastMeal(page);
          await page.goto("/today");
          const card = page.locator("#main").getByRole("region", { name: locale === "en" ? "First records" : "最初の記録" });
          await expect(card).toBeVisible();
          await expect(card.locator(".onb-first__count")).toHaveText(count);
          await expect(page.locator(".td-date time")).toHaveAttribute("datetime", DAY);
          await expect(page.locator(".td-maps .ui-grid").first()).toBeVisible();
          await snapshot(page, `today-first-records-${name}-${size.name}-${locale}.png`);
        });
      }
      });

      test("admin", async ({ page, context }) => {
        await signIn(context);
        if (locale === "en") {
          const res = await page.request.patch("/api/v1/profile", { headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": crypto.randomUUID() }, data: { version: 1, locale: "en" } });
          expect(res.ok()).toBe(true);
        }
        // Every invite state and a long address, fixed (INV-3).
        await fixLists(page);
        // The console's two sections (DESIGN-9), each under its own area navigation.
        await page.goto("/admin/invites");
        await expect(page.locator("#main .ui-list-row")).toHaveCount(5);
        await snapshot(page, `admin-invites-${size.name}-${locale}.png`);
        await page.setViewportSize({ width: size.width, height: size.height });
        await page.goto("/admin/allowlist");
        await expect(page.locator("#main .ui-list-row")).toHaveCount(2);
        await snapshot(page, `admin-allowlist-${size.name}-${locale}.png`);
        // News (NEWS-2): the list, a scheduled item's edit page, and its delete confirm.
        await fixNews(page);
        await page.setViewportSize({ width: size.width, height: size.height });
        await page.goto("/admin/news");
        await expect(page.locator("#main .ui-list-row")).toHaveCount(4);
        await snapshot(page, `admin-news-${size.name}-${locale}.png`);
        await page.setViewportSize({ width: size.width, height: size.height });
        await page.goto(`/admin/news/${NEWS_ID}`);
        await expect(page.locator('#main input[type="time"]')).toHaveValue("09:00");
        await snapshot(page, `admin-news-edit-${size.name}-${locale}.png`);
        await page.setViewportSize({ width: size.width, height: size.height });
        await page.locator("#main .ui-button--danger").click();
        await expect(page.locator("dialog[open]")).toBeVisible();
        await waitForLayoutSettled(page);
        await snapshot(page, `admin-news-delete-${size.name}-${locale}.png`);
      });
    });
  }
}

/**
 * The meals screen at 1024px (FIX-7): the first width with two columns, where
 * the summary column is narrow enough that its macro cards stack in one
 * column (container query, decisions B-062).
 */
for (const locale of LOCALES) {
  test.describe(`tablet 1024px ${locale}`, () => {
    test.use({ viewport: { width: 1024, height: 768 } });

    test.beforeEach(async ({ page }) => {
      await page.clock.setFixedTime(NOW);
      await fixContributions(page);
    });

    test("meals", async ({ page, context }) => {
      await seedOwner(page, context, locale);
      await page.goto("/meals");
      await expect(page.locator(".ml-meal .ui-list-row").first()).toBeVisible();
      const macros = page.locator(".ml-macros").first();
      await expect(macros).toBeVisible();
      // One column: every card starts at the same left edge.
      const lefts = await macros.locator(":scope > li").evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().left)));
      expect(lefts.length).toBeGreaterThan(1);
      expect(new Set(lefts).size).toBe(1);
      await snapshot(page, `meals-tablet-${locale}.png`);
    });
  });
}
