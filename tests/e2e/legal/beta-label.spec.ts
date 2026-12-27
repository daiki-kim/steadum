import { randomUUID } from "node:crypto";

import type { BrowserContext, Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * BETA-1 (spec 15: free while in beta, shown quietly on screen): a small
 * "Beta" / 「ベータ」 label in words beside the Steadum wordmark, in the app
 * shell (mobile top bar below 1024px, sidebar from 1024px) and on the login
 * card. A muted text badge (DESIGN.md: no glow, never color alone).
 */

type Locale = "ja" | "en";
const LABEL: Record<Locale, string> = { ja: "ベータ", en: "BETA" };
const MUTED = "rgb(170, 171, 175)"; // --color-text-muted
const GIS = "https://accounts.google.com/gsi/client";

/**
 * Google's script in place of the real one (no network in tests), building what
 * the real one builds once its button frame has reported its size (the FIX-11
 * frame model, tests/e2e/settings/account-deletion-google-button.spec.ts): a
 * relatively positioned wrapper holding a frame 20px wider than the pill and
 * 44px high, with -2px / -10px margins, around a pill exactly as wide as the
 * `width` asked for and 40px high (300×44 around 280×40 where the card has
 * room). So the card is measured as a phone shows it.
 */
async function fakeGoogle(page: Page) {
  await page.route(GIS, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `window.google = { accounts: { id: {
        initialize() {},
        renderButton(host, options) {
          const wrapper = document.createElement("div");
          wrapper.style.position = "relative";
          const frame = document.createElement("div");
          frame.className = "fake-gis-frame";
          Object.assign(frame.style, { display: "block", position: "relative", width: options.width + 20 + "px", height: "44px", margin: "-2px -10px", padding: "2px 10px", boxSizing: "border-box" });
          const button = document.createElement("div");
          button.className = "fake-gis-button";
          button.textContent = "Fake Google";
          Object.assign(button.style, { width: options.width + "px", height: "40px" });
          frame.append(button);
          wrapper.append(frame);
          host.replaceChildren(wrapper);
        },
      } } };`,
    }),
  );
}

