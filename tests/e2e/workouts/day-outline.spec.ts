import type { Page, Route } from "@playwright/test";

import { expect, test } from "../fixtures";
import { headers } from "../meals/support";
import { waitForLayoutSettled } from "../support/layout";
import { fixContributions, NOW, seedOwner, type Locale } from "../visual/seed";

/**
 * UI-9 (from the UI-8 review): a failed read adds its title one level below
 * the card or subtitle it sits in, so the outline never skips a level — on the
 * Workouts day screen (its start card's template list and the day's sessions)
 * and on Today (the template list under the workout card's h4 subtitle).
 */

const TEXT = {
  ja: { start: "セッションを開始", templates: "テンプレートから開始", sessions: "この日のセッション", workout: "ワークアウト", unavailable: "表示できません" },
  en: { start: "Start a session", templates: "Start from a template", sessions: "Sessions on this day", workout: "Workout", unavailable: "Can't show this right now" },
} as const;

/** Every visible heading of the main column in document order, as [level, text]. */
const outline = (page: Page) =>
  page.locator("#main").evaluate((main) =>
    [...main.querySelectorAll("h1, h2, h3, h4, h5, h6")]
      .filter((heading) => heading.getClientRects().length > 0)
      .map((heading) => [Number(heading.tagName[1]), (heading.textContent ?? "").trim()] as [number, string]),
  );

const fail = (route: Route) => route.fulfill({ status: 500, contentType: "application/json", body: "{}" });

function expectNoSkippedLevel(headings: Array<[number, string]>) {
  expect(headings[0]![0], JSON.stringify(headings)).toBe(1);
  for (let i = 1; i < headings.length; i++) expect(headings[i]![0] - headings[i - 1]![0], JSON.stringify(headings)).toBeLessThanOrEqual(1);
}

for (const width of [390, 1280]) {
  for (const locale of ["ja", "en"] as const satisfies readonly Locale[]) {
    test.describe(`${width}px ${locale}`, () => {
      test.use({ viewport: { width, height: 900 } });

      test("workouts day: the failed template list and day sessions sit one level under their card's headings", async ({ page, context }) => {
        await page.clock.setFixedTime(NOW);
        await seedOwner(page, context, locale);
        await page.route("**/api/v1/workout-templates", fail);
        await page.route((url) => url.pathname === "/api/v1/workout-sessions" && url.searchParams.has("date"), fail);
        await page.goto("/workouts");
        const text = TEXT[locale];
        const start = page.getByRole("region", { name: text.start, exact: true });
        const sessions = page.getByRole("region", { name: text.sessions, exact: true });
        await expect(start.locator(".ui-unavailable")).toBeVisible();
        await expect(sessions.locator(".ui-unavailable")).toBeVisible();
        await waitForLayoutSettled(page);

        const headings = await outline(page);
        expectNoSkippedLevel(headings);
        // The cards' titles are h2; the template list's failure is under the h3 subtitle, the sessions' under the h2 card title.
        expect(await start.locator(".ui-card__title").evaluate((el) => el.tagName)).toBe("H2");
        expect(await start.getByRole("heading", { name: text.templates, exact: true }).evaluate((el) => el.tagName)).toBe("H3");
        expect(await start.locator(".ui-unavailable__title").evaluate((el) => el.tagName)).toBe("H4");
        expect(await sessions.locator(".ui-card__title").evaluate((el) => el.tagName)).toBe("H2");
        expect(await sessions.locator(".ui-unavailable__title").evaluate((el) => el.tagName)).toBe("H3");
        await expect(start.locator(".ui-unavailable__title")).toHaveText(text.unavailable);
        await expect(sessions.locator(".ui-unavailable__title")).toHaveText(text.unavailable);
        expect(headings).toEqual(
          expect.arrayContaining([
            [2, text.start],
            [3, text.templates],
            [4, text.unavailable],
            [2, text.sessions],
            [3, text.unavailable],
          ]),
        );
      });

      test("today: the failed template list sits one level under the workout card's h4 subtitle", async ({ page, context }) => {
        await page.clock.setFixedTime(NOW);
        await fixContributions(page);
        const { sessionId } = await seedOwner(page, context, locale);
        // The card lists the templates only while no session is in progress (FIX-28): end the seeded one.
        const session = (await (await page.request.get(`/api/v1/workout-sessions/${sessionId}`)).json()) as { version: number };
        const ended = await page.request.patch(`/api/v1/workout-sessions/${sessionId}`, { headers: headers(), data: { version: session.version, status: "completed" } });
        expect(ended.ok(), await ended.text()).toBe(true);
        await page.route("**/api/v1/workout-templates", fail);
        await page.goto("/today");
        const text = TEXT[locale];
        const workout = page.getByTestId("today-workout");
        await expect(workout.locator(".ui-unavailable")).toBeVisible();
        await waitForLayoutSettled(page);

        expectNoSkippedLevel(await outline(page));
        expect(await workout.locator(".ui-card__title").evaluate((el) => el.tagName)).toBe("H3");
        expect(await workout.getByRole("heading", { name: text.templates, exact: true }).evaluate((el) => el.tagName)).toBe("H4");
        expect(await workout.locator(".ui-unavailable__title").evaluate((el) => el.tagName)).toBe("H5");
        await expect(workout.locator(".ui-unavailable__title")).toHaveText(text.unavailable);
      });
    });
  }
}
