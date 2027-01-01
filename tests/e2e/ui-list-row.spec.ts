import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { waitForLayoutSettled } from "./support/layout";
import { signIn } from "./support/login";

/**
 * UI-5 (audit P2): the eight lists of the app — exercises, foods, templates,
 * menus, history, the workout day, meal entries and body records — draw one
 * row (`ListRow`): 14px 16px padding, the card's 8px radius, the row surface,
 * always inside a card; a name line, muted meta, badges; the whole row is the
 * link when it only opens something; secondary actions in one row at the end,
 * under the content. Pinned in absolute pixels at 390px and 1280px, ja and en.
 */

type Locale = "ja" | "en";
const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

async function send<T>(page: Page, method: "post" | "patch" | "put", path: string, data: unknown): Promise<T> {
  const response = await page.request[method](path, { headers: headers(), data });
  expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}

async function useLocale(page: Page, locale: Locale) {
  if (locale === "ja") return;
  const profile = (await (await page.request.get("/api/v1/profile")).json()) as { version: number };
  const switched = await page.request.patch("/api/v1/profile", { data: { version: profile.version, locale }, headers: headers() });
  expect(switched.status()).toBe(200);
}

/** One of each: an own exercise and food, a template, a menu, a completed session today, a meal entry and a body record today. */
async function seed(page: Page) {
  const today = ((await (await page.request.get("/api/v1/contributions")).json()) as { today: string }).today;
  const catalog = (await (await page.request.get("/api/v1/exercises")).json()) as { items: { id: string; name: string }[] };
  const bench = catalog.items.find((e) => e.name === "Barbell Bench Press")!.id;
  await send(page, "post", "/api/v1/exercises", { name: "片手ケーブルカール", category: "arms", equipment: "cable", recordMode: "weighted", sideMultiplier: 2 });
  const food = await send<{ id: string }>(page, "post", "/api/v1/foods", { name: "自作グラノーラ", baseUnit: "g", calories: 400, proteinG: 10, fatG: 8, carbG: 70 });
  await send(page, "post", "/api/v1/custom-menus", { name: "朝定食", items: [{ foodId: food.id, quantity: 50 }] });
  await send(page, "post", "/api/v1/workout-templates", { name: "胸の日", exerciseIds: [bench] });
  const session = await send<{ id: string; version: number }>(page, "post", "/api/v1/workout-sessions", { name: "胸トレ" });
  const entry = await send<{ id: string }>(page, "post", `/api/v1/workout-sessions/${session.id}/exercises`, { exerciseId: bench });
  await send(page, "post", `/api/v1/workout-sessions/${session.id}/exercises/${entry.id}/sets`, { weightKg: 60, reps: 8 });
  // An entered duration (WK-6) gives the history row its figure.
  await send(page, "patch", `/api/v1/workout-sessions/${session.id}`, { version: session.version, status: "completed", durationSeconds: 45 * 60 });
  await send(page, "post", "/api/v1/food-entries", { foodId: food.id, localDate: today, meal: "breakfast", quantity: 50 });
  await send(page, "put", `/api/v1/body-records/${today}`, { weightKg: 70.5, bodyFatPercent: 18.2, version: null });
}

type ListCase = {
  name: string;
  path: string;
  /** The list on the screen (rows of other lists on the page are not counted). */
  list: (page: Page) => Locator;
  /** The row only opens something: the whole row is the link. */
  link: boolean;
  /** The row carries secondary actions. */
  actions: boolean;
  /** Record rows (FIX-32): once the row has room, the actions sit at the end of its name and meta lines. */
  inlineActions?: boolean;
  /** The card is the start panel of the Workouts day (the feature panel, its own 10px radius) rather than a plain card. */
  featureCard?: boolean;
};

