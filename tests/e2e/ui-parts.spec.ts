import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { settledBox } from "./support/layout";
import { signIn } from "./support/login";

/**
 * The parts every list, detail and edit screen shares (UI-3): one back link
 * (← + body text + grey underline, 「{title}へ戻る」 / "Back to {title}"), the
 * empty-state create button secondary where the primary create is on screen,
 * one submit bar (Goals too: inline button, busy, one-line state) and one
 * "Add from a menu" dialog (Today, Meals day, Menus list) with one width.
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

async function exerciseId(page: Page, name: string): Promise<string> {
  const catalog = (await (await page.request.get("/api/v1/exercises")).json()) as { items: { id: string; name: string }[] };
  return catalog.items.find((e) => e.name === name)!.id;
}

/** The computed look of a back link: its arrow, the text's underline and colours. */
async function backLinkLook(link: Locator) {
  return link.evaluate((el) => {
    const text = el.querySelector(".ui-back-link__text");
    const arrow = el.querySelector("[aria-hidden='true']");
    const style = text ? getComputedStyle(text) : null;
    return {
      arrow: arrow?.textContent ?? null,
      underline: style?.textDecorationLine ?? null,
      underlineColor: style?.textDecorationColor ?? null,
      color: style?.color ?? null,
      weight: style?.fontWeight ?? null,
    };
  });
}

const BACK: Record<Locale, { path: string; text: string; href: string }[]> = {
  ja: [
    { path: "/workouts/exercises/new", text: "種目カタログへ戻る", href: "/workouts/exercises" },
    { path: "/workouts/templates/new", text: "ワークアウトテンプレートへ戻る", href: "/workouts/templates" },
    { path: "/meals/foods/new", text: "食品カタログへ戻る", href: "/meals/foods" },
    { path: "/meals/menus/new", text: "カスタムメニューへ戻る", href: "/meals/menus" },
    { path: "/progress/goals", text: "進捗へ戻る", href: "/progress" },
    { path: "/progress/body", text: "進捗へ戻る", href: "/progress" },
  ],
  en: [
    { path: "/workouts/exercises/new", text: "Back to the exercise catalog", href: "/workouts/exercises" },
    { path: "/workouts/templates/new", text: "Back to workout templates", href: "/workouts/templates" },
    { path: "/meals/foods/new", text: "Back to the food catalog", href: "/meals/foods" },
    { path: "/meals/menus/new", text: "Back to custom menus", href: "/meals/menus" },
    { path: "/progress/goals", text: "Back to Progress", href: "/progress" },
    { path: "/progress/body", text: "Back to Progress", href: "/progress" },
  ],
};

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
]) {
  for (const locale of ["ja", "en"] as const) {
    test.describe(`${viewport.width}px ${locale}`, () => {
      test.use({ viewport });

      test("every back link has one look and says where it goes (「{title}へ戻る」 / \"Back to {title}\")", async ({ page, context }) => {
        await signIn(context);
        await useLocale(page, locale);
        const bench = await exerciseId(page, "Barbell Bench Press");
        const session = await post<{ id: string }>(page, "/api/v1/workout-sessions", {});
        // Detail screens: an own exercise, a common food, a menu and a template.
        const exercise = await post<{ id: string }>(page, "/api/v1/exercises", { name: "片手ケーブルカール", category: "arms", equipment: "cable", recordMode: "weighted", sideMultiplier: 2 });
        const foods = (await (await page.request.get(`/api/v1/foods?q=${encodeURIComponent("ごはん")}`)).json()) as { items: { id: string }[] };
        const food = foods.items[0]!;
        const menu = await post<{ id: string }>(page, "/api/v1/custom-menus", { name: "朝定食", items: [{ foodId: food.id, quantity: 150 }] });
        const template = await post<{ id: string }>(page, "/api/v1/workout-templates", { name: "胸の日", exerciseIds: [bench] });
        const listBack = (path: string) => BACK[locale].find((screen) => screen.path === `${path}/new`)!;
        const screens = [
          ...BACK[locale],
          { ...listBack("/workouts/exercises"), path: `/workouts/exercises/${exercise.id}` },
          { ...listBack("/meals/foods"), path: `/meals/foods/${food.id}` },
          { ...listBack("/meals/menus"), path: `/meals/menus/${menu.id}` },
          { ...listBack("/workouts/templates"), path: `/workouts/templates/${template.id}` },
          // The exercise detail's title is the exercise's name.
          { path: `/workouts/exercises/${bench}/progress`, text: locale === "ja" ? "Barbell Bench Pressへ戻る" : "Back to Barbell Bench Press", href: `/workouts/exercises/${bench}` },
          // The session keeps its own words (UX-1) but takes the shared look.
          { path: `/workouts/sessions/${session.id}`, text: locale === "ja" ? "この日のセッション一覧" : "Sessions of this day", href: "" },
        ];
        const looks = [];
        for (const screen of screens) {
          await page.goto(screen.path);
          const link = page.locator("#main a.ui-back-link");
          await expect(link, screen.path).toHaveCount(1);
          await expect(link).toBeVisible();
          await expect(link).toHaveAccessibleName(screen.text);
          await expect(link.locator(".ui-back-link__text")).toHaveText(screen.text);
          if (screen.href) await expect(link).toHaveAttribute("href", screen.href);
          const box = (await link.boundingBox())!;
          expect(box.height, screen.path).toBeGreaterThanOrEqual(44);
          expect(box.x + box.width, screen.path).toBeLessThanOrEqual(viewport.width);
          looks.push({ path: screen.path, ...(await backLinkLook(link)) });
        }
        // One look: ←, underlined body text in the link colours (DESIGN.md Links), the same on every screen.
        for (const look of looks) {
          expect(look.arrow, look.path).toBe("←");
          expect(look.underline, look.path).toBe("underline");
          expect({ ...look, path: "" }).toEqual({ ...looks[0]!, path: "" });
        }
        expect(looks[0]!.color).not.toBe(looks[0]!.underlineColor);
      });
    });
  }
}

