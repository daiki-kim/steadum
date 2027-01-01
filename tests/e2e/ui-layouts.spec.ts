import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { waitForLayoutSettled, waitForTodayLoaded } from "./support/layout";
import { signIn } from "./support/login";

/**
 * UI-7 (audit P4): three named page layouts from src/ui, pinned in pixels at
 * 390px, 1024px and 1280px, ja and en.
 *
 * - "log" (`LogLayout`): the summary, input or start on the left, the records
 *   on the right, 2:3 from 1024px; one column on a phone, the left part first.
 *   Meals day, Workouts day, Body, Targets and Goals.
 * - "form" (`Page layout="form"`): every new, detail and edit page of a
 *   definition is one column at most 720px wide, from the content's left edge.
 * - "dashboard": Today and Progress stack their groups 32px apart (Today keeps
 *   its measured placement, UX-5).
 */

type Locale = "ja" | "en";
const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

async function post<T>(page: Page, path: string, data: unknown): Promise<T> {
  const response = await page.request.post(path, { headers: headers(), data });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}

async function useLocale(page: Page, locale: Locale) {
  if (locale === "ja") return;
  const profile = (await (await page.request.get("/api/v1/profile")).json()) as { version: number };
  const switched = await page.request.patch("/api/v1/profile", { data: { version: profile.version, locale }, headers: headers() });
  expect(switched.status()).toBe(200);
}

type Fixture = { exercise: string; bench: string; food: string; menu: string; template: string };

async function seed(page: Page): Promise<Fixture> {
  const catalog = (await (await page.request.get("/api/v1/exercises")).json()) as { items: { id: string; name: string }[] };
  const bench = catalog.items.find((e) => e.name === "Barbell Bench Press")!.id;
  const exercise = await post<{ id: string }>(page, "/api/v1/exercises", { name: "片手ケーブルカール", category: "arms", equipment: "cable", recordMode: "weighted", sideMultiplier: 2 });
  const food = await post<{ id: string }>(page, "/api/v1/foods", { name: "自作グラノーラ", baseUnit: "g", calories: 400, proteinG: 10, fatG: 8, carbG: 70 });
  const menu = await post<{ id: string }>(page, "/api/v1/custom-menus", { name: "朝定食", items: [{ foodId: food.id, quantity: 50 }] });
  const template = await post<{ id: string }>(page, "/api/v1/workout-templates", { name: "胸の日", exerciseIds: [bench] });
  return { exercise: exercise.id, bench, food: food.id, menu: menu.id, template: template.id };
}

type Box = { x: number; top: number; width: number; right: number; bottom: number };
const box = async (locator: Locator): Promise<Box> => {
  const b = (await locator.boundingBox())!;
  const scrollY = await locator.page().evaluate(() => window.scrollY);
  return { x: b.x, top: b.y + scrollY, width: b.width, right: b.x + b.width, bottom: b.y + scrollY + b.height };
};

/** The main area's content box (inside its padding): where every page starts and how wide it may be. */
const contentBox = (page: Page) =>
  page.locator("#main").evaluate((el) => {
    const r = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const left = r.left + parseFloat(style.paddingLeft);
    return { left, width: r.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) };
  });

/** The five log screens: what the left part holds (in reading order) and what the right part holds. */
const LOG_SCREENS: Array<{ path: string; side: (page: Page) => Locator[]; main: (page: Page) => Locator }> = [
  { path: "/meals", side: (p) => [p.locator(".ml-summary")], main: (p) => p.locator(".ml-meals") },
  { path: "/workouts", side: (p) => [p.locator(".wk-day__start")], main: (p) => p.locator(".wk-day__list") },
  { path: "/progress/body", side: (p) => [p.locator(".body-screen__entry")], main: (p) => p.locator(".body-screen__list") },
  { path: "/meals/targets", side: (p) => [p.locator(".ml-targets__form")], main: (p) => p.locator(".ml-targets__history") },
  { path: "/progress/goals", side: (p) => [p.getByTestId("goal-active"), p.getByTestId("goal-new")], main: (p) => p.getByTestId("goal-past") },
];

