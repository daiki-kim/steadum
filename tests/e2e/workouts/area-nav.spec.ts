import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { multiSentenceLines } from "../support/copy";
import { signIn } from "../support/login";

/**
 * The Workouts area's own navigation (UX-1, PO 2026-11-29): Log, History, Exercises and
 * Templates as button-shaped links, outside the cards, in the same place
 * and with the same look on every screen of the area, the current one marked
 * with aria-current. At 390px it fits the width (the longest labels, en too),
 * and at 1024/1280px it sits at the same spot of each screen.
 */

type Locale = "ja" | "en";

const LABELS: Record<Locale, { nav: string; items: [string, string, string, string] }> = {
  ja: { nav: "ワークアウトのメニュー", items: ["記録", "履歴", "種目", "テンプレート"] },
  en: { nav: "Workout sections", items: ["Log", "History", "Exercises", "Templates"] },
};
const HREFS = ["/workouts", "/workouts/history", "/workouts/exercises", "/workouts/templates"];

async function benchId(page: Page): Promise<string> {
  const catalog = await (await page.request.get("/api/v1/exercises")).json();
  return catalog.items.find((e: { name: string }) => e.name === "Barbell Bench Press").id;
}

const areaNav = (page: Page, locale: Locale) => page.getByRole("navigation", { name: LABELS[locale].nav });

/** The area nav on `path`: its four links in order, the `current` one marked, and its box. */
async function expectNav(page: Page, locale: Locale, path: string, current: number, kind: "page" | "true") {
  await page.goto(path);
  const nav = areaNav(page, locale);
  await expect(nav).toBeVisible();
  const links = nav.getByRole("link");
  await expect(links).toHaveText(LABELS[locale].items);
  for (const [index, href] of HREFS.entries()) {
    const link = links.nth(index);
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", href);
    await expect(link).toHaveAccessibleName(LABELS[locale].items[index]!);
    if (index === current) await expect(link).toHaveAttribute("aria-current", kind);
    else await expect(link).not.toHaveAttribute("aria-current");
  }
  // Above the screen's heading, never inside a card.
  const heading = page.getByRole("heading", { level: 1 }).first();
  await expect(heading).toBeVisible();
  expect((await nav.boundingBox())!.y).toBeLessThan((await heading.boundingBox())!.y);
  await expect(page.locator(".ui-card").locator("nav")).toHaveCount(0);
  return nav;
}

async function expectFits(page: Page, nav: Locator) {
  for (const link of await nav.getByRole("link").all()) {
    const box = await link.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth, height: el.getBoundingClientRect().height }));
    expect(box.scroll, `${await link.textContent()} fits its button`).toBeLessThanOrEqual(box.client);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  const own = await nav.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
  expect(own.scroll).toBeLessThanOrEqual(own.client);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

for (const width of [390, 1024, 1280]) {
  for (const locale of ["ja", "en"] as const) {
    test.describe(`${width}px ${locale}`, () => {
      test.use({ viewport: { width, height: 900 } });

      test("every Workouts screen shows the area nav at the same place, marking where it is", async ({ page, context }) => {
        await signIn(context);
        if (locale === "en") {
          const response = await page.request.patch("/api/v1/profile", {
            headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() },
            data: { version: 1, locale: "en" },
          });
          expect(response.ok(), await response.text()).toBe(true);
        }
        const bench = await benchId(page);
        const screens: Array<[string, number, "page" | "true"]> = [
          ["/workouts", 0, "page"],
          ["/workouts/2026-01-05", 0, "true"],
          ["/workouts/history", 1, "page"],
          ["/workouts/exercises", 2, "page"],
          [`/workouts/exercises/${bench}`, 2, "true"],
          [`/workouts/exercises/${bench}/progress`, 2, "true"],
          ["/workouts/templates", 3, "page"],
          ["/workouts/templates/new", 3, "true"],
        ];
        let first: { x: number; y: number; width: number; height: number } | null = null;
        for (const [path, current, kind] of screens) {
          const nav = await expectNav(page, locale, path, current, kind);
          await expectFits(page, nav);
          const box = (await nav.boundingBox())!;
          first ??= box;
          expect(box, `the nav on ${path} sits where it does on /workouts`).toEqual(first);
        }
      });
    });
  }
}

