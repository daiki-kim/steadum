import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { waitForLayoutSettled } from "../support/layout";
import { fixContributions, NOW, seedOwner, type Locale } from "../visual/seed";

/**
 * UI-8 (audit P6): Today and Progress are built the same way. Each groups its
 * cards under short h2 headings (a `ui-section` region), every card is the
 * shared card (h3 title, never the feature panel), and a group-wide control
 * (the period) sits in its group's header row.
 */

const GROUPS = {
  today: { ja: ["今日の記録", "目標", "継続マップ"], en: ["Today's log", "Goal", "Consistency maps"] },
  progress: { ja: ["継続マップ", "推移", "目標", "種目別"], en: ["Consistency maps", "Trends", "Goal", "By exercise"] },
} as const;

/** Which cards each group holds, by test id (or, for the maps, their class). */
const CARDS = {
  today: [[".td-nutrition", "today-meals", "today-workout", "today-body"], ["body-goal-panel"], [".hm-maps__card", ".hm-maps__card"]],
  progress: [[".hm-maps__card", ".hm-maps__card"], ["nutrition-trend", "body-trend"], ["body-goal-panel"], ["exercise-progress-links"]],
} as const;

const PERIOD = { ja: "グラフの期間", en: "Chart period" } as const;

type Screen = keyof typeof GROUPS;

async function open(page: Page, context: Parameters<typeof seedOwner>[1], screen: Screen, locale: Locale) {
  await page.clock.setFixedTime(NOW);
  await fixContributions(page);
  await seedOwner(page, context, locale);
  await page.goto(`/${screen}`);
  await expect(page.getByTestId("goal-deadline-days")).toBeVisible();
  await expect(page.locator("#main [data-level='4']").first()).toBeVisible();
  if (screen === "progress") await expect(page.getByTestId("body-weight-chart")).toBeVisible();
  else await expect(page.locator('#main a[href^="/workouts/sessions/"]').first()).toBeVisible();
  await waitForLayoutSettled(page);
}

const card = (scope: Locator, key: string) => (key.startsWith(".") ? scope.locator(key) : scope.getByTestId(key));

/** Every heading of the main column in document order, as [level, text]. */
const outline = (page: Page) =>
  page.locator("#main").evaluate((main) =>
    [...main.querySelectorAll("h1, h2, h3, h4, h5, h6")]
      .filter((heading) => (heading as HTMLElement).offsetParent !== null || heading.getClientRects().length > 0)
      .map((heading) => [Number(heading.tagName[1]), (heading.textContent ?? "").trim()] as const),
  );

