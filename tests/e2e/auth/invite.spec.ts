import { randomUUID } from "node:crypto";

import type { APIRequestContext } from "@playwright/test";

import { expect, test } from "../fixtures";
import { allowlist, signIn } from "../support/login";

/**
 * INV-2 against the production build: the invite link (token in the URL
 * fragment, handed over by the /invite page in a request body) and the admin
 * API's 404 for everyone but the admin, as Next.js really routes them: every
 * method, including the HEAD and OPTIONS Next.js would otherwise answer
 * itself, compared with an /api/v1 address that does not exist.
 */

const GIS = "https://accounts.google.com/gsi/client";
const NOT_FOUND = JSON.stringify({ error: { code: "not_found", message: "Resource not found." } });
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;
const UNKNOWN = "/api/v1/zzz";
const ADMIN_PATHS = ["/api/v1/admin/invites", `/api/v1/admin/invites/${randomUUID()}`, "/api/v1/admin/allowlist", "/api/v1/admin", "/api/v1/admin/no/such/thing"];

/** Status, content type and body of one request (HEAD has no body). */
async function answer(request: APIRequestContext, origin: string, path: string, method: string): Promise<string> {
  const res = await request.fetch(path, { method, headers: { origin, "content-type": "application/json", "idempotency-key": randomUUID() }, data: method === "GET" || method === "HEAD" ? undefined : "{}" });
  return `${res.status()} ${res.headers()["content-type"]} ${method === "HEAD" ? "" : await res.text()}`;
}

/** Each admin address's answers, as lines that read "same" where they equal the unknown address's answer to that method. */
async function everyAdminAnswer(request: APIRequestContext, origin: string): Promise<string[]> {
  const answers: string[] = [];
  for (const method of METHODS) {
    const unknown = await answer(request, origin, UNKNOWN, method);
    // The reference itself is the JSON 404, not Next's HTML page.
    expect(unknown, method).toBe(`404 application/json ${method === "HEAD" ? "" : NOT_FOUND}`);
    for (const path of ADMIN_PATHS) {
      const got = await answer(request, origin, path, method);
      answers.push(`${method} ${path} ${got === unknown ? "same" : got}`);
    }
  }
  return answers;
}

const expectedAnswers = () => METHODS.flatMap((method) => ADMIN_PATHS.map((path) => `${method} ${path} same`));

test.describe("the invite link", () => {
  test("hands the token over in a request body only, clears it from the address and lands on the login page", async ({ page, context }) => {
    await page.route(GIS, (route) => route.fulfill({ contentType: "text/javascript", body: "" }));
    const token = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString("base64url");
    const requests: { method: string; url: string; body: string | null }[] = [];
    page.on("request", (request) => requests.push({ method: request.method(), url: request.url(), body: request.postData() }));
    await page.goto(`/invite#${token}`);
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(new URL(page.url()).hash).toBe("");

    // No request line (what access logs record) carries the token; one POST body does.
    expect(requests.filter((r) => r.url.includes(token)).map((r) => `${r.method} ${r.url}`)).toEqual([]);
    expect(requests.filter((r) => r.body?.includes(token)).map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual(["POST /api/v1/auth/invite"]);

    const cookie = (await context.cookies()).find((c) => c.name === "__Host-steadum_invite");
    expect(cookie).toMatchObject({ value: token, httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
  });

  test("without a token in the address it goes to the login page and sets no cookie", async ({ page, context }) => {
    await page.route(GIS, (route) => route.fulfill({ contentType: "text/javascript", body: "" }));
    await page.goto("/invite");
    await expect(page).toHaveURL(/\/login$/);
    expect((await context.cookies()).find((c) => c.name === "__Host-steadum_invite")).toBeUndefined();
  });
});

test.describe("the admin API (spec 4.4)", () => {
  test("answers every method on every admin address exactly like an unknown /api/v1 address, without a session", async ({ request, baseURL }) => {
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
    expect(path).toMatch(/^\/invite#/);
    await page.route(GIS, (route) => route.fulfill({ contentType: "text/javascript", body: "" }));
    await context.clearCookies();
    await page.goto(path);
    await expect(page).toHaveURL(/\/login$/);
    expect((await context.cookies()).find((c) => c.name === "__Host-steadum_invite")?.value).toBe(path.split("#")[1]);
  });
});
