import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { waitForLayoutSettled } from "../support/layout";
import { signIn } from "../support/login";

/**
 * FIX-27: one empty-state pattern across the app. Every empty read surface of
 * a new account is an unboxed EmptyState (no border, fill or shadow, also
 * inside a card), a heading plus at most one outlined action that is not a
 * copy of the screen's primary. Swept on every screen at 390px and 1280px, in Japanese and English.
 */

type Locale = "ja" | "en";
type Screen = {
  path: string | ((exerciseId: string) => string);
  /** Typed into the screen's search box (a search with no match). */
  search?: string;
  /** The empty states the screen shows, by heading, in reading order. */
  titles: string[];
  /** The action of each empty state with one, by its heading. */
  actions?: Record<string, string>;
};

const SCREENS: Record<Locale, Record<string, Screen>> = {
  ja: {
    today: {
      path: "/today",
      titles: ["この日の栄養目標はありません", "今日の食事はまだ記録されていません", "進行中のセッションはありません", "テンプレートはまだありません", "今日の体組成はまだ記録されていません", "進行中の目標はありません"],
      actions: { この日の栄養目標はありません: "目標を設定する", テンプレートはまだありません: "テンプレートを作成", 進行中の目標はありません: "目標を設定する" },
    },
    progress: {
      path: "/progress",
      titles: ["この期間の食事記録はありません", "この期間の体組成記録はありません", "進行中の目標はありません", "完了したセッションはまだありません"],
      actions: {
        この期間の食事記録はありません: "食事を記録する",
        この期間の体組成記録はありません: "体組成を記録する",
        進行中の目標はありません: "目標を設定する",
        完了したセッションはまだありません: "ワークアウトを記録する",
      },
    },
    goals: { path: "/progress/goals", titles: ["進行中の目標はありません", "終了した目標はまだありません"] },
    body: { path: "/progress/body", titles: ["体組成の記録はまだありません"] },
    workouts: { path: "/workouts", titles: ["テンプレートはまだありません", "この日の記録はありません"], actions: { テンプレートはまだありません: "テンプレートを作成" } },
    history: { path: "/workouts/history", titles: ["完了したセッションはまだありません"], actions: { 完了したセッションはまだありません: "ワークアウトを記録する" } },
    templates: { path: "/workouts/templates", titles: ["テンプレートはまだありません"] },
    exercises: { path: "/workouts/exercises", search: "zzzz", titles: ["条件に合う種目はありません"], actions: { 条件に合う種目はありません: "絞り込みを解除" } },
    exerciseProgress: { path: (id) => `/workouts/exercises/${id}/progress`, titles: ["この期間の記録はありません"], actions: { この期間の記録はありません: "ワークアウトを記録する" } },
    meals: { path: "/meals", titles: ["この日の栄養目標はありません"], actions: { この日の栄養目標はありません: "目標を設定する" } },
    foods: { path: "/meals/foods", search: "zzzz", titles: ["条件に合う食品はありません"], actions: { 条件に合う食品はありません: "「zzzz」を作成" } },
    menus: { path: "/meals/menus", titles: ["メニューはまだありません"] },
    targets: { path: "/meals/targets", titles: ["設定した目標はまだありません"] },
  },
  en: {
    today: {
      path: "/today",
      titles: ["No nutrition target for this day", "No meals logged today yet", "No session in progress", "No templates yet", "No body composition logged today yet", "No goal in progress"],
      actions: { "No nutrition target for this day": "Set targets", "No templates yet": "Create template", "No goal in progress": "Set a goal" },
    },
    progress: {
      path: "/progress",
      titles: ["No meals recorded in this period", "No body composition recorded in this period", "No goal in progress", "No completed sessions yet"],
      actions: {
        "No meals recorded in this period": "Log a meal",
        "No body composition recorded in this period": "Record body composition",
        "No goal in progress": "Set a goal",
        "No completed sessions yet": "Log a workout",
      },
    },
    goals: { path: "/progress/goals", titles: ["No goal in progress", "No ended goals yet"] },
    body: { path: "/progress/body", titles: ["No body composition records yet"] },
    workouts: { path: "/workouts", titles: ["No templates yet", "No workouts on this day"], actions: { "No templates yet": "Create template" } },
    history: { path: "/workouts/history", titles: ["No completed sessions yet"], actions: { "No completed sessions yet": "Record a workout" } },
    templates: { path: "/workouts/templates", titles: ["No templates yet"] },
    exercises: { path: "/workouts/exercises", search: "zzzz", titles: ["No exercises match"], actions: { "No exercises match": "Clear filters" } },
    exerciseProgress: { path: (id) => `/workouts/exercises/${id}/progress`, titles: ["No records in this period"], actions: { "No records in this period": "Record a workout" } },
    meals: { path: "/meals", titles: ["No nutrition target for this day"], actions: { "No nutrition target for this day": "Set targets" } },
    foods: { path: "/meals/foods", search: "zzzz", titles: ["No foods match"], actions: { "No foods match": "Create “zzzz”" } },
    menus: { path: "/meals/menus", titles: ["No menus yet"] },
    targets: { path: "/meals/targets", titles: ["No targets set yet"] },
  },
};