test.describe("area nav", () => {
  test("moves between the screens, and the day screen's session card holds no links to them", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const card = page.getByRole("region", { name: "この日のセッション" });
    await expect(card).toBeVisible();
    for (const href of HREFS.slice(1)) await expect(card.locator(`a[href="${href}"]`)).toHaveCount(0);

    const nav = areaNav(page, "ja");
    await nav.getByRole("link", { name: "履歴" }).click();
    await expect(page).toHaveURL("/workouts/history");
    await expect(page.getByRole("heading", { level: 1, name: "ワークアウトの履歴" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "履歴" })).toHaveAttribute("aria-current", "page");
    await nav.getByRole("link", { name: "種目" }).click();
    await expect(page).toHaveURL("/workouts/exercises");
    await expect(page.getByRole("heading", { level: 1, name: "種目カタログ" })).toBeVisible();
    await nav.getByRole("link", { name: "テンプレート" }).click();
    await expect(page).toHaveURL("/workouts/templates");
    await expect(page.getByRole("heading", { level: 1, name: "ワークアウトテンプレート" })).toBeVisible();
    await nav.getByRole("link", { name: "記録" }).click();
    await expect(page).toHaveURL("/workouts");
    await expect(nav.getByRole("link", { name: "記録" })).toHaveAttribute("aria-current", "page");

    // The session screen (recording sets) leaves it out; its own link leads back to the day.
    const started = await page.request.post("/api/v1/workout-sessions", {
      headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() },
      data: {},
    });
    expect(started.ok(), await started.text()).toBe(true);
    await page.goto(`/workouts/sessions/${(await started.json()).id}`);
    await expect(page.getByRole("link", { name: "この日のセッション一覧" })).toBeVisible();
    await expect(nav).toHaveCount(0);
  });

  test("shows a focus ring on Tab", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts/history");
    const link = areaNav(page, "ja").getByRole("link", { name: "履歴" });
    await expect(link).toBeVisible();
    await link.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(link).toBeFocused();
    const outline = await link.evaluate((el) => getComputedStyle(el).outlineStyle + " " + getComputedStyle(el).outlineWidth);
    expect(outline).toBe("solid 2px");
  });
});

test.describe("short copy (copy rules)", () => {
  test("the Workouts screens carry no standing explanations, and templates list a few exercises then 「ほか n 件」", async ({ page, context }) => {
    await signIn(context);
    const catalog = (await (await page.request.get("/api/v1/exercises")).json()).items as Array<{ id: string; name: string }>;
    const ids = ["Barbell Bench Press", "Barbell Back Squat", "Deadlift", "Pull-Up", "Lat Pulldown"].map((name) => {
      const found = catalog.find((e) => e.name === name);
      if (!found) throw new Error(`no ${name} in the catalog`);
      return found.id;
    });
    const response = await page.request.post("/api/v1/workout-templates", {
      headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() },
      data: { name: "全身", exerciseIds: ids },
    });
    expect(response.ok(), await response.text()).toBe(true);

    await page.goto("/workouts");
    const start = page.getByRole("list", { name: "テンプレートから開始" });
    await expect(start.getByText("全身")).toBeVisible();
    const startMeta = start.locator(".ui-list-row__meta");
    await expect(startMeta).toBeVisible();
    await expect(startMeta).toHaveText(/^5 種目 · .+ · .+ · .+ ほか 2 件$/);
    await expect(page.getByText("画面を閉じても")).toHaveCount(0);

    await page.goto("/workouts/templates");
    const row = page.getByRole("list", { name: "テンプレート一覧" }).getByRole("link", { name: /全身/ });
    await expect(row).toBeVisible();
    await expect(row.locator(".ui-list-row__meta")).toHaveText(/^5 種目 · .+ · .+ · .+ ほか 2 件$/);

    await page.goto("/workouts/history");
    await expect(page.getByRole("heading", { level: 1, name: "ワークアウトの履歴" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "完了したセッションはまだありません" })).toBeVisible();
    await expect(page.getByRole("link", { name: "ワークアウトを記録する" })).toBeVisible();

    await page.goto("/workouts/exercises");
    await expect(page.getByRole("heading", { level: 1, name: "種目カタログ" })).toBeVisible();

    await page.goto(`/workouts/exercises/${ids[0]}/progress`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    // No line strings two sentences together on these screens, in Japanese ("。") and in English (". A").
    const paths = ["/workouts", "/workouts/history", "/workouts/exercises", "/workouts/templates", `/workouts/exercises/${ids[0]}/progress`];
    for (const locale of ["ja", "en"] as const) {
      if (locale === "en") {
        const profile = await page.request.patch("/api/v1/profile", {
          headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() },
          data: { version: 1, locale: "en" },
        });
        expect(profile.ok(), await profile.text()).toBe(true);
      }
      for (const path of paths) {
        await page.goto(path);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await expect(page.locator("#main .ui-loading")).toHaveCount(0);
        expect(await multiSentenceLines(page.locator("#main")), `${locale} ${path}`).toEqual([]);
      }
    }
  });
});
