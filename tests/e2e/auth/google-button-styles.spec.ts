import type { Page } from "@playwright/test";
import postgres from "postgres";

import { adminUrl } from "../../support/test-database";
import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * Google's script styles its own button (FIX-11). Like the real one
 * (accounts.google.com/gsi/client), the fake below copies the nonce of its
 * own <script> element onto the inline <style id="googleidentityservice_button_styles">
 * it inserts, and its button is sized only by that stylesheet. Under the app's
 * real CSP (style-src by nonce, src/proxy.ts) the style applies only when the
 * loader gave the script the page's nonce: without it the button renders
 * unstyled (the production defect: Google's stand-in button blown up, then cut).
 */

const GIS = "https://accounts.google.com/gsi/client";

let sql: postgres.Sql;

test.beforeAll(() => {
  const url = new URL(adminUrl());
  url.pathname = `/${process.env.E2E_DATABASE_NAME}`;
  sql = postgres(url.toString(), { max: 2, onnotice: () => {} });
});

test.afterAll(async () => {
  await sql.end();
});

async function fakeStyledGoogle(page: Page) {
  // Collected from the first script on: a blocked style is reported as a securitypolicyviolation.
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      (window as unknown as { __csp: string[] }).__csp.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  await page.route(GIS, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `(function () {
        const style = document.createElement("style");
        style.id = "googleidentityservice_button_styles";
        style.appendChild(document.createTextNode(".fake-gis-button{display:block;box-sizing:border-box;width:280px;height:40px;border:0;border-radius:20px;padding:0}"));
        if (document.currentScript.nonce) style.setAttribute("nonce", document.currentScript.nonce);
        document.head.appendChild(style);
      })();
      window.google = { accounts: { id: {
        initialize() {},
        renderButton(host) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "fake-gis-button";
          button.textContent = "Fake Google";
          host.append(button);
        },
      } } };`,
    }),
  );
}

async function expectStyledButton(page: Page) {
  const button = page.getByRole("button", { name: "Fake Google" });
  await expect(button).toBeVisible();
  const box = await button.boundingBox();
  expect(box?.width).toBe(280);
  expect(box?.height).toBe(40);
  expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
}

for (const locale of ["ja", "en"] as const) {
  for (const width of [390, 1280]) {
    test(`Google's own button styles apply under the CSP on /login (${locale}, ${width}px)`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      if (locale === "en") await context.addCookies([{ name: "steadum_locale", value: "en", url: process.env.E2E_BASE_URL! }]);
      await fakeStyledGoogle(page);
      await page.goto("/login");
      await expectStyledButton(page);
    });

    test(`Google's own button styles apply under the CSP in the withdrawal re-authentication (${locale}, ${width}px)`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      await fakeStyledGoogle(page);
      const me = await signIn(context);
      if (locale === "en") {
        await sql`UPDATE profiles SET locale = 'en' WHERE owner_id = ${me.userId}`;
        await context.addCookies([{ name: "steadum_locale", value: "en", url: process.env.E2E_BASE_URL! }]);
      }
      await page.goto("/settings");
      const card = page.getByRole("region", { name: locale === "ja" ? "退会" : "Delete account" });
      await card.getByRole("button", { name: locale === "ja" ? "退会の手続きを始める" : "Start account deletion" }).click();
      await expectStyledButton(page);
    });
  }
}