async function useLocale(page: Page, locale: Locale) {
  if (locale === "ja") return;
  const response = await page.request.patch("/api/v1/profile", { headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() }, data: { version: 1, locale } });
  expect(response.ok()).toBe(true);
}

/** What each visible empty state of the main area draws: its box, its headings and its actions. */
function emptyStates(page: Page) {
  return page.locator("#main .ui-empty").evaluateAll((nodes) =>
    nodes
      .filter((node) => (node as HTMLElement).offsetParent !== null)
      .map((node) => {
        const style = getComputedStyle(node);
        const actions = [...node.querySelectorAll("a, button")];
        return {
          box: {
            border: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].join(" "),
            background: style.backgroundColor,
            image: style.backgroundImage,
            shadow: style.boxShadow,
          },
          inCard: node.closest(".ui-card") !== null,
          // Every element between the empty state and its card (or the main area): none may draw a box either (AI-9).
          wrappers: (() => {
            const boxes: string[] = [];
            for (let el = node.parentElement; el && !el.matches(".ui-card, #main"); el = el.parentElement) {
              const s = getComputedStyle(el);
              const bordered = [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].some((w) => w !== "0px");
              if (bordered || s.backgroundColor !== "rgba(0, 0, 0, 0)" || s.backgroundImage !== "none" || s.boxShadow !== "none") boxes.push(el.className || el.tagName);
            }
            return boxes;
          })(),
          headings: [...node.querySelectorAll("h1, h2, h3, h4, h5, h6")].map((h) => h.textContent?.trim() ?? ""),
          firstIsHeading: /^H[1-6]$/.test(node.firstElementChild?.tagName ?? ""),
          actions: actions.map((a) => ({ text: a.textContent?.trim() ?? "", secondary: a.classList.contains("ui-button--secondary"), primary: a.classList.contains("ui-button--primary") })),
        };
      }),
  );
}

/** The screen's own primary actions outside the empty states: the floating action and any filled button. */
function primaries(page: Page) {
  return page
    .locator("#main .ui-floating-action, #main .ui-button--primary")
    .evaluateAll((nodes) => nodes.filter((node) => !node.closest(".ui-empty")).map((node) => node.textContent?.trim() ?? ""));
}

