import { createHmac } from "node:crypto";

import type { BrowserContext, Page } from "@playwright/test";
import postgres from "postgres";

import { hashSessionTokenWith } from "../../../src/server/auth/session-token";
import { adminUrl } from "../../support/test-database";
import { expect, test } from "../fixtures";
import { E2E_SESSION_SECRET } from "../global-setup";
import { expireSessions, sessionCookieFor, signIn, signInAgain } from "../support/login";

/**
 * Account deletion (B-051, spec 12.3 / 17.4) against the production build. A real Google
 * ID token cannot be obtained here, so Google's script is replaced by a fake
 * button and `POST /api/v1/auth/reauth` answers with a token minted exactly as
 * the server mints it (HMAC with the E2E SESSION_SECRET, bound to this
 * session). Everything after that, the deletion included, is the real API.
 */

const GIS = "https://accounts.google.com/gsi/client";
const PHRASE = "退会する";

let sql: postgres.Sql;

test.beforeAll(() => {
  const url = new URL(adminUrl());
  url.pathname = `/${process.env.E2E_DATABASE_NAME}`;
  sql = postgres(url.toString(), { max: 2, onnotice: () => {} });
});

test.afterAll(async () => {
  await sql.end();
});

async function fakeGoogle(page: Page) {
  await page.route(GIS, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `window.google = { accounts: { id: {
        initialize(options) { window.__gisCallback = options.callback; window.__gisNonce = options.nonce; },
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

/** The token `issueReauthToken` would issue for this session (src/server/auth/reauth.ts). */
async function mintReauthToken(userId: string, sessionToken: string, ttlSeconds = 300): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    SELECT id FROM auth_sessions WHERE token_hash = ${hashSessionTokenWith(E2E_SESSION_SECRET, sessionToken)}`;
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = Buffer.from(JSON.stringify({ uid: userId, sid: row!.id, exp })).toString("base64url");
  const mac = createHmac("sha256", E2E_SESSION_SECRET).update(`reauth:${payload}`).digest("base64url");
  return `${payload}.${mac}`;
}

/** Google re-authentication succeeds as this user (the route returns what the server would). */
async function acceptReauth(page: Page, userId: string, sessionToken: string, ttlSeconds = 300) {
  const reauthToken = await mintReauthToken(userId, sessionToken, ttlSeconds);
  await page.unroute("**/api/v1/auth/reauth");
  await page.route("**/api/v1/auth/reauth", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ reauthToken, expiresAt: new Date(Date.now() + 300_000).toISOString() }) }),
  );
}

async function seed(owner: string) {
  await sql`UPDATE profiles SET height_cm = 171.5 WHERE owner_id = ${owner}`;
  await sql`INSERT INTO body_records (owner_id, local_date, weight_kg) VALUES (${owner}, '2026-11-20', 70.4)`;
  await sql`INSERT INTO exercises (owner_id, name, category, equipment, record_mode) VALUES (${owner}, '自作プレス', 'chest', 'barbell', 'weighted')`;
}

async function counts(owner: string) {
  const [row] = await sql<{ users: number; sessions: number; body: number; exercises: number; profiles: number }[]>`
    SELECT (SELECT count(*)::int FROM users WHERE id = ${owner}) AS users,
           (SELECT count(*)::int FROM auth_sessions WHERE owner_id = ${owner}) AS sessions,
           (SELECT count(*)::int FROM body_records WHERE owner_id = ${owner}) AS body,
           (SELECT count(*)::int FROM exercises WHERE owner_id = ${owner}) AS exercises,
           (SELECT count(*)::int FROM profiles WHERE owner_id = ${owner}) AS profiles`;
  return row!;
}

async function openConfirmation(page: Page) {
  await page.goto("/settings/delete-account");
  const card = page.getByTestId("account-deletion");
  await card.getByRole("button", { name: "退会の手続きを始める" }).click();
  await expect(card.getByRole("heading", { name: "本人確認" })).toBeFocused();
  await card.getByRole("button", { name: "Fake Google" }).click();
  await expect(card.getByRole("heading", { name: "削除されるもの" })).toBeFocused();
  return card;
}

async function setCookie(context: BrowserContext, token: string) {
  await context.addCookies([sessionCookieFor(token)]);
}