const FORM_SCREENS = (f: Fixture) => [
  "/workouts/exercises/new",
  `/workouts/exercises/${f.exercise}`,
  "/workouts/templates/new",
  `/workouts/templates/${f.template}`,
  "/meals/foods/new",
  `/meals/foods/${f.food}`,
  "/meals/menus/new",
  `/meals/menus/${f.menu}`,
];

/** Pages of the frame that are not forms: the catalogs, the history, the exercise progress (charts) and the log screens. */
const WIDE_SCREENS = (f: Fixture) => [
  "/workouts/exercises",
  "/workouts/templates",
  "/workouts/history",
  "/meals/foods",
  "/meals/menus",
  `/workouts/exercises/${f.bench}/progress`,
  "/meals/targets",
  "/progress/goals",
  "/progress/body",
];

/** One log screen at `width`: the left part's cards in the left column in reading order, the records right, 2:3 from 1024px. */
async function expectLogLayout(page: Page, width: number, { path, side, main }: (typeof LOG_SCREENS)[number]) {
  await page.goto(path);
  const layout = page.locator("#main .ui-layout--log");
  await expect(layout, path).toHaveCount(1);
  const sideParts = side(page);
  for (const part of sideParts) await expect(part, path).toBeVisible();
  await expect(main(page), path).toBeVisible();
  await waitForLayoutSettled(page);

  // The left part's cards sit in the left column, in reading order; the records in the right one.
  const leftColumn = layout.locator("> .ui-layout__side");
  const rightColumn = layout.locator("> .ui-layout__main");
  for (const part of sideParts) await expect(leftColumn.locator(part), path).toHaveCount(1);
  await expect(rightColumn.locator(main(page)), path).toHaveCount(1);
  const slots = await layout.evaluate((el) => [...el.children].map((child) => child.className));
  expect(slots, path).toEqual(["ui-layout__side", "ui-layout__main"]);

  const all = await box(layout);
  const left = await box(leftColumn);
  const right = await box(rightColumn);
  const content = await contentBox(page);
  expect(Math.abs(all.width - content.width), path).toBeLessThanOrEqual(1);
  if (width >= 1024) {
    // Two columns, 24px apart, 2:3, tops level.
    expect(Math.abs(left.x - all.x), path).toBeLessThanOrEqual(1);
    expect(Math.abs(right.right - all.right), path).toBeLessThanOrEqual(1);
    expect(Math.abs(right.x - left.right - 24), path).toBeLessThanOrEqual(1);
    expect(Math.abs(left.width - ((all.width - 24) * 2) / 5), `${path} left ${left.width} of ${all.width}`).toBeLessThanOrEqual(1);
    expect(Math.abs(right.width - ((all.width - 24) * 3) / 5), path).toBeLessThanOrEqual(1);
    expect(Math.abs(left.top - right.top), path).toBeLessThanOrEqual(1);
  } else {
    // One column, the left part first, full width, 16px apart.
    expect(Math.abs(left.width - all.width), path).toBeLessThanOrEqual(1);
    expect(Math.abs(right.width - all.width), path).toBeLessThanOrEqual(1);
    expect(Math.abs(right.top - left.bottom - 16), path).toBeLessThanOrEqual(1);
  }
  // Cards stacked in the left column keep their order and the column's gap.
  for (let i = 1; i < sideParts.length; i += 1) {
    const above = await box(sideParts[i - 1]!);
    const below = await box(sideParts[i]!);
    expect(Math.abs(below.top - above.bottom - (width >= 1024 ? 24 : 16)), path).toBeLessThanOrEqual(1);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(width);
}

for (const width of [390, 1024, 1280]) {
  for (const locale of ["ja", "en"] as const) {
    test.describe(`${width}px ${locale}`, () => {
      test.use({ viewport: { width, height: 900 } });

      test("the log screens put the summary, input or start left and the records right, 2:3", async ({ page, context }) => {
        await signIn(context);
        await useLocale(page, locale);
        for (const screen of LOG_SCREENS) await expectLogLayout(page, width, screen);
      });

      test("the forms in the log's narrow left column keep their inputs wide enough to read", async ({ page, context }) => {
        await signIn(context);
        await useLocale(page, locale);
        for (const [path, form] of [
          // The kcal input; the percent inputs are 7.5rem by design (DESIGN-7, pinned in meals/targets-screen.spec.ts).
          ["/meals/targets", ".ml-targets__form .ml-target-kcal"],
          ["/progress/goals", '[data-testid="goal-new"]'],
          ["/progress/body", ".body-screen__entry"],
        ] as const) {
          await page.goto(path);
          const inputs = page.locator(`${form} input:not([type="checkbox"]):not([type="radio"])`);
          await expect(inputs.first(), path).toBeVisible();
          await waitForLayoutSettled(page);
          for (const input of await inputs.all()) {
            const inputBox = await box(input);
            expect(inputBox.width, `${path} ${await input.getAttribute("name")}`).toBeGreaterThanOrEqual(160);
          }
        }
      });

      test("a past workout day puts its 「この日に記録」 card left and the day's sessions right, 2:3 (WK-6)", async ({ page, context }) => {
        await signIn(context);
        await useLocale(page, locale);
        const today = ((await (await page.request.get("/api/v1/contributions")).json()) as { today: string }).today;
        const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
        await expectLogLayout(page, width, { path: `/workouts/${yesterday}`, side: (p) => [p.locator(".wk-day__start")], main: (p) => p.locator(".wk-day__list") });
      });

      test("a future workout day without the start card gives the records the whole width", async ({ page, context }) => {
        await signIn(context);
        await useLocale(page, locale);
        const today = ((await (await page.request.get("/api/v1/contributions")).json()) as { today: string }).today;
        // A past day has its own start card since WK-6 (DESIGN-7 2.5); a future day offers no start.
        const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
        await page.goto(`/workouts/${tomorrow}`);
        const layout = page.locator("#main .ui-layout--log");
        await expect(layout.locator(".wk-day__list")).toBeVisible();
        await expect(layout.locator("> .ui-layout__side")).toHaveCount(0);
        await waitForLayoutSettled(page);
        expect(Math.abs((await box(layout.locator("> .ui-layout__main"))).width - (await box(layout)).width)).toBeLessThanOrEqual(1);
      });

      test("new, detail and edit pages are one column at most 720px wide; lists and log screens use the whole width", async ({ page, context }) => {
        await signIn(context);
        await useLocale(page, locale);
        const fixture = await seed(page);
        for (const path of FORM_SCREENS(fixture)) {
          await page.goto(path);
          const frame = page.locator("#main .ui-page");
          await expect(frame.getByRole("heading", { level: 1 }), path).toBeVisible();
          await waitForLayoutSettled(page);
          await expect(frame, path).toHaveClass(/(?:^|\s)ui-page--form(?:\s|$)/);
          const content = await contentBox(page);
          const frameBox = await box(frame);
          expect(Math.abs(frameBox.x - content.left), path).toBeLessThanOrEqual(1);
          expect(Math.abs(frameBox.width - Math.min(720, content.width)), `${path} ${frameBox.width}`).toBeLessThanOrEqual(1);
          // Every card of the body is that one column.
          for (const card of await frame.locator("> .ui-page__body > *").all()) {
            const cardBox = await box(card);
            if (cardBox.width === 0) continue;
            expect(cardBox.right, path).toBeLessThanOrEqual(frameBox.right + 1);
          }
          expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(width);
        }
        for (const path of WIDE_SCREENS(fixture)) {
          await page.goto(path);
          const frame = page.locator("#main .ui-page");
          await expect(frame.getByRole("heading", { level: 1 }), path).toBeVisible();
          await waitForLayoutSettled(page);
          await expect(frame, path).not.toHaveClass(/ui-page--form/);
          expect(Math.abs((await box(frame)).width - (await contentBox(page)).width), path).toBeLessThanOrEqual(1);
        }
      });

      test("Today and Progress stack their groups 32px apart on the dashboard layout", async ({ page, context }) => {
        await signIn(context);
        await useLocale(page, locale);
        for (const path of ["/today", "/progress"]) {
          await page.goto(path);
          const layout = page.locator("#main .ui-layout--dashboard");
          await expect(layout, path).toHaveCount(1);
          const groups = layout.locator("> *");
          await expect(groups.first(), path).toBeVisible();
          // Today's cards load their own data; its groups are measured once every card has (TEST-1).
          if (path === "/today") await waitForTodayLoaded(page);
          else await waitForLayoutSettled(page);
          expect(await layout.evaluate((el) => getComputedStyle(el).display), path).toBe("grid");
          // The last group (across the page) starts 32px under the lowest of the groups above it, at every width.
          const count = await groups.count();
          expect(count, path).toBeGreaterThanOrEqual(3);
          const last = await box(groups.nth(count - 1));
          let lowest = 0;
          for (let i = 0; i < count - 1; i += 1) lowest = Math.max(lowest, (await box(groups.nth(i))).bottom);
          expect(Math.abs(last.top - lowest - 32), path).toBeLessThanOrEqual(1);
          expect(Math.abs(last.width - (await box(layout)).width), path).toBeLessThanOrEqual(1);
          expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(width);
        }
      });
    });
  }
}

/** How many of a field grid's children sit on its first row. */
const fieldsPerRow = (grid: Locator) =>
  grid.evaluate((el) => {
    const tops = [...el.children].map((child) => Math.round(child.getBoundingClientRect().top));
    return tops.filter((top) => top === tops[0]).length;
  });

/**
 * The other side of the container queries above: where a form is wide enough, its fields go two a row, as before
 * UI-7. Today's body card in its right column from 1024px, Body in one column at 768px and the body
 * correction dialog centred on a PC; one a row on a phone (the card and the bottom sheet) and in the log's left column.
 */
for (const locale of ["ja", "en"] as const) {
  test.describe(`form fields per row ${locale}`, () => {
    const cases: Array<{ width: number; path: string; grid: string; perRow: number; dialog?: boolean }> = [
      { width: 1280, path: "/today", grid: '[data-testid="today-body"] .body-fields', perRow: 2 },
      { width: 1024, path: "/today", grid: '[data-testid="today-body"] .body-fields', perRow: 1 },
      { width: 390, path: "/today", grid: '[data-testid="today-body"] .body-fields', perRow: 1 },
      { width: 768, path: "/progress/body", grid: ".body-screen__entry .body-fields", perRow: 2 },
      { width: 1024, path: "/progress/body", grid: ".body-screen__entry .body-fields", perRow: 1 },
      { width: 1280, path: "/progress/body", grid: ".body-screen__entry .body-fields", perRow: 1 },
      { width: 1280, path: "/progress/body", grid: "dialog .body-fields", perRow: 2, dialog: true },
      { width: 1024, path: "/progress/body", grid: "dialog .body-fields", perRow: 2, dialog: true },
      { width: 390, path: "/progress/body", grid: "dialog .body-fields", perRow: 1, dialog: true },
    ];
    for (const { width, path, grid, perRow, dialog } of cases) {
      test(`${path}${dialog ? " correction dialog" : ""} at ${width}px: ${perRow} field(s) a row`, async ({ page, context }) => {
        await page.setViewportSize({ width, height: 900 });
        await signIn(context);
        await useLocale(page, locale);
        if (dialog) {
          const today = ((await (await page.request.get("/api/v1/contributions")).json()) as { today: string }).today;
          const past = new Date(Date.parse(`${today}T00:00:00Z`) - 2 * 86_400_000).toISOString().slice(0, 10);
          const put = await page.request.put(`/api/v1/body-records/${past}`, { headers: headers(), data: { weightKg: 72, bodyFatPercent: null, version: null } });
          expect(put.status()).toBe(201);
        }
        await page.goto(path);
        if (dialog) {
          await page.locator(".body-screen__list").getByRole("button", { name: locale === "ja" ? /の記録を訂正$/ : /^Correct the record of/ }).click();
          await expect(page.getByRole("dialog")).toBeVisible();
        }
        const fields = page.locator(grid);
        await expect(fields).toBeVisible();
        // On Today the body card shares its row with cards that load later (TEST-1).
        if (path === "/today") await waitForTodayLoaded(page);
        else await waitForLayoutSettled(page);
        expect(await fieldsPerRow(fields)).toBe(perRow);
        // Two a row only where each input still has room.
        for (const input of await fields.locator("input").all()) expect((await box(input)).width).toBeGreaterThanOrEqual(perRow === 2 ? 100 : 160);
      });
    }
  });
}
