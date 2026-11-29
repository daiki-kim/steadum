import type { Page } from "@playwright/test";

import { expect, test } from "../../fixtures";

/**
 * SEC-4 in the development build (`next dev`, the build `make up` serves):
 * the same nonce-based CSP, plus `'unsafe-eval'` for React's dev tooling, lets
 * the dev runtime, HMR, Google's (fake) button, the development sign-in and
 * the development re-authentication run without a single violation.
 */

const GIS = "https://accounts.google.com/gsi/client";

async function fakeGoogle(page: Page) {
  await page.route(GIS, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `window.google = { accounts: { id: {
        initialize() {},
        renderButton(host) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = "Fake Google";
          host.replaceChildren(button);
        },
      } } };`,
    }),
  );
}

async function watchViolations(page: Page) {
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (/Content Security Policy/i.test(message.text())) consoleErrors.push(message.text());
  });
  await page.addInitScript(() => {
    const list: Array<{ directive: string; blocked: string }> = [];
    (window as unknown as { __cspViolations: typeof list }).__cspViolations = list;
    document.addEventListener("securitypolicyviolation", (event) => list.push({ directive: event.effectiveDirective, blocked: event.blockedURI }));
  });
  return async () => ({
    events: await page.evaluate(() => (window as unknown as { __cspViolations: unknown[] }).__cspViolations),
    consoleErrors: [...consoleErrors],
  });
}

test("development: sign in with the development login, open the screens, and re-authenticate, with no CSP violation", async ({ page }) => {
  await fakeGoogle(page);
  const violations = await watchViolations(page);
  const res = await page.goto("/login");
  const policy = res!.headers()["content-security-policy"]!;
  expect(policy).toContain("'unsafe-eval'");
  expect(policy).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
  await expect(page.getByRole("button", { name: "Fake Google" })).toBeVisible();
  expect(await violations()).toEqual({ events: [], consoleErrors: [] });

  await page.getByRole("button", { name: "開発用ログイン" }).click();
  await expect(page).toHaveURL(/\/today$/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(await violations()).toEqual({ events: [], consoleErrors: [] });

  for (const path of ["/workouts", "/meals", "/progress", "/settings"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await violations(), path).toEqual({ events: [], consoleErrors: [] });
  }

  const card = page.getByRole("region", { name: "退会" });
  await card.getByRole("button", { name: "退会の手続きを始める" }).click();
  await expect(card.getByRole("button", { name: "Fake Google" })).toBeVisible();
  await card.getByRole("button", { name: "開発用の再認証" }).click();
  await expect(card.getByRole("heading", { name: "削除されるもの" })).toBeFocused();
  expect(await violations()).toEqual({ events: [], consoleErrors: [] });
});
