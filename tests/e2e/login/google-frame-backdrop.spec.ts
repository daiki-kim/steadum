import type { Page } from "@playwright/test";
import postgres from "postgres";

import { adminUrl } from "../../support/test-database";
import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * No white box around Google's button (FIX-43). Google's button is a cross-origin frame
 * (accounts.google.com/gsi/button) whose document declares no colour scheme, so it is light.
 * The app is dark (`color-scheme: dark` on :root, tokens.css); when a frame element's colour scheme
 * differs from its document's, the browser paints an opaque canvas behind the frame's content
 * (CSS Color Adjustment, "color-scheme" on embedded documents), the white box the PO saw. Each host
 * of the button asks for the light scheme the frame uses, so the frame stays transparent.
 *
 * The fake below builds the frame the real script builds (a 20px wider, 44px high frame with -2px /
 * -10px margins) and serves it an empty, transparent document from Google's origin. The frame's
 * pixels must equal the same area with the frame hidden: an opaque canvas would be a white rectangle.
 */

const GIS = "https://accounts.google.com/gsi/client";
const FRAME = "https://accounts.google.com/gsi/button?fake=fix-43";

let sql: postgres.Sql;

test.beforeAll(() => {
  const url = new URL(adminUrl());
  url.pathname = `/${process.env.E2E_DATABASE_NAME}`;
  sql = postgres(url.toString(), { max: 2, onnotice: () => {} });
});

test.afterAll(async () => {
  await sql.end();
});

async function fakeGoogleWithFrame(page: Page) {
  await page.route(FRAME, (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><html><head></head><body></body></html>" }));
  await page.route(GIS, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `window.google = { accounts: { id: {
        initialize() {},
        renderButton(host, options) {
          const wrapper = document.createElement("div");
          wrapper.style.position = "relative";
          const frame = document.createElement("iframe");
          frame.src = "${FRAME}";
          frame.title = "Fake Google frame";
          Object.assign(frame.style, { display: "block", position: "relative", width: options.width + 20 + "px", height: "44px", margin: "-2px -10px", border: "0", overflow: "hidden" });
          wrapper.append(frame);
          host.append(wrapper);
        },
      } } };`,
    }),
  );
}

/** The frame's host and the frame take the light scheme, and the frame paints nothing of its own. */
async function expectTransparentFrame(page: Page, hostSelector: string) {
  const frame = page.locator(`${hostSelector} iframe`);
  await expect(frame).toBeVisible();
  // Google's document must be in before any pixel is read: an unloaded frame paints no canvas yet.
  const content = await (await frame.elementHandle())!.contentFrame();
  expect(content, "the fake frame has a document").not.toBeNull();
  await content!.waitForLoadState("load");
  expect(content!.url()).toContain("accounts.google.com/gsi/button");
  await page.waitForLoadState("load");
  await expect.poll(() => page.evaluate(() => document.fonts.status)).toBe("loaded");
  await frame.scrollIntoViewIfNeeded();
  const box = (await frame.boundingBox())!;
  const clip = { x: Math.floor(box.x), y: Math.floor(box.y), width: Math.floor(box.width), height: Math.floor(box.height) };
  const withFrame = await page.screenshot({ clip, animations: "disabled" });
  await frame.evaluate((f) => ((f as HTMLElement).style.visibility = "hidden"));
  const withoutFrame = await page.screenshot({ clip, animations: "disabled" });
  expect(withFrame.equals(withoutFrame), "Google's frame paints an opaque box over the card").toBe(true);
  // The cause, pinned: the host (and so the frame element) asks for the light scheme of Google's document.
  expect(await page.locator(hostSelector).evaluate((e) => getComputedStyle(e).colorScheme)).toBe("light");
  expect(await frame.evaluate((e) => getComputedStyle(e).colorScheme)).toBe("light");
}

for (const locale of ["ja", "en"] as const) {
  for (const width of [390, 1280]) {
    test(`Google's frame on /login has no box of its own (${locale}, ${width}px)`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      if (locale === "en") await context.addCookies([{ name: "steadum_locale", value: "en", url: process.env.E2E_BASE_URL! }]);
      await fakeGoogleWithFrame(page);
      await page.goto("/login");
      await expectTransparentFrame(page, ".login-google__button");
    });

    test(`Google's frame in the withdrawal re-authentication has no box of its own (${locale}, ${width}px)`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      await fakeGoogleWithFrame(page);
      const me = await signIn(context);
      if (locale === "en") {
        await sql`UPDATE profiles SET locale = 'en' WHERE owner_id = ${me.userId}`;
        await context.addCookies([{ name: "steadum_locale", value: "en", url: process.env.E2E_BASE_URL! }]);
      }
      await page.goto("/settings");
      const card = page.getByRole("region", { name: locale === "ja" ? "退会" : "Delete account" });
      await card.getByRole("button", { name: locale === "ja" ? "退会の手続きを始める" : "Start account deletion" }).click();
      await expectTransparentFrame(page, ".settings-delete__google-button");
    });
  }
}