for (const width of [390, 1280]) {
  for (const locale of ["ja", "en"] as const) {
    test(`every empty state is unboxed, a heading and at most one outlined action, never the screen's primary (${width}px ${locale})`, async ({ page, context }) => {
      test.setTimeout(180_000);
      await page.setViewportSize({ width, height: 900 });
      await signIn(context);
      await useLocale(page, locale);
      const exercises = (await (await page.request.get("/api/v1/exercises")).json()) as { items: { id: string }[] };
      const exerciseId = exercises.items[0]!.id;

      for (const [name, screen] of Object.entries(SCREENS[locale])) {
        const path = typeof screen.path === "function" ? screen.path(exerciseId) : screen.path;
        await page.goto(path);
        if (screen.search) await page.locator("#main input[type=search]").first().fill(screen.search);
        const last = screen.titles.at(-1)!;
        await expect(page.locator("#main .ui-empty").getByRole("heading", { name: last, exact: true }).first(), name).toBeVisible();
        await waitForLayoutSettled(page);

        const states = await emptyStates(page);
        expect(states.map((state) => state.headings), name).toEqual(screen.titles.map((title) => [title]));
        const primary = await primaries(page);
        for (const state of states) {
          const title = state.headings[0]!;
          const where = `${name}: ${title}`;
          expect(state.box, where).toEqual({ border: "0px 0px 0px 0px", background: "rgba(0, 0, 0, 0)", image: "none", shadow: "none" });
          expect(state.wrappers, where).toEqual([]);
          expect(state.firstIsHeading, where).toBe(true);
          expect(state.actions.length, where).toBeLessThanOrEqual(1);
          for (const action of state.actions) {
            expect(action, where).toMatchObject({ secondary: true, primary: false });
            expect(primary, where).not.toContain(action.text);
          }
          const expected = screen.actions?.[title];
          if (expected) expect(state.actions.map((a) => a.text), where).toEqual([expected]);
          else expect(state.actions, where).toEqual([]);
        }
      }
    });
  }
}

