import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { headers, insertTargetSet, logFood } from "../meals/support";
import { signIn } from "../support/login";

/**
 * One full-date form (UI-1): every full date the screens write without its weekday is
 * "2026/03/05" in ja and en alike (the weekday form is UX-6's); en never writes a
 * month-first date ("Mar 5, 2026", "3/5/2026") and ja never the long year-month-day
 * form. Chart axes keep the short month-and-day form. The records sit in a past month
 * and the browser clock is pinned there (not the run date, lessons), so every date
 * checked is a known one.
 */

type Locale = "ja" | "en";

const DAY = "2026-03-15";
const NOON = new Date(`${DAY}T12:00:00+09:00`);
const DEADLINE = "2030-01-15";

/** Dates in a form this task removes: en month-first (both kinds) and the ja long form. */
const OLD_FORMS = [
  /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? \d{1,2}, \d{4}\b/,
  /(?<![\d/])\d{1,2}\/\d{1,2}\/\d{4}(?!\d)/,
  /\d{4}年\d{1,2}月\d{1,2}日/,
  // An unpadded year-first date ("2026/3/5").
  /(?<!\d)\d{4}\/(?:\d\/\d{1,2}|\d{2}\/\d)(?!\d)/,
];

async function setUp(page: Page, locale: Locale) {
  const { userId } = await signIn(page.context());
  const profile = await page.request.get("/api/v1/profile");
  const { version } = (await profile.json()) as { version: number };
  const patched = await page.request.patch("/api/v1/profile", {
    headers: headers(),
    data: { version, locale, heightCm: 175, birthDate: "1990-01-01", bmrSex: "male", activityFactor: 1.55 },
  });
  expect(patched.status(), await patched.text()).toBe(200);
  await insertTargetSet(userId, "2026-02-01", { calories: 1800, proteinG: 90, fatG: 50, carbG: 200 });
  await insertTargetSet(userId, "2026-03-10", { calories: 2200, proteinG: 120, fatG: 60, carbG: 250 });
  await logFood(page, { name: "ごはん(精白米)", localDate: "2026-03-05", meal: "lunch", quantity: 150 });
  for (const [date, weightKg] of [
    ["2026-03-01", 72],
    ["2026-03-14", 70.5],
  ] as const) {
    const res = await page.request.put(`/api/v1/body-records/${date}`, {
      headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() },
      data: { weightKg, bodyFatPercent: 20, version: null },
    });
    expect(res.status(), await res.text()).toBe(201);
  }
  const goal = await page.request.post("/api/v1/body-goals", { headers: headers(), data: { targetWeightKg: 65, deadline: DEADLINE } });
  expect(goal.status(), await goal.text()).toBe(201);
  await page.clock.install({ time: NOON });
}