async function signInAs(page: Page, context: BrowserContext, locale: Locale) {
  await signIn(context);
  if (locale === "ja") return;
  const response = await page.request.patch("/api/v1/profile", {
    headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() },
    data: { version: 1, locale: "en" },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

/** The label sits right of the wordmark, 8px away, centered on its line, inside the viewport, in words and without glow. */
async function expectBesideWordmark(scope: Locator, locale: Locale, width: number) {
  const label = scope.locator(".ui-beta");
  await expect(label).toBeVisible();
  // Uppercased by the shared badge in en (the catalog says "Beta").
  await expect(label).toHaveText(locale === "ja" ? "ベータ" : "Beta");
  expect((await label.innerText()).trim()).toBe(LABEL[locale]);
  const word = (await scope.locator(".ui-logo__wordmark").boundingBox())!;
  const box = (await label.boundingBox())!;
  expect(Math.round(box.x - (word.x + word.width))).toBe(8);
  expect(Math.abs(box.y + box.height / 2 - (word.y + word.height / 2))).toBeLessThanOrEqual(1);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  // Smaller than the wordmark: a quiet mark, not a second title.
  expect(box.height).toBeLessThan(word.height + 1);
  const style = await label.evaluate((el) => {
    const s = getComputedStyle(el);
    return { color: s.color, shadow: s.boxShadow, textShadow: s.textShadow, fontSize: s.fontSize, lines: el.getClientRects().length };
  });
  expect(style).toEqual({ color: MUTED, shadow: "none", textShadow: "none", fontSize: "11px", lines: 1 });
}

async function noSidewaysScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

for (const locale of ["ja", "en"] as const) {
  for (const width of [320, 344, 360, 390]) {
    test(`the mobile top bar labels the brand as a beta at ${width}px (${locale})`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 800 });
      await signInAs(page, context, locale);
      await page.goto("/today");
      const header = page.locator(".ui-mobile-header");
      await expect(header).toBeVisible();
      await expectBesideWordmark(header, locale, width);
      // Within the top bar's height, and the sidebar's copy is not shown.
      const bar = (await header.boundingBox())!;
      const label = (await header.locator(".ui-beta").boundingBox())!;
      expect(label.y).toBeGreaterThanOrEqual(bar.y);
      expect(label.y + label.height).toBeLessThanOrEqual(bar.y + bar.height);
      await expect(page.locator(".ui-sidebar .ui-beta")).toBeHidden();
      await noSidewaysScroll(page);
    });
  }

  for (const width of [1024, 1280]) {
    test(`the sidebar labels the brand as a beta at ${width}px (${locale})`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 800 });
      await signInAs(page, context, locale);
      await page.goto("/today");
      const sidebar = page.locator(".ui-sidebar");
      await expect(sidebar).toBeVisible();
      await expectBesideWordmark(sidebar, locale, width);
      // Inside the sidebar column, above the tagline.
      const column = (await sidebar.boundingBox())!;
      const label = (await sidebar.locator(".ui-beta").boundingBox())!;
      expect(label.x + label.width).toBeLessThanOrEqual(column.x + column.width);
      const caption = (await sidebar.locator(".ui-logo__caption").boundingBox())!;
      expect(label.y + label.height).toBeLessThanOrEqual(caption.y);
      await expect(page.locator(".ui-mobile-header .ui-beta")).toBeHidden();
      // The logo still links home, by the same name.
      await expect(sidebar.getByRole("link", { name: locale === "ja" ? "Steadum 今日へ" : "Steadum, go to Today", exact: true })).toHaveAttribute("href", "/today");
    });
  }

  for (const width of [320, 390, 1280]) {
    test(`the login card labels the brand as a beta at ${width}px (${locale})`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 800 });
      await context.addCookies([{ name: "steadum_locale", value: locale, url: process.env.E2E_BASE_URL! }]);
      await fakeGoogle(page);
      await page.goto("/login");
      // Settled: Google's button has arrived (FIX-19). The real script answered a few hundred ms after
      // the page loaded, so a quick run measured the card before its 280px button was in it, and a run
      // slowed by a full suite measured after it, when it stuck out of the card at 320px and the page
      // scrolled sideways. The card is measured only once the button is in it.
      const google = page.locator(".login-google");
      await expect(google.locator(".fake-gis-button")).toBeVisible();
      await expect(google).not.toHaveAttribute("aria-busy");
      await expect.poll(() => page.evaluate(() => document.fonts.status)).toBe("loaded");
      const brand = page.locator(".login-brand");
      await expectBesideWordmark(brand, locale, width);
      // Read with the brand (not hidden from assistive technology), as two words (FIX-18: a visually hidden space).
      await expect(brand).toHaveText(locale === "ja" ? "Steadum ベータ" : "Steadum Beta");
      await expect(brand).toMatchAriaSnapshot(`- paragraph: Steadum ${locale === "ja" ? "ベータ" : "Beta"}`);
      // The card stays inside the page's 16px margins, Google's pill (at most 280px) inside the card's padding,
      // and the frame around it (10px wider on each side) inside the card.
      const card = await page.locator(".login-card").evaluate((el) => {
        const box = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return {
          outer: { left: box.left, right: box.right },
          left: box.left + parseFloat(s.borderLeftWidth) + parseFloat(s.paddingLeft),
          right: box.right - parseFloat(s.borderRightWidth) - parseFloat(s.paddingRight),
        };
      });
      expect(card.outer.left).toBeGreaterThanOrEqual(16);
      expect(card.outer.right).toBeLessThanOrEqual(width - 16);
      const button = (await google.locator(".fake-gis-button").boundingBox())!;
      expect(button.width).toBe(Math.min(280, Math.floor(card.right - card.left)));
      expect(button.x).toBeGreaterThanOrEqual(card.left);
      expect(button.x + button.width).toBeLessThanOrEqual(card.right);
      const frame = (await google.locator(".fake-gis-frame").boundingBox())!;
      expect(frame.width).toBe(button.width + 20);
      expect(frame.x).toBeGreaterThanOrEqual(card.outer.left);
      expect(frame.x + frame.width).toBeLessThanOrEqual(card.outer.right);
      await noSidewaysScroll(page);
    });
  }
}
