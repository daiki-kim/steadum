import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { signIn } from "./support/login";

/**
 * DESIGN.md Layers and Motion (DESIGN-2, implemented by DESIGN-3) in a real browser: the translucent
 * chrome, bars and scrim with their solid fallbacks, the press states, the dialog and sheet motion,
 * list insert and remove, and prefers-reduced-motion (M7). The limits themselves are pinned on the
 * stylesheets in src/ui/style-contract.test.ts.
 */

type Locale = "ja" | "en";
const LOCALES: Locale[] = ["ja", "en"];
const mobile = { width: 390, height: 844 };
const desktop = { width: 1280, height: 800 };

async function useLocale(page: Page, locale: Locale) {
  if (locale === "ja") return;
  const headers = { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() };
  const profile = (await (await page.request.get("/api/v1/profile")).json()) as { version: number };
  const switched = await page.request.patch("/api/v1/profile", { data: { version: profile.version, locale }, headers });
  expect(switched.status()).toBe(200);
}

const style = (locator: Locator, property: string, pseudo?: string) =>
  locator.evaluate((el, [name, after]) => getComputedStyle(el, after || null).getPropertyValue(name), [property, pseudo ?? ""] as const);

/** The computed background and backdrop blur of a layer. */
async function layer(locator: Locator) {
  return { background: await style(locator, "background-color"), blur: await style(locator, "backdrop-filter") };
}

const CHROME = { background: "rgba(12, 14, 17, 0.85)", blur: "blur(16px)" };
const CHROME_SOLID = { background: "rgb(12, 14, 17)", blur: "none" };
const BAR = { background: "rgba(29, 32, 36, 0.9)", blur: "blur(12px)" };
const BAR_SOLID = { background: "rgb(29, 32, 36)", blur: "none" };

/** Chromium honours prefers-reduced-transparency; Playwright has no option for it, so it goes through CDP. */
async function reduceTransparency(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "reduce" }] });
}

test.describe("layers", () => {
  for (const locale of LOCALES) {
    test(`390px ${locale}: the top bar and bottom navigation are the chrome layer, solid under more contrast or reduced transparency`, async ({ page, context }) => {
      await page.setViewportSize(mobile);
      await signIn(context);
      await useLocale(page, locale);
      await page.goto("/settings");
      await expect(page.getByRole("heading", { level: 1, name: locale === "ja" ? "設定" : "Settings" })).toBeVisible();
      const header = page.locator(".ui-mobile-header");
      const nav = page.locator(".ui-bottom-nav");
      await expect(header).toBeVisible();
      await expect(nav).toBeVisible();
      expect(await layer(header)).toEqual(CHROME);
      expect(await layer(nav)).toEqual(CHROME);
      // The page title stays in the flow: nothing between it and the main region sticks.
      const pinned = await page.getByRole("heading", { level: 1 }).evaluate((el) => {
        const found: string[] = [];
        for (let node: Element | null = el; node && node.id !== "main"; node = node.parentElement) {
          const { position } = getComputedStyle(node);
          if (position === "sticky" || position === "fixed") found.push(node.className);
        }
        return found;
      });
      expect(pinned).toEqual([]);

      await page.emulateMedia({ contrast: "more" });
      expect(await layer(header)).toEqual(CHROME_SOLID);
      expect(await layer(nav)).toEqual(CHROME_SOLID);
      await page.emulateMedia({ contrast: "no-preference" });
      expect(await layer(nav)).toEqual(CHROME);
      await reduceTransparency(page);
      expect(await layer(header)).toEqual(CHROME_SOLID);
      expect(await layer(nav)).toEqual(CHROME_SOLID);
    });

    test(`1280px ${locale}: the sidebar stays opaque, with no blur`, async ({ page, context }) => {
      await page.setViewportSize(desktop);
      await signIn(context);
      await useLocale(page, locale);
      await page.goto("/settings");
      const sidebar = page.locator(".ui-sidebar");
      await expect(sidebar).toBeVisible();
      expect(await layer(sidebar)).toEqual(CHROME_SOLID);
    });
  }

  test("390px: the form's submit bar is the bar layer, solid under more contrast; at 1280px it has no layer", async ({ page, context }) => {
    await page.setViewportSize(mobile);
    await signIn(context);
    await page.goto("/progress/goals");
    const bar = page.getByTestId("goal-new").locator(".ui-submit-bar");
    await expect(bar).toBeVisible();
    expect(await layer(bar)).toEqual(BAR);
    await page.emulateMedia({ contrast: "more" });
    expect(await layer(bar)).toEqual(BAR_SOLID);
    await page.emulateMedia({ contrast: "no-preference" });
    await page.setViewportSize(desktop);
    expect(await layer(bar)).toEqual({ background: "rgba(0, 0, 0, 0)", blur: "none" });
  });
});

