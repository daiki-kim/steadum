import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { waitForLayoutSettled } from "../support/layout";
import { signIn } from "../support/login";
import { tapSpacingViolations } from "../support/tap-targets";
import { fixLists, fixNews, invite, LONG, NEWS_ID } from "./support";

/**
 * The admin console's layout (INV-3, DESIGN-9) in both locales from the narrowest phone
 * to the desktop: nothing runs past the screen (a long address included), no
 * button clips its label, the create button floats within thumb reach on a
 * phone, and tap targets keep their spacing. The lists are fixed responses,
 * so every state of a row is on screen at once.
 */

/** Elements wider than they are allowed to be: the page itself, and any button or link whose label is clipped. */
async function overflowing(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth) found.push(`page ${root.scrollWidth} > ${root.clientWidth}`);
    for (const element of document.querySelectorAll<HTMLElement>("#main .ui-button, dialog[open] .ui-button, #main .ui-badge")) {
      if (element.scrollWidth > element.clientWidth + 1) found.push(`${element.textContent} ${element.scrollWidth} > ${element.clientWidth}`);
    }
    for (const element of document.querySelectorAll<HTMLElement>("#main .ui-card, dialog[open]")) {
      const box = element.getBoundingClientRect();
      if (box.right > root.clientWidth + 0.5 || box.left < -0.5) found.push(`${element.className} ${box.left}-${box.right}`);
    }
    return found;
  });
}

const WIDTHS = [320, 344, 360, 390, 1024, 1280];

/**
 * The console link in the chrome (DESIGN-9 §9), on a console page (current): below 1024px a 44px icon link
 * 8px from the top bar's right edge with the 20x2px bar on the bar's bottom edge, the logo still whole at
 * the left; from 1024px a 44px row in the sidebar foot, pinned to the sidebar's bottom under its line.
 */