test.describe("empty states and the screen's primary create (FIX-27)", () => {
  const CREATE: Record<Locale, { exercise: string; food: string; template: string; menu: string }> = {
    ja: { exercise: "種目を作成", food: "食品を作成", template: "テンプレートを作成", menu: "メニューを作成" },
    en: { exercise: "Create exercise", food: "Create food", template: "Create template", menu: "Create menu" },
  };
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1280, height: 800 },
  ]) {
    for (const locale of ["ja", "en"] as const) {
      test(`never repeat the screen's primary create (exercises, foods, templates, menus) at ${viewport.width}px ${locale}`, async ({ page, context }) => {
        await page.setViewportSize(viewport);
        await signIn(context);
        await useLocale(page, locale);
        const words = CREATE[locale];
        for (const { path, create } of [
          // A search with no match, and a new user's empty lists.
          { path: "/workouts/exercises?q=zzzz", create: words.exercise },
          { path: "/meals/foods?q=zzzz", create: words.food },
          { path: "/workouts/templates", create: words.template },
          { path: "/meals/menus", create: words.menu },
        ]) {
          await page.goto(path);
          const empty = page.locator("#main .ui-empty");
          await expect(empty, path).toBeVisible();
          await expect(empty.getByRole("heading"), path).toBeVisible();
          // The create is the floating action only: the empty state is not a second copy of it.
          await expect(empty.getByRole("link", { name: create, exact: true }), path).toHaveCount(0);
          await expect(empty.locator(".ui-button--primary"), path).toHaveCount(0);
          // The one primary create is the floating action (the header's on a PC).
          const primary = page.locator("#main .ui-floating-action");
          await expect(primary, path).toBeVisible();
          await expect(primary).toHaveText(create);
          await expect(page.locator("#main .ui-button--primary")).toHaveCount(1);
        }
      });
    }
  }
});