test.describe("press states", () => {
  test("a button shrinks to 0.98 with one fill step, a segment option and an area-nav item to 0.96, and all spring back on release", async ({ page }) => {
    await page.setViewportSize(mobile);
    await page.goto("/ui-fixtures");
    const primary = page.getByRole("button", { name: "主ボタン", exact: true });
    const fill = await style(primary, "background-color");
    await primary.hover();
    await page.mouse.down();
    await expect.poll(() => style(primary, "transform")).toBe("matrix(0.98, 0, 0, 0.98, 0, 0)");
    expect(await style(primary, "background-color")).not.toBe(fill);
    await page.mouse.up();
    await expect.poll(() => style(primary, "transform")).toBe("none");

    for (const small of [page.getByRole("radio", { name: "月" }), page.getByRole("link", { name: "エリアの項目" })]) {
      await small.hover();
      await page.mouse.down();
      await expect.poll(() => style(small, "transform")).toBe("matrix(0.96, 0, 0, 0.96, 0, 0)");
      // Released off the part, so the link does not navigate away.
      await page.mouse.move(1, 1);
      await page.mouse.up();
      await expect.poll(() => style(small, "transform")).toBe("none");
    }
  });

  test("a list row does not move; its surface steps up to the highest while pressed", async ({ page }) => {
    await page.goto("/ui-fixtures");
    const target = page.getByRole("link", { name: /行のリンク/ });
    const row = target.locator("xpath=..");
    await target.hover();
    await page.mouse.down();
    await expect.poll(() => style(row, "background-color")).toBe("rgb(35, 38, 42)");
    expect(await style(row, "transform")).toBe("none");
    expect(await style(target, "transform")).toBe("none");
    await page.mouse.up();
  });

  test("390px: only the bottom navigation item's icon shrinks; the label does not move", async ({ page, context }) => {
    await page.setViewportSize(mobile);
    await signIn(context);
    await page.goto("/settings");
    const link = page.locator(".ui-bottom-nav").getByRole("link", { name: "進捗" });
    await expect(link).toBeVisible();
    const icon = link.locator(".ui-nav__icon");
    await link.hover();
    await page.mouse.down();
    await expect.poll(() => style(icon, "transform")).toBe("matrix(0.9, 0, 0, 0.9, 0, 0)");
    expect(await style(link, "transform")).toBe("none");
    await page.mouse.up();
  });

  test("the page has no grey tap flash (M8)", async ({ page }) => {
    await page.goto("/ui-fixtures");
    expect(await style(page.locator("html"), "-webkit-tap-highlight-color")).toBe("rgba(0, 0, 0, 0)");
  });
});