async function chromeGeometry(page: Page, width: number) {
  if (width < 1024) {
    const header = (await page.locator(".ui-mobile-header").boundingBox())!;
    const link = page.locator(".ui-mobile-header__end .ui-chrome-nav__link");
    await expect(link).toHaveAttribute("aria-current", "true");
    const box = (await link.boundingBox())!;
    expect([box.width, box.height]).toEqual([44, 44]);
    expect(header.x + header.width - (box.x + box.width)).toBeCloseTo(8, 0);
    const brand = (await page.locator(".ui-mobile-header .ui-brand").boundingBox())!;
    expect(brand.x + brand.width).toBeLessThanOrEqual(box.x);
    const bar = await link.evaluate((el) => {
      const after = getComputedStyle(el, "::after");
      const rect = el.getBoundingClientRect();
      return { width: after.width, height: after.height, bottom: rect.bottom - parseFloat(after.bottom), left: rect.left + parseFloat(after.left) };
    });
    expect([bar.width, bar.height]).toEqual(["20px", "2px"]);
    // The bar sits on the top bar's bottom edge (above its 1px line), centred under the icon.
    expect(bar.bottom).toBeCloseTo(header.y + header.height - 1, 0);
    expect(bar.left + 10).toBeCloseTo(box.x + box.width / 2, 0);
  } else {
    const sidebar = (await page.locator(".ui-sidebar").boundingBox())!;
    const foot = page.locator(".ui-sidebar__foot");
    const row = foot.getByRole("link");
    await expect(row).toHaveAttribute("aria-current", "true");
    const footBox = (await foot.boundingBox())!;
    const rowBox = (await row.boundingBox())!;
    expect(rowBox.height).toBeGreaterThanOrEqual(44);
    // Pinned to the bottom: the sidebar's 28px padding under it.
    expect(sidebar.y + sidebar.height - (footBox.y + footBox.height)).toBeCloseTo(28, 0);
    expect(await foot.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe("1px");
    // Body text, not the accent: the console is no area.
    const [color, text] = await row.evaluate((el) => [getComputedStyle(el).color, getComputedStyle(document.body).color]);
    expect(color).toBe(text);
  }
}

for (const locale of ["ja", "en"] as const) {
  for (const width of WIDTHS) {
    test(`${locale} at ${width}px: nothing overflows, labels fit, the create button is in reach`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      await signIn(context);
      if (locale === "en") {
        const res = await page.request.patch("/api/v1/profile", { headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": crypto.randomUUID() }, data: { version: 1, locale: "en" } });
        expect(res.ok()).toBe(true);
      }
      await fixLists(page);
      await page.goto("/admin/allowlist");
      await expect(page.locator("#main .ui-list-row")).toHaveCount(2);
      await waitForLayoutSettled(page);
      expect(await overflowing(page)).toEqual([]);
      expect(await tapSpacingViolations(page)).toEqual([]);
      await chromeGeometry(page, width);

      await page.goto("/admin/invites");
      await expect(page.locator('[data-invite-id="00000000-0000-4000-8000-000000000005"]')).toBeVisible();
      await expect(page.locator("#main .ui-list-row")).toHaveCount(5);
      await waitForLayoutSettled(page);
      expect(await overflowing(page)).toEqual([]);
      expect(await tapSpacingViolations(page)).toEqual([]);
      await chromeGeometry(page, width);

      const create = page.locator("#main .ui-page__actions .ui-floating-action");
      const box = (await create.boundingBox())!;
      if (width < 1024) {
        // Floating above the bottom navigation, in the lower part of the screen.
        const nav = (await page.locator(".ui-bottom-nav").boundingBox())!;
        expect(box.y + box.height).toBeLessThanOrEqual(nav.y + 0.5);
        expect(box.y).toBeGreaterThan(844 * 0.6);
      } else {
        // In the title row, at the top right of the content.
        const title = (await page.locator("#main h1").boundingBox())!;
        expect(Math.abs(box.y + box.height / 2 - (title.y + title.height / 2))).toBeLessThan(24);
      }

      // The created link in its dialog (a bottom sheet on a phone) stays inside the screen;
      // the first create is refused with the longest reason, which stays inside it too.
      let posts = 0;
      await page.route("**/api/v1/admin/invites", (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        posts += 1;
        return posts === 1
          ? route.fulfill({ status: 422, json: { error: { code: "validation_failed", message: "x", fields: { note: "x" } } } })
          : route.fulfill({ status: 201, json: { invite: invite(6, LONG, "active"), path: `/invite#${"A".repeat(43)}` } });
      });
      await create.click();
      const dialog = page.locator("dialog[open]");
      await dialog.getByRole("textbox").fill(LONG);
      await waitForLayoutSettled(page);
      // The idle state line takes no room: the field's grid gap alone separates it from the submit button.
      const field = (await dialog.locator(".ui-field").boundingBox())!;
      const actions = (await dialog.locator(".admin-issue__actions").boundingBox())!;
      expect(actions.y - (field.y + field.height)).toBeLessThanOrEqual(16.5);
      expect(actions.height).toBeLessThanOrEqual(48);
      await dialog.locator('button[type="submit"]').click();
      await expect(dialog.locator(".ui-save-status")).toHaveAttribute("data-state", "validationError");
      await waitForLayoutSettled(page);
      expect(await overflowing(page)).toEqual([]);
      await dialog.locator('button[type="submit"]').click();
      await expect(page.locator("dialog[open] input[readonly]")).toHaveValue(/#A{43}$/);
      await waitForLayoutSettled(page);
      expect(await overflowing(page)).toEqual([]);
    });
  }
}

/** The news screens (NEWS-2) at every width in both locales: the list, the edit form with its errors, the delete confirm. */
for (const locale of ["ja", "en"] as const) {
  for (const width of WIDTHS) {
    test(`news ${locale} at ${width}px: nothing overflows, labels fit, the save bar and the confirm stay inside`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      await signIn(context);
      if (locale === "en") {
        const res = await page.request.patch("/api/v1/profile", { headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": crypto.randomUUID() }, data: { version: 1, locale: "en" } });
        expect(res.ok()).toBe(true);
      }
      await fixNews(page);
      await page.goto("/admin/news");
      await expect(page.locator("#main .ui-list-row")).toHaveCount(4);
      await waitForLayoutSettled(page);
      expect(await overflowing(page)).toEqual([]);
      expect(await tapSpacingViolations(page)).toEqual([]);
      // A wrapped title keeps its chevron on its first line and its meta right under it (no empty line, design review NEWS-2):
      // the 80-character draft and, where it wraps, the two-line maintenance title.
      for (const row of await page.locator("#main .ui-list-row").all()) {
        const title = (await row.locator(".ui-list-row__title").boundingBox())!;
        const chevron = (await row.locator(".ui-list-row__chevron").boundingBox())!;
        const next = (await row.locator(".ui-list-row__meta, .ui-list-row__badges").first().boundingBox())!;
        const line = await row.locator(".ui-list-row__title").evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
        expect(chevron.y + chevron.height / 2).toBeLessThan(title.y + line);
        expect(chevron.x).toBeGreaterThanOrEqual(title.x + title.width);
        expect(next.y - (title.y + title.height)).toBeLessThanOrEqual(8);
      }
      // The console's three sections fit their bar (the longest label included).
      for (const link of await page.locator("#main .ui-area-nav a").all()) expect(await link.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

      await page.goto(`/admin/news/${NEWS_ID}`);
      await expect(page.locator('#main input[type="time"]')).toHaveValue("09:00");
      // Both English fields emptied but the title: the body's error; an earlier time: the pair's error.
      await page.locator("#main textarea").nth(1).fill("");
      await page.locator('#main input[type="date"]').fill("2020-01-01");
      await page.locator('#main button[type="submit"]').click();
      await expect(page.locator("#main .ui-field__error")).toHaveCount(2);
      await waitForLayoutSettled(page);
      expect(await overflowing(page)).toEqual([]);
      expect(await tapSpacingViolations(page)).toEqual([]);
      // The date and the time share a row from 360px on, and never leave the card.
      const date = (await page.locator('#main input[type="date"]').boundingBox())!;
      const time = (await page.locator('#main input[type="time"]').boundingBox())!;
      if (width >= 360) expect(Math.abs(date.y - time.y)).toBeLessThan(1);

      await page.locator("#main .ui-button--danger").click();
      await expect(page.locator("dialog[open]")).toBeVisible();
      await waitForLayoutSettled(page);
      expect(await overflowing(page)).toEqual([]);
    });
  }
}
