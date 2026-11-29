import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { expireSessions, sessionCookieFor, sessionCount, signIn } from "../support/login";

const GIS = "https://accounts.google.com/gsi/client";

/** Replaces Google's script with one whose button hands back a token Google never signed. */
async function fakeGoogle(page: Page) {
  await page.route(GIS, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `window.google = { accounts: { id: {
        initialize(options) { window.__gisCallback = options.callback; },
        renderButton(host) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = "Fake Google";
          button.onclick = () => window.__gisCallback({ credential: "header.payload.signature" });
          host.replaceChildren(button);
        },
      } } };`,
    }),
  );
}

test.describe("auth guard", () => {
  for (const path of ["/", "/today", "/workouts", "/meals", "/progress", "/settings"]) {
    test(`${path} without a session goes to /login`, async ({ page }) => {
      await fakeGoogle(page);
      await page.goto(path);
      await expect(page).toHaveURL(/\/login$/);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("日々の記録を、静かな前進へ。");
    });
  }

  test("an expired session goes to /login?reason=expired and asks to sign in again", async ({ page, context }) => {
    await fakeGoogle(page);
    const me = await signIn(context);
    await page.goto("/today");
    await expect(page).toHaveURL(/\/today$/);
    await expireSessions(me.userId);
    await page.goto("/meals");
    await expect(page).toHaveURL(/\/login\?reason=expired$/);
    await expect(page.getByRole("status").filter({ hasText: "有効期限が切れたため、もう一度ログインしてください。" })).toBeVisible();
  });

  test("a signed-in visit to /login lands on /today", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/login");
    await expect(page).toHaveURL(/\/today$/);
  });

  test("unauthenticated API calls are 401", async ({ request }) => {
    const res = await request.get("/api/v1/auth/session");
    expect(res.status()).toBe(401);
    expect((await res.json()).error.code).toBe("unauthenticated");
  });
});

test.describe("login screen", () => {
  test("a rejected Google sign-in shows the common error, and retry clears it", async ({ page }) => {
    await fakeGoogle(page);
    await page.goto("/login");
    await page.getByRole("button", { name: "Fake Google" }).click();
    const alert = page.getByRole("main").getByRole("alert");
    await expect(alert).toContainText("このアカウントではログインできません");
    await alert.getByRole("button", { name: "再試行" }).click();
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Fake Google" })).toBeVisible();
  });

  test("a connection failure is told apart, and retry sends the credential again", async ({ page }) => {
    await fakeGoogle(page);
    await page.route("**/api/v1/auth/login", (route) => route.abort("internetdisconnected"));
    await page.goto("/login");
    await page.getByRole("button", { name: "Fake Google" }).click();
    await expect(page.getByRole("main").getByRole("alert")).toContainText("サーバーに接続できませんでした");

    await page.unroute("**/api/v1/auth/login");
    const sent = page.waitForRequest((req) => req.url().endsWith("/api/v1/auth/login") && req.method() === "POST");
    await page.getByRole("main").getByRole("alert").getByRole("button", { name: "再試行" }).click();
    expect((await sent).postDataJSON()).toEqual({ credential: "header.payload.signature" });
    // The server rejects the unsigned token: now the rejection, not the connection error.
    await expect(page.getByRole("main").getByRole("alert")).toContainText("このアカウントではログインできません");
  });

  test("Google's script failing to load offers a retry", async ({ page }) => {
    await page.route(GIS, (route) => route.abort("internetdisconnected"));
    await page.goto("/login");
    await expect(page.getByRole("main").getByRole("alert")).toContainText("Google ログインを読み込めませんでした");
    await page.unroute(GIS);
    await fakeGoogle(page);
    await page.getByRole("button", { name: "再試行" }).click();
    await expect(page.getByRole("button", { name: "Fake Google" })).toBeVisible();
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  });

  test("the retry button is a 44px tap target on mobile", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route(GIS, (route) => route.abort("internetdisconnected"));
    await page.goto("/login");
    const box = await page.getByRole("button", { name: "再試行" }).boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
  });
});

test.describe("production build", () => {
  test("development login does not exist even with DEV_LOGIN=1", async ({ page, request, baseURL }) => {
    await fakeGoogle(page);
    await page.goto("/login");
    await expect(page.getByRole("button", { name: "Fake Google" })).toBeVisible();
    await expect(page.getByRole("button", { name: "開発用ログイン" })).toHaveCount(0);

    for (const path of ["/api/v1/auth/dev-login", "/api/v1/auth/dev-reauth"]) {
      const res = await request.post(path, { headers: { origin: baseURL! } });
      expect(res.status(), path).toBe(404);
      expect(await res.json()).toEqual({ error: { code: "not_found", message: "Resource not found." } });
    }
  });
});

test.describe("CSRF", () => {
  test("a cross-site or Origin-less POST to the public login route is refused", async ({ request }) => {
    for (const headers of [{ origin: "https://evil.example" }, {}] as Array<Record<string, string>>) {
      const res = await request.post("/api/v1/auth/login", { headers, data: { credential: "x" } });
      expect(res.status()).toBe(403);
      expect((await res.json()).error.code).toBe("csrf_failed");
    }
  });

  test("a body-less cross-site POST to a signed-in route is refused with a valid cookie", async ({ page, context }) => {
    const me = await signIn(context);
    const res = await page.request.post("/api/v1/auth/logout", { headers: { origin: "https://evil.example" } });
    expect(res.status()).toBe(403);
    expect(await sessionCount(me.userId)).toBe(1);
  });
});

test("logout revokes the session and the app goes back to /login", async ({ page, context, baseURL }) => {
  const me = await signIn(context);
  await page.goto("/today");
  const res = await page.request.post("/api/v1/auth/logout", { headers: { origin: baseURL! } });
  expect(res.status()).toBe(204);
  expect(await sessionCount(me.userId)).toBe(0);
  await page.goto("/today");
  await expect(page).toHaveURL(/\/login/);
});

test.describe("database unreachable", () => {
  const base = () => {
    const url = process.env.E2E_DB_DOWN_BASE_URL;
    if (!url) throw new Error("global-setup exports E2E_DB_DOWN_BASE_URL");
    return url;
  };

  test("a page opened with a session cookie shows a page-level server error with retry, not a 500", async ({ browser }) => {
    const context = await browser.newContext({ baseURL: base() });
    try {
      await context.addCookies([sessionCookieFor("some-token", base())]);
      const page = await context.newPage();
      await page.route(GIS, (route) => route.abort());
      await page.goto("/today");
      const alert = page.getByRole("main").getByRole("alert");
      await expect(alert).toContainText("表示できません");
      // The server answered; it is the server, not the connection, that failed (QA-4).
      await expect(alert).toContainText("サーバーの問題で表示できませんでした");
      await expect(alert).not.toContainText("通信できなかった");
      const reload = page.waitForEvent("load");
      await alert.getByRole("button", { name: "再試行" }).click();
      await reload;
      await expect(page.getByRole("main").getByRole("alert")).toContainText("表示できません");
    } finally {
      await context.close();
    }
  });

  test("the login screen still opens, also with a stale cookie", async ({ browser }) => {
    const context = await browser.newContext({ baseURL: base() });
    try {
      await context.addCookies([sessionCookieFor("some-token", base())]);
      const page = await context.newPage();
      await fakeGoogle(page);
      const res = await page.goto("/login");
      expect(res?.status()).toBe(200);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("日々の記録を、静かな前進へ。");
      await expect(page.getByRole("button", { name: "Fake Google" })).toBeVisible();
    } finally {
      await context.close();
    }
  });
});
