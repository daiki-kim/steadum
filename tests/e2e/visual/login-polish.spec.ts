import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";

/**
 * UI-10 (design review of INV-0): the coming-soon sentence breaks after 「、」, never inside its second
 * phrase, and the headline's focus ring after a keyboard return is a lighter ring that still reads at 3:1.
 * Not skipped off macOS like the snapshots next to it: these are measurements, not images.
 */

const GIS = "https://accounts.google.com/gsi/client";

const COPY = {
  ja: { body: "いまは招待制で、公開に向けて準備を進めています。", lines: ["いまは招待制で、", "公開に向けて準備を進めています。"], action: "別のアカウントでログイン" },
  en: { body: "We're invite-only for now while we get it ready.", action: "Sign in with another account" },
} as const;

/** A plain button in place of Google's; pressing it sends a token the server refuses (403). */
async function refusedSignIn(page: Page, locale: "ja" | "en", baseURL: string) {
  await page.route(GIS, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `window.google = { accounts: { id: {
        initialize(options) { window.__gisCallback = options.callback; },
        renderButton(host) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = "Google";
          button.onclick = () => window.__gisCallback({ credential: "header.payload.signature" });
          host.replaceChildren(button);
        },
      } } };`,
    }),
  );
  await page.route("**/api/v1/auth/login", (route) =>
    route.fulfill({ status: 403, json: { error: { code: "access_denied", message: "Sign-in was not accepted." } } }),
  );
  await page.context().addCookies([{ name: "steadum_locale", value: locale, url: baseURL }]);
  await page.goto("/login");
  await page.getByRole("button", { name: "Google" }).click();
}

/** The paragraph's text as rendered, one string per line box (measured per character). */
async function renderedLines(paragraph: Locator): Promise<string[]> {
  return paragraph.evaluate((node) => {
    const lines: { top: number; text: string }[] = [];
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const value = text.textContent ?? "";
      for (let i = 0; i < value.length; i += 1) {
        const range = document.createRange();
        range.setStart(text, i);
        range.setEnd(text, i + 1);
        const rect = range.getClientRects()[0];
        if (!rect) continue;
        const last = lines.at(-1);
        if (last && Math.abs(last.top - rect.top) < rect.height / 2) last.text += value[i];
        else lines.push({ top: rect.top, text: value[i]! });
      }
    }
    return lines.map((line) => line.text.trim()).filter(Boolean);
  });
}

test.describe("login coming-soon sentence (UI-10)", () => {
  for (const width of [390, 1280]) {
    test(`ja ${width}px: the sentence breaks after 「、」 and keeps its second phrase whole`, async ({ page, baseURL }) => {
      await page.setViewportSize({ width, height: 844 });
      await refusedSignIn(page, "ja", baseURL!);
      const body = page.getByRole("main").getByText(COPY.ja.body, { exact: true });
      await expect(body).toBeVisible();
      expect(await renderedLines(body)).toEqual(COPY.ja.lines);
    });

    test(`en ${width}px: the sentence is unchanged`, async ({ page, baseURL }) => {
      await page.setViewportSize({ width, height: 844 });
      await refusedSignIn(page, "en", baseURL!);
      const body = page.getByRole("main").getByText(COPY.en.body, { exact: true });
      await expect(body).toBeVisible();
      expect((await renderedLines(body)).join(" ")).toBe(COPY.en.body);
    });
  }

  const WRAPPED = ["いまは招待制で、", "公開に向けて準備を進めています。"];
  const NARROW = ["いまは招待制で、", "公開に向けて", "準備を進めています。"];
  /** Every line at each width: never inside 「公開に向けて」, never 「。」 alone; whole where it fits (480px, 768px: the card's narrower padding). */
  const SWEEP: [number, string[]][] = [
    [280, NARROW],
    [320, NARROW],
    [360, WRAPPED],
    [480, [COPY.ja.body]],
    [768, [COPY.ja.body]],
    [1024, WRAPPED],
  ];
  for (const [width, expected] of SWEEP) {
    test(`ja ${width}px: no line ends inside 「公開に向けて」 or leaves 「。」 alone, and a wrapped sentence breaks first at 「、」`, async ({ page, baseURL }) => {
      await page.setViewportSize({ width, height: 844 });
      await refusedSignIn(page, "ja", baseURL!);
      const body = page.getByRole("main").getByText(COPY.ja.body, { exact: true });
      await expect(body).toBeVisible();
      const lines = await renderedLines(body);
      expect(lines).not.toContain("。");
      expect(lines).toEqual(expected);
    });
  }
});

/** WCAG relative luminance of an `rgb(r, g, b)` colour. */
function luminance(color: string): number {
  const [r, g, b] = color.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

test.describe("login headline focus ring (UI-10)", () => {
  for (const locale of ["ja", "en"] as const) {
    test(`${locale}: after a keyboard return the headline shows a 1px ring at 3:1 or more on the card, lighter than the 2px ring`, async ({ page, baseURL }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await refusedSignIn(page, locale, baseURL!);
      const main = page.getByRole("main");
      const action = main.getByRole("button", { name: COPY[locale].action, exact: true });
      await action.focus();
      await page.keyboard.press("Enter");
      const heading = main.getByRole("heading", { level: 1 });
      await expect(heading).toBeFocused();
      const ring = await heading.evaluate((node) => {
        const style = getComputedStyle(node);
        const card = getComputedStyle(node.closest(".login-card")!);
        return { visible: node.matches(":focus-visible"), style: style.outlineStyle, width: style.outlineWidth, color: style.outlineColor, card: card.backgroundColor };
      });
      expect(ring.visible).toBe(true);
      expect(ring.style).toBe("solid");
      expect(ring.width).toBe("1px");
      expect(contrast(ring.color, ring.card)).toBeGreaterThanOrEqual(3);
      // Lighter than the default ring (the body text colour, 14:1 or more).
      const text = await page.evaluate(() => getComputedStyle(document.body).color);
      expect(contrast(ring.color, ring.card)).toBeLessThan(contrast(text, ring.card));
    });
  }
});