const LISTS: ListCase[] = [
  { name: "exercises", path: "/workouts/exercises", list: (p) => p.locator(".ui-list").first(), link: true, actions: false },
  { name: "foods", path: "/meals/foods", list: (p) => p.locator(".ui-list").first(), link: true, actions: false },
  { name: "templates", path: "/workouts/templates", list: (p) => p.locator(".ui-list").first(), link: true, actions: false },
  { name: "menus", path: "/meals/menus", list: (p) => p.locator(".ui-list").first(), link: false, actions: true },
  { name: "history", path: "/workouts/history", list: (p) => p.locator(".ui-list").first(), link: false, actions: false },
  { name: "workout day", path: "/workouts", list: (p) => p.locator(".wk-day__list .ui-list"), link: true, actions: false },
  { name: "meal entries", path: "/meals", list: (p) => p.locator('[data-meal="breakfast"] .ui-list'), link: false, actions: true, inlineActions: true },
  { name: "body records", path: "/progress/body", list: (p) => p.locator(".body-screen__list .ui-list"), link: false, actions: true, inlineActions: true },
  // UI-9: the templates to start from, beside the workout day's sessions and on Today; the start is the row's action.
  { name: "start from a template (workouts day)", path: "/workouts", list: (p) => p.locator(".wk-day__start .ui-list"), link: false, actions: true },
  { name: "start from a template (today)", path: "/today", list: (p) => p.getByTestId("today-workout").locator(".ui-list"), link: false, actions: true },
];

