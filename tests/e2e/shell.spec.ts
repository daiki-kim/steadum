import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { scrollToBottom, waitForTodayLoaded } from "./support/layout";
import { signIn } from "./support/login";

const areas = [
  { path: "/today", ja: "今日", en: "Today" },
  { path: "/workouts", ja: "ワークアウト", en: "Workouts" },
  { path: "/meals", ja: "食事", en: "Meals" },
  { path: "/progress", ja: "進捗", en: "Progress" },
  { path: "/settings", ja: "設定", en: "Settings" },
] as const;

const mobile = { width: 390, height: 844 };
const desktop = { width: 1280, height: 800 };

/** The navigation the current viewport shows (the other one is display:none). */
const mainNav = (page: Page) => page.getByRole("navigation", { name: "メインナビゲーション" });

async function expectArea(page: Page, area: (typeof areas)[number]) {
  await expect(page).toHaveURL(new RegExp(`${area.path}$`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(area.ja);
  await expect(mainNav(page).locator("a[aria-current=\"page\"]")).toHaveText(area.ja);
}

// The five areas are signed-in screens (B-004).
test.beforeEach(async ({ context }) => {
  await signIn(context);
});

test("/ redirects to /today", async ({ page }) => {
  const res = await page.goto("/");
  expect(res?.status()).toBe(200);
  await expect(page).toHaveURL(/\/today$/);
  await expect(page.locator("html")).toHaveAttribute("lang", "ja");
  await expect(page.getByRole("heading", { level: 1, name: "今日" })).toBeVisible();
});

for (const area of areas) {
  test(`${area.path} shows its own area on direct access and after reload`, async ({ page }) => {
    const res = await page.goto(area.path);
    expect(res?.status()).toBe(200);
    await expectArea(page, area);
    await page.reload();
    await expectArea(page, area);
  });
}

test("back and forward restore the area the URL names", async ({ page }) => {
  await page.setViewportSize(desktop);
  await page.goto("/today");
  for (const area of areas.slice(1)) {
    await mainNav(page).getByRole("link", { name: area.ja }).click();
    await expectArea(page, area);
  }
  for (const area of [...areas].reverse().slice(1)) {
    await page.goBack();
    await expectArea(page, area);
  }
  await page.goForward();
  await expectArea(page, areas[1]);
  await page.reload();
  await expectArea(page, areas[1]);
});

test("the navigation is operable with the keyboard", async ({ page }) => {
  await page.setViewportSize(desktop);
  await page.goto("/today");

  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "本文へ移動" })).toBeFocused();

  const target = mainNav(page).getByRole("link", { name: "食事" });
  for (let i = 0; i < 10 && !(await target.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
  await page.keyboard.press("Enter");
  await expectArea(page, areas[2]);
});

test("the skip link moves focus past the navigation", async ({ page }) => {
  await page.goto("/progress");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/progress#main$/);
  await expect(page.getByRole("main")).toBeFocused();
});

test("the logo goes to /today", async ({ page }) => {
  for (const viewport of [mobile, desktop]) {
    await page.setViewportSize(viewport);
    await page.goto("/settings");
    await page.getByRole("link", { name: "Steadum 今日へ" }).click();
    await expectArea(page, areas[0]);
  }
});

test("mobile uses the bottom navigation, 1024px and wider the sidebar", async ({ page }) => {
  await page.goto("/today");

  await page.setViewportSize(mobile);
  await expect(page.locator(".ui-bottom-nav")).toBeVisible();
  await expect(page.locator(".ui-sidebar")).toBeHidden();
  const bottomBox = await page.locator(".ui-bottom-nav").boundingBox();
  expect(bottomBox!.y + bottomBox!.height).toBeCloseTo(mobile.height, 0);

  await page.setViewportSize({ width: 1023, height: 800 });
  await expect(page.locator(".ui-bottom-nav")).toBeVisible();
  await expect(page.locator(".ui-sidebar")).toBeHidden();

  await page.setViewportSize({ width: 1024, height: 800 });
  await expect(page.locator(".ui-sidebar")).toBeVisible();
  await expect(page.locator(".ui-bottom-nav")).toBeHidden();
});

// The workout area's ja label grew from 筋トレ to ワークアウト (WK-1): every
// navigation label stays on one line, on one baseline with the others, inside
// the viewport and clear of its neighbours, in both languages and down to a
// 320px phone (a bottom-nav cell is then 62px, narrower than ワークアウト).
const labelWidths = [320, 344, 360, 390, 1280] as const;
for (const locale of ["ja", "en"] as const) {
  test(`navigation labels stay on one line at ${labelWidths.join(", ")}px (${locale})`, async ({ page }) => {
    if (locale === "en") {
      await page.goto("/settings/locale");
      await page.getByRole("radio", { name: "English" }).click();
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
    }
    const nav = page.getByRole("navigation", { name: locale === "en" ? "Main navigation" : "メインナビゲーション" });
    for (const width of labelWidths) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/workouts");
      const workouts = nav.getByRole("link", { name: locale === "en" ? "Workouts" : "ワークアウト" });
      await expect(workouts).toBeVisible();
      await expect(workouts).toHaveAttribute("aria-current", "page");
      const links = await nav.getByRole("link").all();
      expect(links).toHaveLength(5);
      const items = await Promise.all(
        links.map((link) =>
          link.evaluate((el) => {
            const label = el.querySelector("span")!;
            const range = document.createRange();
            range.selectNodeContents(label);
            const lines = new Set([...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top)));
            const text = label.getBoundingClientRect();
            const box = el.getBoundingClientRect();
            return { text: label.textContent!, lines: lines.size, left: text.left, right: text.right, top: text.top, bottom: text.bottom, boxWidth: box.width, boxHeight: box.height };
          }),
        ),
      );
      for (const item of items) {
        const at = `${item.text} at ${width}px`;
        expect(item.lines, at).toBe(1);
        expect(item.left, at).toBeGreaterThanOrEqual(0);
        expect(item.right, at).toBeLessThanOrEqual(width);
        expect(item.boxWidth, at).toBeGreaterThanOrEqual(44);
        expect(item.boxHeight, at).toBeGreaterThanOrEqual(44);
      }
      for (const [index, item] of items.entries()) {
        for (const other of items.slice(index + 1)) {
          const overlaps = item.left < other.right && other.left < item.right && item.top < other.bottom && other.top < item.bottom;
          expect(overlaps, `${item.text} and ${other.text} at ${width}px`).toBe(false);
        }
      }
      if (width < 1024) {
        // The bottom navigation: one row, every label on the same line.
        for (const item of items) expect(Math.abs(item.top - items[0]!.top), `${item.text} at ${width}px`).toBeLessThanOrEqual(1);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `page at ${width}px`).toBeLessThanOrEqual(width);
    }
  });
}

