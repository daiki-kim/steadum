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
  const COMING_SOON = {
    ja: { title: "Steadum はまもなく公開です", body: "いまは招待制で、公開に向けて準備を進めています。", action: "別のアカウントでログイン", headline: "日々の記録を、静かな前進へ。" },
    en: { title: "Steadum is coming soon", body: "We're invite-only for now while we get it ready.", action: "Sign in with another account", headline: "Turn daily records into steady progress." },
  } as const;

  for (const locale of ["ja", "en"] as const) {
    for (const width of [390, 1280]) {
      test(`${locale} ${width}px: a refused sign-in shows the coming-soon view, whose action goes back to the Google button (INV-0)`, async ({ page, context, baseURL }) => {
        const copy = COMING_SOON[locale];
        await page.setViewportSize({ width, height: 844 });
        await context.addCookies([{ name: "steadum_locale", value: locale, url: baseURL! }]);
        await fakeGoogle(page);
        await page.goto("/login");
        const main = page.getByRole("main");
        // The fake token is refused by the real server like an address that is not allowed (one response for both).
        const refused = page.waitForResponse((res) => res.url().endsWith("/api/v1/auth/login"));
        await page.getByRole("button", { name: "Fake Google" }).click();
        const res = await refused;
        expect(res.status()).toBe(403);

        const heading = main.getByRole("heading", { level: 1 });
        await expect(heading).toHaveText(copy.title);
        await expect(heading).toBeVisible();
        await expect(heading).toBeFocused();
        await expect(main.getByText(copy.body, { exact: true })).toBeVisible();
        await expect(main.locator(".login-brand .ui-logo__wordmark")).toBeVisible();
        await expect(main.getByRole("alert")).toHaveCount(0);
        await expect(main.getByRole("button", { name: "Fake Google" })).toBeHidden();
        const action = main.getByRole("button", { name: copy.action, exact: true });
        await expect(action).toBeVisible();
        const box = (await action.boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(await action.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);

        await action.click();
        await expect(heading).toHaveText(copy.headline);
        await expect(heading).toBeFocused();
        await expect(main.getByRole("button", { name: "Fake Google" })).toBeVisible();
        await expect(main.getByRole("button", { name: copy.action })).toHaveCount(0);
      });
    }
  }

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
    // The server rejects the unsigned token: now the coming-soon view, not the connection error.
    await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toHaveText("Steadum はまもなく公開です");
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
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

/**
 * UX-12: the small label that sat above the headline (「本人専用」 / "Owner access") is gone in both locales,
 * and the headline sits right under the brand row at the card's own rhythm (brand margin 8px + gap 16px),
 * so no empty gap is left where the label was.
 */
test.describe("login headline without the eyebrow (UX-12)", () => {
  const COPY = {
    ja: { headline: "日々の記録を、静かな前進へ。", removed: "本人専用", privacy: "記録は本人だけが閲覧できます。" },
    en: { headline: "Turn daily records into steady progress.", removed: "Owner access", privacy: "Only you can see your records." },
  } as const;
  for (const locale of ["ja", "en"] as const) {
    for (const width of [390, 1280]) {
      test(`${locale} ${width}px: no label above the headline, which sits 24px under the brand`, async ({ page, baseURL }) => {
        await fakeGoogle(page);
        await page.setViewportSize({ width, height: 844 });
        await page.context().addCookies([{ name: "steadum_locale", value: locale, url: baseURL! }]);
        await page.goto("/login");
        const card = page.locator(".login-card");
        const heading = card.getByRole("heading", { level: 1 });
        await expect(heading).toHaveText(COPY[locale].headline);
        await expect(heading).toBeVisible();
        await expect(card.getByText(COPY[locale].privacy, { exact: true })).toBeVisible();
        await expect(card.getByRole("button", { name: "Fake Google" })).toBeVisible();
        await expect(card.getByText(COPY[locale].removed)).toHaveCount(0);
        expect(await card.textContent()).not.toContain(COPY[locale].removed);
        const brand = await card.locator(".login-brand").boundingBox();
        const head = await heading.boundingBox();
        expect(Math.round(head!.y - (brand!.y + brand!.height))).toBe(24);
      });
    }
  }
});