/** The computed look and box of a row and its parts, and the surface it sits on. */
async function rowMetrics(row: Locator) {
  return row.evaluate((el) => {
    const box = (node: Element | null) => {
      if (!node) return null;
      const r = node.getBoundingClientRect();
      return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const style = getComputedStyle(el);
    // The first ancestor that paints a surface is the card the row sits in.
    let card: Element | null = el.parentElement;
    while (card && getComputedStyle(card).backgroundColor === "rgba(0, 0, 0, 0)") card = card.parentElement;
    const cardStyle = card ? getComputedStyle(card) : null;
    const title = el.querySelector(".ui-list-row__title");
    const meta = el.querySelector(".ui-list-row__meta");
    const main = el.querySelector(":scope > .ui-list-row__main");
    const actions = el.querySelector(":scope > .ui-list-row__actions");
    return {
      tag: el.tagName,
      padding: style.padding,
      radius: style.borderRadius,
      background: style.backgroundColor,
      row: box(el),
      overflow: el.scrollWidth - el.clientWidth,
      card: card
        ? { tag: card.tagName, background: cardStyle!.backgroundColor, border: `${cardStyle!.borderTopWidth} ${cardStyle!.borderTopStyle}`, radius: cardStyle!.borderRadius, isBody: card === document.body }
        : null,
      title: title ? { box: box(title), size: getComputedStyle(title).fontSize, weight: getComputedStyle(title).fontWeight } : null,
      meta: meta ? { size: getComputedStyle(meta).fontSize, color: getComputedStyle(meta).color } : null,
      main: main ? { tag: main.tagName, box: box(main) } : null,
      actions: actions ? { box: box(actions), buttons: actions.querySelectorAll("button").length, inMain: Boolean(main?.contains(actions)) } : null,
    };
  });
}

const SURFACE = "rgb(23, 26, 29)";
const CARD = "rgb(17, 20, 23)";
const MUTED = "rgb(170, 171, 175)";

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
]) {
  for (const locale of ["ja", "en"] as const) {
    test.describe(`${viewport.width}px ${locale}`, () => {
      test.use({ viewport });

      test("the lists draw one row: padding, radius, surface, inside a card, name line, meta, actions at the end (UI-5)", async ({ page, context }) => {
        await signIn(context);
        await useLocale(page, locale);
        await seed(page);
        const seen: Record<string, Awaited<ReturnType<typeof rowMetrics>>> = {};
        for (const list of LISTS) {
          await page.goto(list.path);
          const rows = list.list(page).locator(":scope > .ui-list-row");
          await expect(rows.first(), list.name).toBeVisible();
          await waitForLayoutSettled(page);
          const m = await rowMetrics(rows.first());
          seen[list.name] = m;
          expect(m.tag, list.name).toBe("LI");
          expect(m.padding, list.name).toBe("14px 16px");
          expect(m.radius, list.name).toBe("8px");
          expect(m.background, list.name).toBe(SURFACE);
          expect(m.overflow, `${list.name} does not scroll sideways`).toBeLessThanOrEqual(0);
          // Always inside a card: the card surface, its 1px line and radius.
          expect(m.card, list.name).toMatchObject({ background: CARD, border: "1px solid", radius: list.featureCard ? "10px" : "8px", isBody: false });
          // The name line starts at the row's padding, in one size and weight.
          expect(m.title!.box!.x - m.row!.x, `${list.name} title x`).toBeCloseTo(16, 0);
          expect(m.title!.box!.y - m.row!.y, `${list.name} title y`).toBeGreaterThanOrEqual(13.5);
          expect(m.title!.box!.y - m.row!.y, `${list.name} title y`).toBeLessThanOrEqual(26);
          expect(m.title!.size, list.name).toBe("17px");
          expect(m.title!.weight, list.name).toBe("590");
          expect(m.meta, `${list.name} has a meta line`).not.toBeNull();
          expect(m.meta!.size, list.name).toBe("14px");
          expect(m.meta!.color, list.name).toBe(MUTED);
          if (list.link) {
            // The whole row is the link (one tap target, edge to edge).
            expect(m.main!.tag, list.name).toBe("A");
            expect(m.main!.box).toEqual(m.row);
          }
          if (list.actions) {
            // One place for actions: a row of outlined buttons under the content, at the end.
            expect(m.actions, `${list.name} actions`).not.toBeNull();
            expect(m.actions!.inMain, list.name).toBe(false);
            expect(m.actions!.buttons, list.name).toBeGreaterThan(0);
            const beside = list.inlineActions && viewport.width >= 1024;
            if (beside) {
              // Record rows at 1280: at the end of the name and meta lines, centred on them (FIX-32).
              expect(m.actions!.box!.y, `${list.name} actions beside the main part`).toBeLessThan(m.main!.box!.bottom);
              expect(m.actions!.box!.x, `${list.name} actions after the main part`).toBeGreaterThanOrEqual(m.main!.box!.right);
            } else {
              expect(m.actions!.box!.y, `${list.name} actions under the main part`).toBeGreaterThanOrEqual(m.main!.box!.bottom);
            }
            expect(m.row!.right - m.actions!.box!.right, `${list.name} actions end at the padding`).toBeCloseTo(16, 0);
            // Idle save states under the actions take no room: the row's padding is the only space below them.
            // Beside the lines, the lowest part is the row's last one (the main part, or a body under both such as a
            // meal entry's nutrient details).
            const lowest = beside
              ? await rows.first().evaluate((row) => Math.max(...Array.from(row.children, (part) => part.getBoundingClientRect().bottom)))
              : m.actions!.box!.bottom;
            expect(m.row!.bottom - lowest, `${list.name} space under the actions`).toBeCloseTo(14, 0);
            const last = rows.first().locator(":scope > .ui-list-row__actions button").last();
            const lastBox = (await last.boundingBox())!;
            expect(m.row!.right - (lastBox.x + lastBox.width), `${list.name} last action at the end`).toBeCloseTo(16, 0);
            for (const button of await rows.first().locator(":scope > .ui-list-row__actions button").all()) {
              await expect(button).toHaveClass(/ui-button--secondary/);
            }
          } else {
            expect(m.actions, list.name).toBeNull();
          }
        }
        // One width per kind of screen: the four catalogs/lists of two columns share the row width at 1280px.
        if (viewport.width === 1280) {
          const widths = ["exercises", "foods", "templates", "menus", "history"].map((name) => Math.round(seen[name]!.row!.width));
          expect(new Set(widths).size, `row widths ${widths.join(", ")}`).toBe(1);
        }
      });

      test("a template row starts its session from the row's action, named with the template (UI-9)", async ({ page, context }) => {
        await signIn(context);
        await useLocale(page, locale);
        await seed(page);
        const name = locale === "en" ? 'Start with template "胸の日"' : "テンプレート「胸の日」で開始";
        const short = locale === "en" ? "Start" : "開始";
        for (const path of ["/workouts", "/today"]) {
          await page.goto(path);
          const list = page.getByRole("list", { name: locale === "en" ? "Start from a template" : "テンプレートから開始" });
          const row = list.locator(":scope > .ui-list-row").filter({ hasText: "胸の日" });
          await expect(row, path).toBeVisible();
          // The main part is not a link or button: the start is the one action, at the end of the row's actions.
          await expect(row.locator(":scope > .ui-list-row__main")).toHaveJSProperty("tagName", "DIV");
          const start = row.locator(":scope > .ui-list-row__actions").getByRole("button", { name });
          await expect(start).toBeVisible();
          await expect(start).toHaveText(short);
          await expect(row.locator(".ui-list-row__meta")).toHaveText(/ · Barbell Bench Press$/);
          // One line inside the row (B-062: the ja label broke mid-word at 390px).
          const fits = await start.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().height < 56);
          expect(fits, path).toBe(true);
        }
        // It starts the session from the template.
        await page.goto("/workouts");
        await page.getByRole("button", { name }).click();
        await expect(page).toHaveURL(/\/workouts\/sessions\//);
      });

      test("the workout day's 「開く」/「再開する」 reads as an action: a trailing chevron, not a figure (UI-9)", async ({ page, context }) => {
        await signIn(context);
        await useLocale(page, locale);
        await seed(page);
        await page.goto("/workouts");
        const row = page.locator(".wk-day__list .ui-list > .ui-list-row").first();
        await expect(row).toBeVisible();
        const aside = row.locator(".ui-list-row__aside");
        await expect(aside).toHaveText(locale === "en" ? "Open" : "開く");
        await expect(aside).toHaveClass(/ui-list-row__aside--action/);
        const chevron = aside.locator("svg");
        await expect(chevron).toBeVisible();
        await expect(chevron).toHaveAttribute("aria-hidden", "true");
        const look = await aside.evaluate((el) => {
          const icon = el.querySelector("svg")!.getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(el.firstChild!);
          const words = text.getBoundingClientRect();
          return { iconLeft: icon.left, wordsRight: words.right, iconWidth: icon.width, color: getComputedStyle(el).color, weight: getComputedStyle(el).fontWeight };
        });
        // After the word, small, in the muted text color at body weight (subtle, not a bold figure).
        expect(look.iconLeft).toBeGreaterThanOrEqual(look.wordsRight);
        expect(look.iconWidth).toBeLessThanOrEqual(18);
        expect(look.color).toBe(MUTED);
        expect(Number(look.weight)).toBeLessThan(590);
        // The link's name stays its text (the chevron is decoration).
        await expect(row.getByRole("link")).toHaveAccessibleName(/^胸トレ/);
        // A figure (the history's duration) keeps its plain look: no chevron.
        await page.goto("/workouts/history");
        const figure = page.locator(".ui-list > .ui-list-row .ui-list-row__aside").first();
        await expect(figure).toBeVisible();
        await expect(figure.locator("svg")).toHaveCount(0);
        await expect(figure).not.toHaveClass(/ui-list-row__aside--action/);
      });

    });
  }
}