test.describe("empty screens say it once and offer only possible actions", () => {
  test.use({ viewport: { width: 390, height: 900 } });

  test("Today's empty meals card has no 未記録 tiles under its heading", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/today");
    const meals = page.getByTestId("today-meals");
    await expect(meals.locator(".ui-empty").getByRole("heading", { name: "今日の食事はまだ記録されていません" })).toBeVisible();
    await expect(meals.getByRole("list", { name: "食事区分ごとの記録状態" })).toHaveCount(0);
    await expect(meals.getByText("未記録", { exact: true })).toHaveCount(0);
  });

  for (const width of [390, 1280]) {
    test(`an empty state sits as far under its card title as the sibling cards' content (16px), ${width}px`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 900 });
      await signIn(context);
      const gapUnderTitle = async (card: ReturnType<Page["locator"]>, below: string) => {
        const title = (await card.locator(":scope > .ui-card__title").boundingBox())!;
        const next = (await card.locator(below).first().boundingBox())!;
        return Math.round(next.y - (title.y + title.height));
      };
      await page.goto("/today");
      await expect(page.getByTestId("body-goal-panel").locator(".ui-empty")).toBeVisible();
      for (const id of ["today-meals", "today-workout", "today-body", "body-goal-panel"]) {
        expect(await gapUnderTitle(page.getByTestId(id), ".ui-empty"), id).toBe(16);
      }
      await page.goto("/progress");
      await expect(page.getByTestId("body-goal-panel").locator(".ui-empty")).toBeVisible();
      expect(await gapUnderTitle(page.getByTestId("body-goal-panel"), ".ui-empty"), "progress goal").toBe(16);
      // The cards' standing links sit in a footer row of their own, apart from the empty state's one next step.
      for (const id of ["nutrition-trend", "exercise-progress-links"]) {
        const footer = page.getByTestId(id).locator(":scope > .pg-links");
        await expect(footer).toBeVisible();
        expect(await footer.evaluate((el) => getComputedStyle(el).borderTopWidth), id).toBe("1px");
        const empty = (await page.getByTestId(id).locator(".ui-empty").boundingBox())!;
        const link = (await footer.getByRole("link").boundingBox())!;
        // A line 16px under the empty state, the link 16px under the line.
        expect(link.y - (empty.y + empty.height), id).toBeGreaterThanOrEqual(32);
      }
      await page.goto("/workouts");
      const start = page.locator(".wk-day__start");
      await expect(start.locator(".ui-empty")).toBeVisible();
      expect(await gapUnderTitle(start, ":scope > .wk-subtitle"), "workouts start").toBe(16);
    });
  }

  test("Progress shows no filled button while every trend is empty", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/progress");
    await expect(page.locator("#main .ui-empty").getByRole("heading", { name: "完了したセッションはまだありません" })).toBeVisible();
    await expect(page.locator("#main .ui-empty").getByRole("heading", { name: "この期間の体組成記録はありません" })).toBeVisible();
    await expect(page.locator("#main .ui-button--primary")).toHaveCount(0);
  });

  test("a long search text in the food catalog's create stays inside the card at 320px (FIX-27)", async ({ page, context }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await signIn(context);
    await page.goto("/meals/foods");
    const query = "Supercalifragilisticexpialidociousproteinpancakemix";
    await page.locator("#main input[type=search]").fill(query);
    const action = page.locator("#main .ui-empty").getByRole("link", { name: `「${query}」を作成` });
    await expect(action).toBeVisible();
    const card = await page.locator("#main .ui-card").filter({ has: page.locator(".ui-empty") }).boundingBox();
    const box = await action.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(card!.x + card!.width);
    expect(await action.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test("Menus offers no 「メニューから追加」 without a menu", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/menus");
    await expect(page.locator("#main .ui-empty").getByRole("heading", { name: "メニューはまだありません" })).toBeVisible();
    await expect(page.locator("#main").getByRole("button", { name: "メニューから追加" })).toHaveCount(0);
  });

  test("toggling 「アーカイブ済みも表示」 keeps 「メニューから追加」 and the checkbox in place while the list reloads", async ({ page, context }) => {
    await signIn(context);
    const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });
    const foods = (await (await page.request.get(`/api/v1/foods?q=${encodeURIComponent("ごはん")}`)).json()) as { items: { id: string; name: string }[] };
    const rice = foods.items.find((food) => food.name === "ごはん(精白米)")!;
    expect((await page.request.post("/api/v1/custom-menus", { headers: headers(), data: { name: "朝の定番", items: [{ foodId: rice.id, quantity: 150 }] } })).status()).toBe(201);
    // The list with archived menus answers late, so the screen is caught while it loads.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/v1/custom-menus?includeArchived=true", async (route) => {
      await held;
      await route.fallback();
    });

    await page.goto("/meals/menus");
    const add = page.locator("#main").getByRole("button", { name: "メニューから追加", exact: true });
    const archived = page.getByLabel("アーカイブ済みも表示");
    await expect(add).toBeVisible();
    const before = (await archived.boundingBox())!;
    await archived.check();
    await expect(page.locator("#main").getByRole("status").filter({ hasText: "読み込み中" })).toBeVisible();
    await expect(add).toBeVisible();
    const during = (await archived.boundingBox())!;
    expect({ x: during.x, y: during.y }).toEqual({ x: before.x, y: before.y });
    release();
    await expect(page.getByRole("list", { name: "メニュー一覧" }).getByText("朝の定番")).toBeVisible();
    await expect(add).toBeVisible();
    await archived.uncheck();
    await expect(add).toBeVisible();
    expect((await archived.boundingBox())!.y).toBe(before.y);
  });

  test("Menus offers no 「メニューから追加」 with archived menus only, shown or not; a live menu brings it back", async ({ page, context }) => {
    await signIn(context);
    const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });
    const foods = (await (await page.request.get(`/api/v1/foods?q=${encodeURIComponent("ごはん")}`)).json()) as { items: { id: string; name: string }[] };
    const rice = foods.items.find((food) => food.name === "ごはん(精白米)")!;
    const created = await page.request.post("/api/v1/custom-menus", { headers: headers(), data: { name: "古い定番", items: [{ foodId: rice.id, quantity: 150 }] } });
    expect(created.status()).toBe(201);
    const menu = (await created.json()) as { id: string; version: number };
    const archived = await page.request.patch(`/api/v1/custom-menus/${menu.id}`, { headers: headers(), data: { version: menu.version, archived: true } });
    expect(archived.ok()).toBe(true);

    await page.goto("/meals/menus");
    const add = page.locator("#main").getByRole("button", { name: "メニューから追加", exact: true });
    await expect(page.locator("#main .ui-empty").getByRole("heading", { name: "メニューはまだありません" })).toBeVisible();
    await expect(add).toHaveCount(0);
    await page.getByLabel("アーカイブ済みも表示").check();
    await expect(page.getByRole("list", { name: "メニュー一覧" }).getByText("古い定番")).toBeVisible();
    await expect(add).toHaveCount(0);

    const live = await page.request.post("/api/v1/custom-menus", { headers: headers(), data: { name: "朝の定番", items: [{ foodId: rice.id, quantity: 150 }] } });
    expect(live.status()).toBe(201);
    await page.reload();
    await expect(add).toBeVisible();
  });
});