/** Where a form's phrase is drawn: every element showing it that a sighted user sees (screen-reader-only text left out). */
async function drawnPhrases(scope: Locator, phrase: string) {
  return scope.evaluate((root, text) => {
    const out: { inBar: boolean; top: number; bottom: number; glyph: string | null }[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.includes(text)) continue;
      const element = node.parentElement!;
      const rect = element.getBoundingClientRect();
      const clipped = element.closest(".sr-only") !== null || getComputedStyle(element).clip === "rect(0px, 0px, 0px, 0px)" || [...ancestors(element)].some((el) => getComputedStyle(el).clip === "rect(0px, 0px, 0px, 0px)");
      if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || clipped || rect.width < 2 || rect.height < 2) continue;
      const holder = element.closest(".ui-submit-bar__state, .ui-save-status");
      out.push({ inBar: element.closest(".ui-submit-bar") !== null, top: rect.top, bottom: rect.bottom, glyph: holder?.querySelector(".ui-save-status__glyph")?.textContent ?? null });
    }
    return out;
    function* ancestors(el: Element) {
      for (let parent = el.parentElement; parent && parent !== root; parent = parent.parentElement) yield parent;
    }
  }, phrase);
}

/** Every form with a submit bar (FIX-32): one rule for where its state is drawn. */
const SUBMIT_FORMS = [
  { name: "goals", path: "/progress/goals" },
  { name: "exercises", path: "/workouts/exercises/new" },
  { name: "templates", path: "/workouts/templates/new" },
  { name: "foods", path: "/meals/foods/new" },
  { name: "menus", path: "/meals/menus/new" },
  { name: "meal targets", path: "/meals/targets" },
] as const;
const CHECK_INPUT: Record<Locale, string> = { ja: "入力内容を確認してください", en: "Check your input" };

test.describe("one rule for a form's state in its submit bar (FIX-32)", () => {
  for (const locale of ["ja", "en"] as const) {
    for (const form of SUBMIT_FORMS) {
      test(`${locale} ${form.name}: "${CHECK_INPUT[locale]}" is drawn once, in the sticky bar with its "!" on a phone and in the status line above the inline bar from 1024px, and announced once`, async ({ page, context }) => {
        await signIn(context);
        await useLocale(page, locale);
        for (const width of [390, 1280]) {
          await page.setViewportSize({ width, height: 844 });
          await page.goto(form.path);
          const bar = page.locator(".ui-submit-bar");
          await expect(bar).toHaveCount(1);
          const submit = bar.locator('button[type="submit"]');
          await expect(submit).toBeVisible();
          await submit.click();
          const owner = page.locator("form").filter({ has: bar });
          // Announced once: the form's live status holds the phrase (the bar's copy is hidden from assistive tech).
          const live = owner.getByRole("status").filter({ hasText: CHECK_INPUT[locale] });
          await expect(live).toHaveCount(1);
          // The bar's copy is hidden from assistive tech, and drawn on a phone only.
          const copy = bar.locator(".ui-submit-bar__state");
          await expect(copy).toHaveAttribute("aria-hidden", "true");
          if (width < 1024) await expect(copy).toBeVisible();
          else await expect(copy).toBeHidden();
          await expect.poll(async () => (await drawnPhrases(owner, CHECK_INPUT[locale])).length).toBe(1);
          const [drawn] = await drawnPhrases(owner, CHECK_INPUT[locale]);
          expect(drawn!.glyph).toBe("!");
          // One line from 1024px; in the phone bar beside a long button (「目標を始める」) the phrase may take a second
          // line within the button's height, never cut.
          expect(drawn!.bottom - drawn!.top).toBeLessThan(width < 1024 ? 40 : 24);
          if (width < 1024) expect(await bar.locator(".ui-submit-bar__text").evaluate((el) => el.scrollHeight <= el.clientHeight + 0.5 && el.scrollWidth <= el.clientWidth + 0.5)).toBe(true);
          const barBox = (await bar.boundingBox())!;
          if (width < 1024) {
            expect(drawn!.inBar).toBe(true);
            expect(await bar.evaluate((el) => getComputedStyle(el).position)).toBe("sticky");
          } else {
            expect(drawn!.inBar).toBe(false);
            expect(drawn!.bottom).toBeLessThanOrEqual(barBox.y + 1);
            expect(await bar.evaluate((el) => getComputedStyle(el).position)).toBe("static");
          }
          expect((await submit.boundingBox())!.width).toBeLessThan(barBox.width / 2);
        }
      });
    }
  }

  test("Goals: busy while the start is in flight, and the saving state drawn by the bar on a phone", async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(context);
    await page.goto("/progress/goals");
    const form = page.getByTestId("goal-new");
    const submit = form.getByRole("button", { name: "目標を始める" });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/v1/body-goals", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      await held;
      await route.continue();
    });
    await form.getByLabel("目標体重").fill("65");
    await submit.click();
    await expect(submit).toHaveAttribute("aria-busy", "true");
    await expect(form.locator(".ui-submit-bar__state")).toHaveText(/保存中…/);
    await expect(form.getByRole("status").filter({ hasText: "保存中…" })).toHaveCount(1);
    release();
    await expect(form.getByRole("button", { name: "目標を始める" })).toHaveCount(0);
  });
});