test.describe("dialog and sheet", () => {
  for (const viewport of [mobile, desktop]) {
    test(`${viewport.width}px: opens over a 56% scrim with a 4px blur, with the ${viewport.width < 1024 ? "sheet" : "dialog"} timing, and comes to rest`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto("/ui-fixtures");
      await page.getByRole("button", { name: "ダイアログを開く" }).click();
      const dialog = page.getByRole("dialog", { name: "食品を追加" });
      await expect(dialog).toBeVisible();
      expect(await style(dialog, "background-color", "::backdrop")).toBe("rgba(6, 7, 9, 0.56)");
      expect(await style(dialog, "backdrop-filter", "::backdrop")).toBe("blur(4px)");
      // Opaque surface, no blur of its own.
      expect(await style(dialog, "background-color")).toBe("rgb(23, 26, 29)");
      expect(await style(dialog, "backdrop-filter")).toBe("none");
      expect((await style(dialog, "transition-duration")).split(", ")[0]).toBe(viewport.width < 1024 ? "0.22s" : "0.18s");
      await expect.poll(() => style(dialog, "transform")).toBe("none");
      await expect.poll(() => style(dialog, "opacity")).toBe("1");
      await expect.poll(() => style(dialog, "opacity", "::backdrop")).toBe("1");

      await page.emulateMedia({ contrast: "more" });
      expect(await style(dialog, "background-color", "::backdrop")).toBe("rgba(6, 7, 9, 0.72)");
      expect(await style(dialog, "backdrop-filter", "::backdrop")).toBe("none");
    });
  }

  test("opened again within 100ms of a close, it is open and at rest, not stuck mid-exit", async ({ page }) => {
    await page.setViewportSize(desktop);
    await page.goto("/ui-fixtures");
    const opener = page.getByRole("button", { name: "ダイアログを開く" });
    await opener.click();
    const dialog = page.getByRole("dialog", { name: "食品を追加" });
    await expect(dialog).toBeVisible();
    // Close and reopen in one task, so the exit (140ms) is surely still running.
    await page.evaluate(() => {
      const close = document.querySelector<HTMLButtonElement>("dialog .ui-icon-button")!;
      close.click();
      setTimeout(() => {
        [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "ダイアログを開く")!.click();
      }, 50);
    });
    await expect(page.getByTestId("plain-state")).toHaveText("開いている");
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate((el) => (el as HTMLDialogElement).open)).toBe(true);
    await page.waitForTimeout(300);
    expect(await style(dialog, "opacity")).toBe("1");
    expect(await style(dialog, "transform")).toBe("none");
    expect(await page.locator("dialog").count()).toBe(1);
  });

  test("closing runs the exit and then removes it", async ({ page }) => {
    await page.goto("/ui-fixtures");
    await page.getByRole("button", { name: "ダイアログを開く" }).click();
    const dialog = page.locator("dialog");
    await expect(dialog).toBeVisible();
    // The closed state transitions display and overlay discretely so the exit can be seen.
    expect(await style(dialog, "transition-behavior")).toContain("allow-discrete");
    await page.getByRole("dialog").getByRole("button", { name: "閉じる" }).click();
    await expect(dialog).toHaveCount(0);
  });
});

test.describe("list insert and remove", () => {
  test("only a row the user added enters; a removed row fades out and leaves; a reload marks none", async ({ page }) => {
    await page.goto("/ui-fixtures");
    const first = page.getByTestId("motion-row-1");
    await expect(first).toBeVisible();
    await expect(page.locator("[data-entered]")).toHaveCount(0);

    await page.getByRole("button", { name: "行を追加" }).click();
    const added = page.getByTestId("motion-row-3");
    await expect(added).toBeVisible();
    await expect(added).toHaveAttribute("data-entered", "");
    await expect(page.locator("[data-entered]")).toHaveCount(1);
    await expect.poll(() => style(added, "opacity")).toBe("1");
    await expect.poll(() => style(added, "transform")).toBe("none");

    await page.getByRole("button", { name: "行 1 を削除" }).click();
    await expect(first).toHaveAttribute("data-leaving", "");
    await expect(first).toHaveCount(0);
    await expect(page.getByTestId("motion-row-2")).toBeVisible();

    await page.reload();
    await expect(page.getByTestId("motion-row-1")).toBeVisible();
    await expect(page.locator("[data-entered]")).toHaveCount(0);
  });
});

test.describe("prefers-reduced-motion (M7)", () => {
  test.use({ reducedMotion: "reduce" });

  test("turns every transition off, the scrim's included, and a removed row leaves at once", async ({ page }) => {
    await page.goto("/ui-fixtures");
    const primary = page.getByRole("button", { name: "主ボタン", exact: true });
    expect(await style(primary, "transition-duration")).toBe("0s");
    await page.getByRole("button", { name: "ダイアログを開く" }).click();
    const dialog = page.getByRole("dialog", { name: "食品を追加" });
    await expect(dialog).toBeVisible();
    expect(await style(dialog, "transition-duration")).toBe("0s");
    expect(await style(dialog, "transition-duration", "::backdrop")).toBe("0s");
    expect(await style(dialog, "opacity")).toBe("1");
    await dialog.getByRole("button", { name: "閉じる" }).click();
    await expect(page.locator("dialog")).toHaveCount(0);

    await page.getByRole("button", { name: "行 1 を削除" }).click();
    await expect(page.getByTestId("motion-row-1")).toHaveCount(0);
  });
});
