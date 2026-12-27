import { randomUUID } from "node:crypto";

import type { APIRequestContext } from "@playwright/test";

import { expect, test } from "../fixtures";
import { allowlist, signIn } from "../support/login";

/**
 * INV-2 against the production build: the invite link's route and cookie,
 * and the admin API's one 404 for everyone but an admin, as Next.js really
 * routes them (every method, including the HEAD and OPTIONS Next.js would
 * otherwise answer itself, and addresses no route file names).
 */

const GIS = "https://accounts.google.com/gsi/client";
const NOT_FOUND = JSON.stringify({ error: { code: "not_found", message: "Resource not found." } });
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;
const ADMIN_PATHS = ["/api/v1/admin/invites", `/api/v1/admin/invites/${randomUUID()}`, "/api/v1/admin/allowlist", "/api/v1/admin", "/api/v1/admin/no/such/thing"];

async function everyAdminAnswer(request: APIRequestContext, origin: string): Promise<string[]> {
  const answers: string[] = [];
  for (const path of ADMIN_PATHS) {
    for (const method of METHODS) {
      const res = await request.fetch(path, { method, headers: { origin, "content-type": "application/json", "idempotency-key": randomUUID() }, data: method === "GET" || method === "HEAD" ? undefined : "{}" });
      const body = method === "HEAD" ? NOT_FOUND : await res.text();
      answers.push(`${method} ${path} ${res.status()} ${body === NOT_FOUND ? "same" : body}`);
    }
  }
  return answers;
}

const expectedAnswers = () => ADMIN_PATHS.flatMap((path) => METHODS.map((method) => `${method} ${path} 404 same`));

test.describe("the invite link", () => {
  test("lands on the login page with the token kept in an httpOnly cookie, not in the address", async ({ page, context }) => {
    await page.route(GIS, (route) => route.fulfill({ contentType: "text/javascript", body: "" }));
    const token = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString("base64url");
    await page.goto(`/api/v1/auth/invite/${token}`);
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const cookie = (await context.cookies()).find((c) => c.name === "__Host-steadum_invite");
    expect(cookie).toMatchObject({ value: token, httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
  });
});

test.describe("the admin API (spec 4.4)", () => {
  test("answers every method on every admin address with the same 404 without a session", async ({ request, baseURL }) => {
    expect(await everyAdminAnswer(request, baseURL!)).toEqual(expectedAnswers());
  });

  test("answers a signed-in account that is not an admin the same way", async ({ page, context, baseURL }) => {
    const email = `member-${randomUUID()}@steadum.invalid`;
    const member = await signIn(context, { email });
    await allowlist(member.userId, email);
    // The session itself is valid (the account is on the allowlist) and not an admin's.
    const session = await page.request.get("/api/v1/auth/session");
    expect(await session.json()).toEqual({ user: { id: member.userId, email, isAdmin: false } });
    expect(await everyAdminAnswer(page.request, baseURL!)).toEqual(expectedAnswers());
  });

  test("serves the admin, whose session says isAdmin, and the link it issues sets the invite cookie", async ({ page, context, baseURL }) => {
    const admin = await signIn(context);
    expect((await (await page.request.get("/api/v1/auth/session")).json()).user).toMatchObject({ id: admin.userId, isAdmin: true });
    expect((await page.request.get("/api/v1/admin/invites")).status()).toBe(200);
    expect((await page.request.get("/api/v1/admin/allowlist")).status()).toBe(200);
    const created = await page.request.post("/api/v1/admin/invites", { headers: { origin: baseURL! }, data: {} });
    expect(created.status()).toBe(201);
    const { path } = (await created.json()) as { path: string };
    const landing = await page.request.get(path, { maxRedirects: 0 });
    expect(landing.status()).toBe(303);
    expect(landing.headers()["location"]).toBe("/login");
    expect(landing.headers()["set-cookie"]).toContain(`__Host-steadum_invite=${path.split("/").pop()}`);
  });
});