test("hover lights only the part that opens: the whole row when it is the link, only the main part when actions follow (UI-9)", async ({ page }) => {
  await page.goto("/ui-fixtures");
  const HIGH = "rgb(29, 32, 36)";
  const NONE = "rgba(0, 0, 0, 0)";
  const list = page.getByRole("list", { name: "行の一覧" });
  const alone = list.locator(":scope > .ui-list-row").filter({ hasText: "行のリンク" });
  const split = list.locator(":scope > .ui-list-row").filter({ hasText: "行のボタン" });
  const background = (locator: typeof alone) => locator.evaluate((el) => getComputedStyle(el).backgroundColor);
  const target = split.locator(":scope > .ui-list-row__target");
  const action = split.getByRole("button", { name: "行の操作" });
  await expect(action).toBeVisible();

  // A row that only opens something: the whole row lights up.
  await alone.locator(".ui-list-row__target").hover();
  await expect.poll(() => background(alone)).toBe(HIGH);

  // A row with actions: hovering its main part lights that part only, its actions stay on the row's surface.
  await target.hover();
  await expect.poll(() => background(target)).toBe(HIGH);
  expect(await background(split)).toBe(SURFACE);
  const lit = (await target.boundingBox())!;
  const actions = (await split.locator(":scope > .ui-list-row__actions").boundingBox())!;
  expect(lit.y + lit.height).toBeLessThanOrEqual(actions.y + 0.5);

  // Hovering an action lights neither the row nor its main part.
  await action.hover();
  await expect.poll(() => background(target)).toBe(NONE);
  expect(await background(split)).toBe(SURFACE);
});