// 1024px is the breakpoint of the two-column layouts (DESIGN.md Layout).
for (const width of [390, 1024, 1280]) {
  for (const locale of ["ja", "en"] as const) {
    test.describe(`${width}px ${locale}`, () => {
      test.use({ viewport: { width, height: 900 } });

      for (const screen of ["today", "progress"] as const) {
        test(`${screen}: the groups' short h2 headings in reading order, each holding its cards`, async ({ page, context }) => {
          await open(page, context, screen, locale);
          const main = page.locator("#main");
          const names = GROUPS[screen][locale];

          // One h1, then exactly these h2s, in this order; no level is skipped on the way down.
          const headings = await outline(page);
          expect(headings.filter(([level]) => level === 1)).toHaveLength(1);
          expect(headings[0]![0]).toBe(1);
          expect(headings.filter(([level]) => level === 2).map(([, text]) => text)).toEqual([...names]);
          for (let i = 1; i < headings.length; i++) expect(headings[i]![0] - headings[i - 1]![0], JSON.stringify(headings[i])).toBeLessThanOrEqual(1);

          const groups = main.locator(".ui-section");
          await expect(groups).toHaveCount(names.length);
          for (const [index, name] of names.entries()) {
            const group = main.getByRole("region", { name, exact: true });
            await expect(group).toBeVisible();
            await expect(group).toHaveClass(/\bui-section\b/);
            await expect(groups.nth(index)).toHaveAttribute("aria-labelledby", (await group.getAttribute("aria-labelledby"))!);
            const title = group.locator(":scope > .ui-section__head > h2");
            await expect(title).toHaveText(name);
            await expect(title).toBeVisible();
            const keys: readonly string[] = CARDS[screen][index]!;
            for (const key of new Set(keys)) {
              await expect(card(group, key)).toHaveCount(keys.filter((k) => k === key).length);
              await expect(card(group, key).first()).toBeVisible();
            }
          }

          // Every card is the shared card with an h3 title (its first heading); none is the feature panel.
          await expect(main.locator(".ui-card--feature")).toHaveCount(0);
          const cardHeadings = await main.locator(".ui-card").evaluateAll((all) => all.map((el) => el.querySelector("h1, h2, h3, h4, h5, h6")?.tagName ?? "none"));
          expect(cardHeadings.length).toBeGreaterThanOrEqual(CARDS[screen].flat().length);
          expect([...new Set(cardHeadings)]).toEqual(["H3"]);
          // …and every card sits in a group.
          expect(await main.locator(".ui-card").evaluateAll((all) => all.filter((el) => !el.closest(".ui-section")).length)).toBe(0);

          // The group headings look the same.
          const styles = await main.locator(".ui-section__title").evaluateAll((all) =>
            all.map((el) => {
              const style = getComputedStyle(el);
              return `${style.fontSize} ${style.fontWeight}`;
            }),
          );
          expect(new Set(styles).size).toBe(1);
          expect(styles[0]).toBe("18px 590");

          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        });

        test(`${screen}: the groups are 32px apart (from what is above a group's heading to it)`, async ({ page, context }) => {
          await open(page, context, screen, locale);
          const gaps = await page.locator("#main").evaluate((main) => {
            const groups = [...main.querySelectorAll(".ui-section")];
            return groups.slice(1).map((group, index) => {
              const top = group.querySelector(":scope > .ui-section__head")!.getBoundingClientRect().top;
              // Whatever of the earlier groups ends above this heading (on Today the goal may sit beside the left column).
              const bottoms = groups
                .slice(0, index + 1)
                .flatMap((earlier) => [...earlier.querySelectorAll(".ui-card, .ui-section__head, .td-disclaimer, .ui-unavailable")])
                .map((el) => el.getBoundingClientRect().bottom)
                .filter((bottom) => bottom <= top + 0.5);
              return top - Math.max(...bottoms);
            });
          });
          expect(gaps).toHaveLength(GROUPS[screen][locale].length - 1);
          // Within a pixel: the 3fr/2fr columns at 1024px put card edges on fractional pixels.
          for (const gap of gaps) expect(Math.abs(gap - 32), JSON.stringify(gaps)).toBeLessThanOrEqual(1);
          if (screen === "today" && width >= 1024) {
            // Inside 今日の記録 the right column's cards keep the left column's 24px (the subgrid's own gap, not .ui-section's 16px).
            const workout = (await page.getByTestId("today-workout").boundingBox())!;
            const body = (await page.getByTestId("today-body").boundingBox())!;
            expect(Math.abs(body.y - (workout.y + workout.height) - 24)).toBeLessThanOrEqual(1);
          }
        });

        test(`${screen}: a failed read inside a card or group adds no h2 and skips no heading level`, async ({ page, context }) => {
          await page.clock.setFixedTime(NOW);
          await fixContributions(page);
          await seedOwner(page, context, locale);
          // Registered after fixContributions, so these answer first.
          for (const api of ["**/api/v1/body-goals", "**/api/v1/contributions*"]) {
            await page.route(api, (route) => route.fulfill({ status: 500, contentType: "application/json", body: "{}" }));
          }
          await page.goto(`/${screen}`);
          await expect(page.getByTestId("body-goal-panel").locator(".ui-unavailable")).toBeVisible();
          const maps = page.getByRole("region", { name: GROUPS[screen][locale][screen === "today" ? 2 : 0], exact: true });
          await expect(maps.locator(".ui-unavailable")).toBeVisible();
          await waitForLayoutSettled(page);
          const headings = await outline(page);
          expect(headings.filter(([level]) => level === 2).map(([, text]) => text)).toEqual([...GROUPS[screen][locale]]);
          for (let i = 1; i < headings.length; i++) expect(headings[i]![0] - headings[i - 1]![0], JSON.stringify(headings[i])).toBeLessThanOrEqual(1);
          // The failures' own titles sit under their card (h4) and group (h3).
          expect(await page.getByTestId("body-goal-panel").locator(".ui-unavailable__title").evaluate((el) => el.tagName)).toBe("H4");
          expect(await maps.locator(".ui-unavailable__title").evaluate((el) => el.tagName)).toBe("H3");
        });
      }

      test("progress: the period selector sits in the 推移 group's header row, above its cards", async ({ page, context }) => {
        await open(page, context, "progress", locale);
        const group = page.getByRole("region", { name: GROUPS.progress[locale][1], exact: true });
        const head = group.locator(":scope > .ui-section__head");
        const period = page.getByRole("radiogroup", { name: PERIOD[locale] });
        await expect(head.locator(".ui-section__actions").getByRole("radiogroup", { name: PERIOD[locale] })).toBeVisible();
        const title = (await head.locator("h2").boundingBox())!;
        const selector = (await period.boundingBox())!;
        const first = (await group.getByTestId("nutrition-trend").boundingBox())!;
        expect(selector.y + selector.height).toBeLessThanOrEqual(first.y);
        if (width >= 1024) {
          // One row: the title on the left, the selector on the right, overlapping vertically.
          expect(selector.x).toBeGreaterThan(title.x + title.width);
          expect(selector.y).toBeLessThan(title.y + title.height);
          expect(title.y).toBeLessThan(selector.y + selector.height);
          const box = (await group.boundingBox())!;
          expect(selector.x + selector.width).toBeCloseTo(box.x + box.width, 0);
        } else {
          // A phone: under the title, as wide as the cards.
          expect(selector.y).toBeGreaterThanOrEqual(title.y + title.height);
          expect(selector.width).toBeCloseTo(first.width, 0);
        }
      });
    });
  }
}