test.describe("account deletion", () => {
  test("re-authenticate → see what is deleted → type the confirmation → everything is deleted and every session ends", async ({ page, context, browser }) => {
    await fakeGoogle(page);
    const me = await signIn(context);
    await seed(me.userId);
    // Signed in on a second device too.
    const otherDevice = await browser.newContext();
    const otherToken = await signInAgain(otherDevice, me.userId);
    // Someone else, who must keep everything.
    const someoneContext = await browser.newContext();
    const someone = await signIn(someoneContext);
    await seed(someone.userId);
    const someoneBefore = await counts(someone.userId);

    await acceptReauth(page, me.userId, me.token);
    const card = await openConfirmation(page);

    for (const text of ["プロフィール", "ワークアウト:", "食事:", "体組成の記録と身体目標", "すべての端末のログイン"]) {
      await expect(card.getByRole("listitem").filter({ hasText: text })).toBeVisible();
    }
    await expect(card.getByText("この操作は取り消せません。")).toBeVisible();
    await expect(card.getByText("バックアップには削除後も最長 5 週間ほど残ります。")).toBeVisible();
    await expect(card.getByRole("link", { name: "先にデータをエクスポート" })).toHaveAttribute("href", "/settings/export");

    const remove = card.getByRole("button", { name: "アカウントを削除する" });
    await expect(remove).toBeDisabled();
    await card.getByLabel(`確認のため「${PHRASE}」と入力してください`).fill("退会");
    await expect(remove).toBeDisabled();
    await card.getByLabel(`確認のため「${PHRASE}」と入力してください`).fill(PHRASE);
    await remove.click();

    await expect(page).toHaveURL(/\/login\?reason=deleted$/);
    await expect(page.getByRole("status").filter({ hasText: "退会しました(すべてのデータを削除しました)。" })).toBeVisible();

    expect(await counts(me.userId)).toEqual({ users: 0, sessions: 0, body: 0, exercises: 0, profiles: 0 });
    expect(await counts(someone.userId)).toEqual(someoneBefore);

    // The old cookies (this device and the other one) are 401 now.
    for (const [ctx, token] of [
      [context, me.token],
      [otherDevice, otherToken],
    ] as const) {
      await setCookie(ctx, token);
      const res = await ctx.request.get("/api/v1/auth/session");
      expect(res.status()).toBe(401);
    }
    await page.goto("/settings/delete-account");
    await expect(page).toHaveURL(/\/login\?reason=expired$/);
    expect((await someoneContext.request.get("/api/v1/auth/session")).status()).toBe(200);
    await otherDevice.close();
    await someoneContext.close();
  });

  test("a failed deletion shows no completion, deletes nothing, and the retry succeeds", async ({ page, context }) => {
    await fakeGoogle(page);
    const me = await signIn(context);
    await seed(me.userId);
    const before = await counts(me.userId);
    await acceptReauth(page, me.userId, me.token);
    const card = await openConfirmation(page);
    await card.getByLabel(`確認のため「${PHRASE}」と入力してください`).fill(PHRASE);

    // 1) No reply.
    await page.route("**/api/v1/account/deletion", (route) => route.abort("internetdisconnected"));
    await card.getByRole("button", { name: "アカウントを削除する" }).click();
    await expect(card.getByText("退会できたか確認できませんでした(通信を確認して再試行してください)。")).toBeVisible();
    // The busy button lost the focus; it comes back to the delete button.
    await expect(card.getByRole("button", { name: "アカウントを削除する" })).toBeFocused();
    // 2) The server refused (5xx).
    await page.unroute("**/api/v1/account/deletion");
    await page.route("**/api/v1/account/deletion", (route) =>
      route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "internal_error", message: "x" } }) }),
    );
    await card.getByRole("button", { name: "再試行" }).click();
    await expect(card.getByText("退会できませんでした(データは削除されていません)。")).toBeVisible();
    // The pressed Retry is gone; the focus is on the delete button again.
    await expect(card.getByRole("button", { name: "アカウントを削除する" })).toBeFocused();
    await expect(page).toHaveURL(/\/settings\/delete-account$/);
    expect(await counts(me.userId)).toEqual(before);

    await page.unroute("**/api/v1/account/deletion");
    await card.getByRole("button", { name: "再試行" }).click();
    await expect(page).toHaveURL(/\/login\?reason=deleted$/);
    expect((await counts(me.userId)).users).toBe(0);
  });

  test("a resend after the reply was lost is answered as deleted", async ({ page, context }) => {
    await fakeGoogle(page);
    const me = await signIn(context);
    await acceptReauth(page, me.userId, me.token);
    const card = await openConfirmation(page);
    await card.getByLabel(`確認のため「${PHRASE}」と入力してください`).fill(PHRASE);

    // The deletion commits, but the reply never reaches the page.
    await page.route("**/api/v1/account/deletion", async (route) => {
      await route.fetch();
      await route.abort("internetdisconnected");
    });
    await card.getByRole("button", { name: "アカウントを削除する" }).click();
    await expect(card.getByText("退会できたか確認できませんでした(通信を確認して再試行してください)。")).toBeVisible();
    expect((await counts(me.userId)).users).toBe(0);

    await page.unroute("**/api/v1/account/deletion");
    await card.getByRole("button", { name: "再試行" }).click();
    await expect(page).toHaveURL(/\/login\?reason=deleted$/);
    await expect(page.getByRole("status").filter({ hasText: "退会しました(すべてのデータを削除しました)。" })).toBeVisible();
  });

  test("cancel returns to the start without deleting; a different Google account is refused", async ({ page, context }) => {
    await fakeGoogle(page);
    const me = await signIn(context);
    await page.goto("/settings/delete-account");
    const card = page.getByTestId("account-deletion");
    await card.getByRole("button", { name: "退会の手続きを始める" }).click();
    // The real reauth route: the fake credential is not a Google-signed token → the common rejection.
    await card.getByRole("button", { name: "Fake Google" }).click();
    await expect(card.getByText("本人確認できませんでした(ログイン中と同じアカウントを選んでください)。")).toBeVisible();
    await card.getByRole("button", { name: "やめる" }).click();
    await expect(card.getByRole("button", { name: "退会の手続きを始める" })).toBeFocused();
    expect((await counts(me.userId)).users).toBe(1);
  });

  for (const width of [320, 390]) {
    test(`fits a ${width}px screen with 44px tap targets, in English too`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      await fakeGoogle(page);
      const me = await signIn(context);
      await sql`UPDATE profiles SET locale = 'en' WHERE owner_id = ${me.userId}`;
      await context.addCookies([{ name: "steadum_locale", value: "en", url: process.env.E2E_BASE_URL! }]);
      await acceptReauth(page, me.userId, me.token);
      await page.goto("/settings/delete-account");
      const card = page.getByTestId("account-deletion");
      await card.getByRole("button", { name: "Start account deletion" }).click();
      await card.getByRole("button", { name: "Fake Google" }).click();
      await expect(card.getByRole("heading", { name: "What will be deleted" })).toBeVisible();
      await card.getByLabel('Type "DELETE" to confirm').fill("DELETE");
      for (const name of ["Delete account", "Cancel"]) {
        const box = await card.getByRole("button", { name, exact: true }).boundingBox();
        expect(box?.height, name).toBeGreaterThanOrEqual(44);
      }
      await expect(card.getByRole("button", { name: "Delete account", exact: true })).toBeEnabled();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(overflow).toBe(false);
    });
  }

  test("the first step keeps the description and both buttons 8px apart, 44px tall, with no sideways scroll at 320px and 390px", async ({ page, context }) => {
    await signIn(context);
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 700 });
      await page.goto("/settings/delete-account");
      const card = page.getByTestId("account-deletion");
      const parts = [card.locator(".ui-field__hint").first(), card.getByRole("link", { name: "先にデータをエクスポート" }), card.getByRole("button", { name: "退会の手続きを始める" })];
      const boxes = await Promise.all(parts.map(async (part) => (await part.boundingBox())!));
      expect([Math.round(boxes[1]!.y - (boxes[0]!.y + boxes[0]!.height)), Math.round(boxes[2]!.y - (boxes[1]!.y + boxes[1]!.height))], `${width}px`).toEqual([8, 8]);
      for (const box of boxes.slice(1)) expect(box.height, `${width}px`).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), `${width}px`).toBe(false);
    }
  });
  test("a resend after the 5-minute validity, of a deletion whose reply was lost, is still answered as deleted", async ({ page, context }) => {
    await fakeGoogle(page);
    const me = await signIn(context);
    // Minted before the deletion: by the time of the retry below it is past its validity.
    const expired = await mintReauthToken(me.userId, me.token, -1);
    await acceptReauth(page, me.userId, me.token);
    const card = await openConfirmation(page);
    await card.getByLabel(`確認のため「${PHRASE}」と入力してください`).fill(PHRASE);
    await page.route("**/api/v1/account/deletion", async (route) => {
      await route.fetch();
      await route.abort("internetdisconnected");
    });
    await card.getByRole("button", { name: "アカウントを削除する" }).click();
    await expect(card.getByText("退会できたか確認できませんでした(通信を確認して再試行してください)。")).toBeVisible();
    expect((await counts(me.userId)).users).toBe(0);

    // The retry comes after the 5 minutes: the server sees the same session's token, expired.
    await page.unroute("**/api/v1/account/deletion");
    const sent: string[] = [];
    await page.route("**/api/v1/account/deletion", async (route) => {
      sent.push(route.request().postData() ?? "");
      await route.continue({ postData: JSON.stringify({ reauthToken: expired }) });
    });
    await card.getByRole("button", { name: "再試行" }).click();
    await expect(page).toHaveURL(/\/login\?reason=deleted$/);
    await expect(page.getByRole("status").filter({ hasText: "退会しました(すべてのデータを削除しました)。" })).toBeVisible();
    expect(sent).toHaveLength(1);
  });

  test("an expired re-authentication goes back to the confirmation of identity, and from there to the deletion", async ({ page, context }) => {
    await fakeGoogle(page);
    const me = await signIn(context);
    // Already past its validity when the deletion is sent (as after 5 minutes on the confirmation).
    await acceptReauth(page, me.userId, me.token, -1);
    const card = await openConfirmation(page);
    await card.getByLabel(`確認のため「${PHRASE}」と入力してください`).fill(PHRASE);

    // The real API refuses the expired token (403 reauth_required).
    await card.getByRole("button", { name: "アカウントを削除する" }).click();
    await expect(card.getByRole("heading", { name: "本人確認" })).toBeFocused();
    await expect(card.getByRole("status").filter({ hasText: "本人確認の有効期限が切れました" })).toBeVisible();
    expect((await counts(me.userId)).users).toBe(1);

    await acceptReauth(page, me.userId, me.token);
    await card.getByRole("button", { name: "Fake Google" }).click();
    await expect(card.getByRole("heading", { name: "削除されるもの" })).toBeFocused();
    await card.getByLabel(`確認のため「${PHRASE}」と入力してください`).fill(PHRASE);
    await card.getByRole("button", { name: "アカウントを削除する" }).click();
    await expect(page).toHaveURL(/\/login\?reason=deleted$/);
    expect((await counts(me.userId)).users).toBe(0);
  });

  test("a sign-in that expired before the deletion offers signing in again instead of a retry", async ({ page, context }) => {
    await fakeGoogle(page);
    const me = await signIn(context);
    await acceptReauth(page, me.userId, me.token);
    const card = await openConfirmation(page);
    await card.getByLabel(`確認のため「${PHRASE}」と入力してください`).fill(PHRASE);
    await expireSessions(me.userId);

    // The real API: no live session → 401.
    await card.getByRole("button", { name: "アカウントを削除する" }).click();
    await expect(card.getByText("ログインの有効期限が切れたため、退会していません。", { exact: false })).toBeVisible();
    await expect(card.getByRole("button", { name: "再試行" })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "アカウントを削除する" })).toBeFocused();
    expect((await counts(me.userId)).users).toBe(1);

    await card.getByRole("link", { name: "ログインし直す" }).click();
    await expect(page).toHaveURL(/\/login\?reason=expired$/);
    await expect(page.getByRole("status").filter({ hasText: "有効期限が切れたため、もう一度ログインしてください。" })).toBeVisible();
  });

  test("a Google re-authentication that gets no reply is not resent: Google's button comes back with a new nonce", async ({ page, context }) => {
    await fakeGoogle(page);
    const me = await signIn(context);
    const sent: string[] = [];
    await page.route("**/api/v1/auth/reauth", (route) => {
      sent.push(route.request().postData() ?? "");
      return route.abort("internetdisconnected");
    });
    let nonces = 0;
    page.on("request", (request) => {
      if (request.url().endsWith("/api/v1/auth/reauth-nonce")) nonces += 1;
    });
    await page.goto("/settings/delete-account");
    const card = page.getByTestId("account-deletion");
    await card.getByRole("button", { name: "退会の手続きを始める" }).click();
    await card.getByRole("button", { name: "Fake Google" }).click();
    await expect(card.getByText("通信できず、本人確認できたか確かめられませんでした(もう一度 Google でログインしてください)。")).toBeVisible();
    // The pressed button was removed with its nonce: the focus stays in the card, on the step's heading.
    await expect(card.getByRole("heading", { name: "本人確認" })).toBeFocused();
    await expect(card.getByRole("button", { name: "再試行" })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Fake Google" })).toBeVisible();
    await expect.poll(() => nonces).toBe(2);
    expect(sent).toHaveLength(1);

    await acceptReauth(page, me.userId, me.token);
    await card.getByRole("button", { name: "Fake Google" }).click();
    await expect(card.getByRole("heading", { name: "削除されるもの" })).toBeFocused();
  });

  test("too many re-authentication attempts (429) say so with 再試行, and Google's button comes back with a new nonce", async ({ page, context }) => {
    await fakeGoogle(page);
    const me = await signIn(context);
    const sent: string[] = [];
    await page.route("**/api/v1/auth/reauth", (route) => {
      sent.push(route.request().postData() ?? "");
      return route.fulfill({ status: 429, contentType: "application/json", body: JSON.stringify({ error: { code: "rate_limited", message: "x" } }) });
    });
    let nonces = 0;
    page.on("request", (request) => {
      if (request.url().endsWith("/api/v1/auth/reauth-nonce")) nonces += 1;
    });
    const gisNonce = () => page.evaluate(() => (window as unknown as { __gisNonce?: string }).__gisNonce);
    await page.goto("/settings/delete-account");
    const card = page.getByTestId("account-deletion");
    await card.getByRole("button", { name: "退会の手続きを始める" }).click();
    await expect(card.getByRole("button", { name: "Fake Google" })).toBeVisible();
    const firstNonce = await gisNonce();
    expect(firstNonce).toBeTruthy();
    await card.getByRole("button", { name: "Fake Google" }).click();
    const message = card.getByText("試行回数が多すぎます(しばらく待って再試行してください)。");
    await expect(message).toBeVisible();
    await expect(card.getByRole("button", { name: "再試行" })).toBeVisible();
    await expect.poll(() => nonces).toBe(2);
    await expect.poll(gisNonce).not.toBe(firstNonce);
    await expect(card.getByRole("button", { name: "Fake Google" })).toBeVisible();
    expect(sent).toHaveLength(1);

    // Retry clears the message without resending; the new button is the way on.
    await card.getByRole("button", { name: "再試行" }).click();
    await expect(message).toHaveCount(0);
    await expect(card.getByRole("heading", { name: "本人確認" })).toBeFocused();
    expect(sent).toHaveLength(1);
    await acceptReauth(page, me.userId, me.token);
    await card.getByRole("button", { name: "Fake Google" }).click();
    await expect(card.getByRole("heading", { name: "削除されるもの" })).toBeFocused();
    expect((await counts(me.userId)).users).toBe(1);
  });

  test("Google sign-in that cannot be loaded can be loaded again", async ({ page, context }) => {
    await page.route(GIS, (route) => route.abort("internetdisconnected"));
    const me = await signIn(context);
    await page.goto("/settings/delete-account");
    const card = page.getByTestId("account-deletion");
    await card.getByRole("button", { name: "退会の手続きを始める" }).click();
    await expect(card.getByText("Google ログインを読み込めませんでした(通信を確認して再試行してください)。")).toBeVisible();

    await page.unroute(GIS);
    await fakeGoogle(page);
    await acceptReauth(page, me.userId, me.token);
    await card.getByRole("button", { name: "再試行" }).click();
    await expect(card.getByRole("heading", { name: "本人確認" })).toBeFocused();
    await card.getByRole("button", { name: "Fake Google" }).click();
    await expect(card.getByRole("heading", { name: "削除されるもの" })).toBeFocused();
  });
});