/** The page's visible text has no date in a removed form, and the page does not scroll sideways. */
async function expectOnlyTheOneForm(page: Page, width: number) {
  const text = await page.locator("#main").innerText();
  for (const form of OLD_FORMS) expect(text, `${form} in:\n${text}`).not.toMatch(form);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

test("the detector catches each removed form (so a clean page is not a blind check)", () => {
  for (const text of ["Mar 5, 2026", "September 5, 2026", "3/5/2026", "2026年3月5日", "2026/3/5", "2026/03/5"]) {
    expect(
      OLD_FORMS.some((form) => form.test(text)),
      text,
    ).toBe(true);
  }
  for (const text of ["2026/03/05", "2026/03/05(木)", "2026/03/05 (Thu)", "Mar 5", "3月5日"]) {
    expect(
      OLD_FORMS.some((form) => form.test(text)),
      text,
    ).toBe(false);
  }
});

for (const width of [390, 1280]) {
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: 844 } });

    for (const locale of ["ja", "en"] as const) {
      const en = locale === "en";

      test(`${locale}: Progress tables, targets, goals and settings write 2026/03/05; chart axes keep the short day`, async ({ page }) => {
        test.slow();
        await setUp(page, locale);

        await page.goto("/progress");
        const nutrition = page.getByTestId("nutrition-trend");
        await expect(page.getByTestId("nutrition-chart-dot")).toHaveCount(1);
        // The axis keeps the short month-and-day form (the 30 days end on 03-15, so start on 02-14).
        await expect(page.getByTestId("nutrition-chart").locator(".pg-chart__x span").first()).toHaveText(en ? "Feb 14" : "2月14日");
        await nutrition.locator("summary").click();
        await expect(nutrition.locator('tr[data-date="2026-03-05"] th')).toHaveText("2026/03/05");
        await expect(nutrition.locator('tr[data-date="2026-03-05"] th')).toBeVisible();
        const body = page.getByTestId("body-trend");
        await body.locator("summary").click();
        await expect(body.locator('tr[data-date="2026-03-01"] th')).toHaveText("2026/03/01");
        await expect(body.locator('tr[data-date="2026-03-14"] th')).toBeVisible();
        await expectOnlyTheOneForm(page, width);

        await page.goto("/meals/targets");
        const history = page.locator("#main time[datetime='2026-03-10']");
        await expect(history).toHaveText(en ? "From 2026/03/10" : "2026/03/10 から");
        await expect(history).toBeVisible();
        await expectOnlyTheOneForm(page, width);

        await page.goto("/progress/goals");
        const active = page.getByTestId("goal-active");
        await expect(active.getByTestId("goal-deadline")).toContainText("2030/01/15");
        await expect(active.getByTestId("goal-deadline")).toBeVisible();
        await expect(active.getByTestId("goal-current-date").first()).toContainText("2026/03/14");
        await expectOnlyTheOneForm(page, width);

        await page.goto("/settings/metabolism");
        await expect(page.getByTestId("metabolism-basis")).toContainText(en ? "recorded 2026/03/14" : "2026/03/14 の記録");
        await expect(page.getByTestId("metabolism-basis")).toBeVisible();
        await expectOnlyTheOneForm(page, width);
      });
    }
  });
}

for (const locale of ["ja", "en"] as const) {
  const en = locale === "en";

  test(`${locale}: an unnamed session in progress, and the question about it, say when it started as the owner's day 2026/03/05 and the time`, async ({ page }) => {
    await signIn(page.context());
    const profile = await page.request.get("/api/v1/profile");
    const { version } = (await profile.json()) as { version: number };
    expect((await page.request.patch("/api/v1/profile", { headers: headers(), data: { version, locale } })).status()).toBe(200);
    const created = await page.request.post("/api/v1/workout-sessions", { headers: headers(), data: {} });
    expect(created.status(), await created.text()).toBe(201);
    // The start moved to a fixed instant (not the run date): 15:30 UTC on 03-04 is 00:30 on 03-05 in the
    // owner's Asia/Tokyo, so a day taken from UTC would read 03-04.
    const { id, version: sessionVersion } = (await created.json()) as { id: string; version: number };
    const moved = await page.request.patch(`/api/v1/workout-sessions/${id}`, {
      headers: headers(),
      data: { version: sessionVersion, startedAt: "2026-03-04T15:30:00.000Z" },
    });
    expect(moved.status(), await moved.text()).toBe(200);
    const text = en ? "2026/03/05 12:30 AM" : "2026/03/05 0:30";

    await page.goto("/workouts");
    const name = page.locator(".wk-active__name");
    await expect(name).toHaveText(text);
    await expect(name).toBeVisible();
    await page
      .getByRole("region", { name: en ? "Start a session" : "セッションを開始" })
      .getByRole("button", { name: en ? "Start an empty session" : "空のセッションを開始" })
      .click();
    const question = page.getByRole("dialog", { name: en ? "A session is in progress" : "進行中のセッションがあります" });
    await expect(question).toBeVisible();
    await expect(question.locator(".wk-summary dd").nth(1)).toHaveText(text);
  });
}