test("navigation links and the logo are at least 44px tap targets", async ({ page }) => {
  for (const viewport of [mobile, desktop]) {
    await page.setViewportSize(viewport);
    await page.goto("/today");
    const links = await mainNav(page).getByRole("link").all();
    expect(links).toHaveLength(5);
    for (const link of [...links, page.getByRole("link", { name: "Steadum 今日へ" })]) {
      const box = await link.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(box!.width).toBeGreaterThanOrEqual(44);
    }
  }
});

// Measured on the loaded page: scrolling while the cards are still loading lets
// them grow under the scroll position afterwards (FIX-3). The slow variant
// holds every API response so the scroll would land on the loading page if the
// test did not wait.
for (const apiDelayMs of [0, 1500]) {
  test(`mobile content is not hidden behind the bottom navigation${apiDelayMs ? " (slow API)" : ""}`, async ({ page }) => {
    if (apiDelayMs) {
      await page.route("**/api/**", async (route) => {
        await new Promise((resolve) => setTimeout(resolve, apiDelayMs));
        await route.continue();
      });
    }
    await page.setViewportSize({ width: 390, height: 400 });
    await page.goto("/today");
    await waitForTodayLoaded(page);
    await scrollToBottom(page);
    // Not a retrying assertion: the page measured below must be the loaded one.
    expect(await page.locator("#main .ui-loading").count()).toBe(0);
    const nav = (await page.locator(".ui-bottom-nav").boundingBox())!;
    const last = (await page.locator("#main > *").last().boundingBox())!;
    // The page is taller than the viewport, so this checks the bottom padding, not a short page.
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(400 * 2);
    expect(last.y + last.height).toBeLessThanOrEqual(nav.y);
  });
}

test("switching the language updates the UI and <html lang>, and survives a reload", async ({ page }) => {
  await page.setViewportSize(mobile);
  await page.goto("/settings/locale");
  const english = page.getByRole("radio", { name: "English" });
  const box = await english.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);

  await english.click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Language and time zone");
  await expect(page).toHaveURL(/\/settings\/locale$/);
  // A category page is inside Settings (DESIGN-6): the item is current, not the page.
  await expect(page.getByRole("navigation", { name: "Main navigation" }).locator("a[aria-current=\"true\"]")).toHaveText("Settings");

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Meals" }).click();
  await expect(page).toHaveURL(/\/meals$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Meals");

  await page.goto("/settings/locale");
  await page.getByRole("radio", { name: "日本語" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "ja");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("言語とタイムゾーン");
});

test("the app layout provides the toast region on every area", async ({ page }) => {
  for (const area of areas) {
    await page.goto(area.path);
    await expect(page.getByRole("region", { name: "通知" })).toHaveAttribute("aria-live", "polite");
  }
});

test("navigation links, including the current one, show a focus outline when reached with Tab", async ({ page }) => {
  for (const viewport of [mobile, desktop]) {
    await page.setViewportSize(viewport);
    await page.goto("/meals");
    const outlines: Record<string, string> = {};
    // Tab until every area link has been reached (the meals screen's own controls come before the bottom navigation).
    for (let i = 0; i < 80 && Object.keys(outlines).length < areas.length; i++) {
      await page.keyboard.press("Tab");
      const info = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        const style = getComputedStyle(el);
        // The main navigation only: the Meals screen has its own area nav too (UX-10, checked in meals/area-nav.spec.ts).
        return { text: el.textContent?.trim() ?? "", nav: !!el.closest("nav:not(.ui-area-nav)"), outline: `${style.outlineStyle} ${style.outlineWidth}` };
      });
      if (info.nav) outlines[info.text] = info.outline;
    }
    expect(Object.keys(outlines).sort(), `${viewport.width}px`).toEqual(areas.map((a) => a.ja).sort());
    for (const [text, outline] of Object.entries(outlines)) {
      expect(outline, `${text} at ${viewport.width}px`).not.toMatch(/^none|\b0px$/);
    }
  }
});