test.describe("one 「メニューから追加」 dialog", () => {
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1280, height: 800 },
  ]) {
    test(`Today, the Meals day and the Menus list open the same dialog, as wide on each, at ${viewport.width}px`, async ({ page, context }) => {
      await page.setViewportSize(viewport);
      await signIn(context);
      // A menu to add: without one the Menus list offers no 「メニューから追加」 (FIX-27).
      const foods = (await (await page.request.get(`/api/v1/foods?q=${encodeURIComponent("ごはん")}`)).json()) as { items: { id: string; name: string }[] };
      const rice = foods.items.find((food) => food.name === "ごはん(精白米)")!;
      await post(page, "/api/v1/custom-menus", { name: "朝の定番", items: [{ foodId: rice.id, quantity: 150 }] });
      const widths: number[] = [];
      for (const { path, open } of [
        { path: "/today", open: () => page.getByTestId("today-meals").getByRole("button", { name: "メニューから追加" }) },
        { path: "/meals", open: () => page.getByRole("button", { name: "メニューから追加", exact: true }).locator("visible=true").first() },
        { path: "/meals/menus", open: () => page.getByRole("button", { name: "メニューから追加", exact: true }) },
      ]) {
        await page.goto(path);
        await open().click();
        const dialog = page.getByRole("dialog", { name: "メニューから追加" });
        await expect(dialog).toBeVisible();
        await expect(dialog).toHaveClass(/mn-add-dialog/);
        await expect(dialog.getByText(/^記録先: /)).toBeVisible();
        // The day is a line inside the dialog, not its description (one key on every screen).
        await expect(dialog).toHaveAccessibleDescription("");
        // Measured once the dialog or sheet has come to rest (DESIGN.md Motion).
        const box = await settledBox(dialog);
        widths.push(Math.round(box.width));
        if (viewport.width < 1024) {
          // A bottom sheet on a phone: the full width, against the bottom edge (on every screen that opens it).
          expect(Math.round(box.x), path).toBe(0);
          expect(Math.round(box.width), path).toBe(viewport.width);
          expect(Math.round(box.y + box.height), path).toBe(viewport.height);
        } else {
          // A centred dialog on a PC.
          expect(Math.abs(box.x + box.width / 2 - viewport.width / 2), path).toBeLessThan(2);
        }
        await dialog.getByRole("button", { name: "閉じる" }).click();
        await expect(dialog).toHaveCount(0);
      }
      expect(new Set(widths).size, widths.join(", ")).toBe(1);
      expect(widths[0]).toBeLessThanOrEqual(viewport.width);
      if (viewport.width >= 1024) expect(widths[0]).toBe(560);
    });
  }
});
