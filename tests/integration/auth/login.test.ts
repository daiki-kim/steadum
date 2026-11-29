import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { verifyGoogleIdToken } from "@/server/auth/google";
import { createRateLimiter } from "@/server/auth/rate-limit";
import { issueLoginNonce, LOGIN_NONCE_TTL_SECONDS } from "@/server/auth/login-nonce";
import { loginNonceRoute, loginRoute } from "@/server/auth/routes";
import { createSession, hashSessionToken } from "@/server/auth/session";
import { closeAllDbClients } from "@/server/db/client";
import { authSessions, users } from "@/server/db/schema";

import { createFakeKey, fakeJwks, googleClaims, signIdToken, TEST_AUDIENCE, type Claims } from "../../support/auth/fake-google";
import { closeTestDb, getTestDb, testDatabaseUrl, uniqueTestEmail } from "../../support/db";
import { callAuth, profileOf, sessionsOf, sessionTokenFrom, userBySub } from "./support";

const key = createFakeKey();
const stranger = createFakeKey();
const verify = (token: string) => verifyGoogleIdToken(token, { jwks: fakeJwks(key), audience: TEST_AUDIENCE });

const DENIED = { error: { code: "access_denied", message: "Sign-in was not accepted." } };

let allowed: string[];

beforeAll(() => {
  vi.stubEnv("DATABASE_URL", testDatabaseUrl());
});

beforeEach(() => {
  allowed = [uniqueTestEmail("owner"), uniqueTestEmail("second")];
  vi.stubEnv("STEADUM_ALLOWED_EMAILS", allowed.join(","));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await closeAllDbClients();
  await closeTestDb();
});

/** This browser's login cookie (login-nonce.ts): 32 random bytes, base64url. */
const LOGIN_COOKIE = "Zm9vYmFyYmF6cXV4MDEyMzQ1Njc4OWFiY2RlZmdoaWo";
const route = () => loginRoute({ verify, limiter: createRateLimiter({ limit: 100, windowMs: 60_000 }) });
const login = (credential: string, handler = route(), headers: Record<string, string> = {}, cookies: Record<string, string> = { steadum_login: LOGIN_COOKIE }) =>
  callAuth(handler, "/api/v1/auth/login", { body: { credential }, headers, cookies });
/** A Google token as the login page gets it: with a nonce issued for `LOGIN_COOKIE`, unless the claims say otherwise. */
const tokenFor = (claims: Claims) => signIdToken(key, googleClaims({ nonce: issueLoginNonce({ cookie: LOGIN_COOKIE }).nonce, ...claims }));

describe("POST /api/v1/auth/login", () => {
  it("creates the user and a profile on first sign-in and issues an httpOnly SameSite=Lax session cookie", async () => {
    const sub = `sub-${randomUUID()}`;
    const res = await login(tokenFor({ sub, email: allowed[0] }));
    expect(res.status).toBe(200);

    const user = await userBySub(sub);
    expect(res.json).toEqual({ user: { id: user!.id, email: allowed[0] } });
    expect(await profileOf(user!.id)).toBeDefined();

    const cookie = res.headers.getSetCookie().find((value) => value.startsWith("steadum_session="))!;
    expect(cookie).toMatch(/; HttpOnly/);
    expect(cookie).toMatch(/; SameSite=Lax/);
    expect(cookie).toMatch(/; Path=\//);
    expect(cookie).not.toMatch(/; Secure/); // only in production (unit-tested)

    const token = sessionTokenFrom(res.headers)!;
    const sessions = await sessionsOf(user!.id);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.tokenHash).toBe(hashSessionToken(token));
    expect(sessions[0]!.email).toBe(allowed[0]);
    expect(sessions[0]!.tokenHash).not.toContain(token);
    expect(sessions[0]!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 29 * 24 * 3600 * 1000);
  });

  it("finds the same user by sub on the next sign-in", async () => {
    const sub = `sub-${randomUUID()}`;
    const first = await login(tokenFor({ sub, email: allowed[0] }));
    const second = await login(tokenFor({ sub, email: allowed[0] }));
    expect(second.status).toBe(200);
    expect(second.json?.user.id).toBe(first.json?.user.id);
    const rows = await getTestDb().select().from(users).where(eq(users.googleSub, sub));
    expect(rows).toHaveLength(1);
  });

  it.each([
    ["the exact same email", (email: string) => email],
    ["the same email in another case", (email: string) => email.toUpperCase()],
  ])("identifies users by sub only: a new sub with %s as an existing user's session is a new user and the existing one is left alone", async (_label, stored) => {
    const otherSub = `sub-${randomUUID()}`;
    const [existing] = await getTestDb().insert(users).values({ googleSub: otherSub }).returning();
    await getTestDb().transaction((tx) => createSession(tx, existing!.id, stored(allowed[0]!)));
    const sub = `sub-${randomUUID()}`;
    const res = await login(tokenFor({ sub, email: allowed[0] }));
    expect(res.status).toBe(200);
    const created = await userBySub(sub);
    expect(created?.id).toBeDefined();
    expect(created!.id).not.toBe(existing!.id);
    expect(res.json?.user.id).toBe(created!.id);
    const untouched = await userBySub(otherSub);
    expect(untouched?.id).toBe(existing!.id);
    expect((await sessionsOf(existing!.id)).map((row) => row.email)).toEqual([stored(allowed[0]!)]);
  });

  describe("every rejection is the same response and leaves nothing behind", () => {
    const cases: Array<[string, (sub: string) => string]> = [
      ["not on the allow-list", (sub) => tokenFor({ sub, email: uniqueTestEmail("outsider") })],
      ["invalid signature", (sub) => signIdToken({ ...stranger, kid: key.kid }, googleClaims({ sub, email: allowed[0] }))],
      ["expired", (sub) => tokenFor({ sub, email: allowed[0], iat: 1_000, exp: 2_000 })],
      ["audience mismatch", (sub) => tokenFor({ sub, email: allowed[0], aud: "other.apps.googleusercontent.com" })],
      ["garbage", () => "not-a-jwt"],
    ];

    it.each(cases)("%s", async (_label, make) => {
      const sub = `sub-${randomUUID()}`;
      const res = await login(make(sub));
      expect(res.status).toBe(403);
      expect(res.json).toEqual(DENIED);
      expect(res.headers.getSetCookie()).toEqual([]);
      expect(await userBySub(sub)).toBeUndefined();
    });

    it("the bodies are byte-for-byte identical", async () => {
      const texts = new Set<string>();
      for (const [, make] of cases) texts.add((await login(make(`sub-${randomUUID()}`))).text);
      expect(texts.size).toBe(1);
    });
  });

  it("answers 503 auth_unavailable when Google's keys cannot be fetched", async () => {
    const down = loginRoute({
      verify: (token) =>
        verifyGoogleIdToken(token, {
          jwks: async () => {
            throw new Error("ECONNREFUSED");
          },
          audience: TEST_AUDIENCE,
        }),
      limiter: createRateLimiter({ limit: 100, windowMs: 60_000 }),
    });
    const res = await login(tokenFor({ email: allowed[0] }), down);
    expect(res.status).toBe(503);
    expect(res.json?.error.code).toBe("auth_unavailable");
  });

  it("rejects a cross-site POST before looking at the credential", async () => {
    const res = await callAuth(route(), "/api/v1/auth/login", {
      body: { credential: tokenFor({ email: allowed[0] }) },
      origin: "https://evil.example",
    });
    expect(res.status).toBe(403);
    expect(res.json?.error.code).toBe("csrf_failed");
  });

  describe("rate limiting by client address", () => {
    const limited = () => loginRoute({ verify, limiter: createRateLimiter({ limit: 2, windowMs: 60_000 }) });

    it("blocks an address after repeated rejections, with 429, even for a valid credential", async () => {
      vi.stubEnv("STEADUM_PEER_HEADER", "1");
      vi.stubEnv("STEADUM_TRUSTED_PROXY_IPS", "");
      const handler = limited();
      const from = { "x-steadum-peer-address": "198.51.100.1" };
      await login("bad", handler, from);
      await login("bad", handler, from);
      const res = await login(tokenFor({ email: allowed[0] }), handler, from);
      expect(res.status).toBe(429);
      expect(res.json?.error.code).toBe("rate_limited");
      expect((await login(tokenFor({ email: allowed[0] }), handler, { "x-steadum-peer-address": "198.51.100.2" })).status).toBe(200);
    });

    it("ignores X-Forwarded-For from an untrusted peer, so rotating it does not escape the limit", async () => {
      vi.stubEnv("STEADUM_PEER_HEADER", "1");
      vi.stubEnv("STEADUM_TRUSTED_PROXY_IPS", "172.30.0.2");
      const handler = limited();
      for (const xff of ["1.1.1.1", "2.2.2.2"]) {
        await login("bad", handler, { "x-steadum-peer-address": "198.51.100.3", "x-forwarded-for": xff });
      }
      const res = await login(tokenFor({ email: allowed[0] }), handler, {
        "x-steadum-peer-address": "198.51.100.3",
        "x-forwarded-for": "3.3.3.3",
      });
      expect(res.status).toBe(429);
    });

    it("trusts X-Forwarded-For from the trusted proxy, so clients behind it are counted separately", async () => {
      vi.stubEnv("STEADUM_PEER_HEADER", "1");
      vi.stubEnv("STEADUM_TRUSTED_PROXY_IPS", "172.30.0.2");
      const handler = limited();
      const via = (client: string) => ({ "x-steadum-peer-address": "172.30.0.2", "x-forwarded-for": client });
      await login("bad", handler, via("203.0.113.1"));
      await login("bad", handler, via("203.0.113.1"));
      expect((await login(tokenFor({ email: allowed[0] }), handler, via("203.0.113.1"))).status).toBe(429);
      expect((await login(tokenFor({ email: allowed[0] }), handler, via("203.0.113.2"))).status).toBe(200);
    });

    it("does not believe the peer header unless the peer hook is installed", async () => {
      vi.stubEnv("STEADUM_PEER_HEADER", "");
      vi.stubEnv("STEADUM_TRUSTED_PROXY_IPS", "");
      const handler = limited();
      await login("bad", handler, { "x-steadum-peer-address": "198.51.100.4" });
      await login("bad", handler, { "x-steadum-peer-address": "198.51.100.5" });
      // Both landed in the same "unknown" bucket, so a third spoofed address does not help.
      expect((await login(tokenFor({ email: allowed[0] }), handler, { "x-steadum-peer-address": "198.51.100.6" })).status).toBe(429);
    });
  });
});

describe("login nonce (SEC-6)", () => {
  const nonceFor = (cookie = LOGIN_COOKIE, now?: number) => issueLoginNonce({ cookie, now }).nonce;

  it.each<[string, (sub: string) => { token: string; cookies?: Record<string, string> }]>([
    ["no nonce in the token", (sub) => ({ token: signIdToken(key, googleClaims({ sub, email: allowed[0] })) })],
    ["no login cookie", (sub) => ({ token: tokenFor({ sub, email: allowed[0] }), cookies: {} })],
    ["another browser's login cookie", (sub) => ({ token: tokenFor({ sub, email: allowed[0] }), cookies: { steadum_login: "b".repeat(43) } })],
    ["a nonce issued for another cookie", (sub) => ({ token: tokenFor({ sub, email: allowed[0], nonce: nonceFor("c".repeat(43)) }) })],
    ["an expired nonce", (sub) => ({ token: tokenFor({ sub, email: allowed[0], nonce: nonceFor(LOGIN_COOKIE, Date.now() - (LOGIN_NONCE_TTL_SECONDS + 1) * 1000) }) })],
    ["a forged nonce", (sub) => ({ token: tokenFor({ sub, email: allowed[0], nonce: `${nonceFor().split(".")[0]}.${"A".repeat(43)}` }) })],
    ["the cookie value itself as the nonce", (sub) => ({ token: tokenFor({ sub, email: allowed[0], nonce: LOGIN_COOKIE }) })],
  ])("refuses a token with %s, with the common rejection", async (_label, make) => {
    const sub = `sub-${randomUUID()}`;
    const { token, cookies } = make(sub);
    const res = await login(token, route(), {}, cookies ?? { steadum_login: LOGIN_COOKIE });
    expect(res.status).toBe(403);
    expect(res.json).toEqual(DENIED);
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(await userBySub(sub)).toBeUndefined();
  });

  it("accepts a token whose nonce was issued for this browser's cookie, and clears the cookie", async () => {
    const res = await login(tokenFor({ email: allowed[0] }));
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie()).toContainEqual(expect.stringMatching(/^steadum_login=; Path=\/; Max-Age=0; HttpOnly; SameSite=Lax$/));
  });

  it("POST /api/v1/auth/login-nonce sets a login cookie when there is none, and its nonce signs in", async () => {
    const res = await callAuth(loginNonceRoute(), "/api/v1/auth/login-nonce");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.json).toEqual({ nonce: expect.stringMatching(/^[\w-]+\.[\w-]{43}$/), expiresInSeconds: LOGIN_NONCE_TTL_SECONDS });
    const [set] = res.headers.getSetCookie();
    expect(set).toMatch(/^steadum_login=[\w-]{43}; Path=\/; Max-Age=3600; HttpOnly; SameSite=Lax$/);
    const cookie = set!.split(";")[0]!.split("=")[1]!;
    expect(cookie).not.toContain(res.json!.nonce.split(".")[1]);

    const ok = await login(tokenFor({ email: allowed[0], nonce: res.json!.nonce }), route(), {}, { steadum_login: cookie });
    expect(ok.status).toBe(200);
  });

  it("keeps the browser's cookie, so nonces issued one after another (two tabs, a double effect) all stay valid", async () => {
    const first = await callAuth(loginNonceRoute(), "/api/v1/auth/login-nonce", { cookies: { steadum_login: LOGIN_COOKIE } });
    const second = await callAuth(loginNonceRoute(), "/api/v1/auth/login-nonce", { cookies: { steadum_login: LOGIN_COOKIE } });
    expect(first.headers.getSetCookie()[0]).toMatch(new RegExp(`^steadum_login=${LOGIN_COOKIE};`));
    expect(first.json!.nonce).not.toBe(second.json!.nonce);
    for (const res of [first, second]) {
      expect((await login(tokenFor({ email: allowed[0], nonce: res.json!.nonce }))).status).toBe(200);
    }
  });

  it("replaces a malformed login cookie", async () => {
    const res = await callAuth(loginNonceRoute(), "/api/v1/auth/login-nonce", { cookies: { steadum_login: "short" } });
    expect(res.headers.getSetCookie()[0]).toMatch(/^steadum_login=[\w-]{43};/);
    expect(res.headers.getSetCookie()[0]).not.toMatch(/^steadum_login=short;/);
  });

  it("refuses a cross-site nonce request", async () => {
    const res = await callAuth(loginNonceRoute(), "/api/v1/auth/login-nonce", { origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect(res.json?.error.code).toBe("csrf_failed");
    expect(res.headers.getSetCookie()).toEqual([]);
  });
});

describe("the previous session on this browser (SEC-6)", () => {
  it("is deleted by the login, while the user's other sessions stay", async () => {
    const sub = `sub-${randomUUID()}`;
    const first = sessionTokenFrom((await login(tokenFor({ sub, email: allowed[0] }))).headers)!;
    const otherDevice = sessionTokenFrom((await login(tokenFor({ sub, email: allowed[0] }))).headers)!;
    const res = await callAuth(route(), "/api/v1/auth/login", {
      body: { credential: tokenFor({ sub, email: allowed[0] }) },
      session: first,
      cookies: { steadum_login: LOGIN_COOKIE },
    });
    expect(res.status).toBe(200);
    const user = await userBySub(sub);
    const hashes = (await sessionsOf(user!.id)).map((row) => row.tokenHash);
    expect(hashes).not.toContain(hashSessionToken(first));
    expect(hashes).toContain(hashSessionToken(otherDevice));
    expect(hashes).toContain(hashSessionToken(sessionTokenFrom(res.headers)!));
    expect(hashes).toHaveLength(2);
  });

  it("is deleted even when it belongs to another user", async () => {
    const someoneElse = sessionTokenFrom((await login(tokenFor({ email: allowed[1] }))).headers)!;
    const res = await callAuth(route(), "/api/v1/auth/login", {
      body: { credential: tokenFor({ email: allowed[0] }) },
      session: someoneElse,
      cookies: { steadum_login: LOGIN_COOKIE },
    });
    expect(res.status).toBe(200);
    const [row] = await getTestDb().select().from(authSessions).where(eq(authSessions.tokenHash, hashSessionToken(someoneElse)));
    expect(row).toBeUndefined();
  });

  it("is kept when the login is refused", async () => {
    const sub = `sub-${randomUUID()}`;
    const first = sessionTokenFrom((await login(tokenFor({ sub, email: allowed[0] }))).headers)!;
    const res = await callAuth(route(), "/api/v1/auth/login", { body: { credential: "not-a-jwt" }, session: first, cookies: { steadum_login: LOGIN_COOKIE } });
    expect(res.status).toBe(403);
    const [row] = await getTestDb().select().from(authSessions).where(eq(authSessions.tokenHash, hashSessionToken(first)));
    expect(row).toBeDefined();
  });
});

describe("malformed login requests count toward the limit (SEC-6)", () => {
  const raw = (handler: ReturnType<typeof loginRoute>, body: string, contentType = "application/json", address = "198.51.100.40") =>
    handler(
      new Request("http://steadum.test/api/v1/auth/login", {
        method: "POST",
        headers: { host: "steadum.test", origin: "http://steadum.test", "content-type": contentType, "x-steadum-peer-address": address },
        body,
      }),
      { params: Promise.resolve({}) },
    );

  it.each([
    ["invalid JSON", "{", "application/json", 400],
    ["a body over 64 KB", JSON.stringify({ credential: "a".repeat(70_000) }), "application/json", 413],
    ["a form post", "credential=x", "application/x-www-form-urlencoded", 415],
    ["the wrong shape", JSON.stringify({ token: "x" }), "application/json", 422],
  ])("%s", async (_label, body, contentType, status) => {
    vi.stubEnv("STEADUM_PEER_HEADER", "1");
    vi.stubEnv("STEADUM_TRUSTED_PROXY_IPS", "");
    const address = `198.51.100.${40 + status - 400}`;
    const handler = loginRoute({ verify, limiter: createRateLimiter({ limit: 2, windowMs: 60_000 }) });
    expect((await raw(handler, body, contentType, address)).status).toBe(status);
    expect((await raw(handler, body, contentType, address)).status).toBe(status);
    // Over the limit: refused before the body is read, even a valid sign-in.
    const blocked = await raw(handler, JSON.stringify({ credential: tokenFor({ email: allowed[0] }) }), "application/json", address);
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toEqual({ error: { code: "rate_limited", message: "Too many sign-in attempts. Please wait and try again." } });
    expect((await raw(handler, body, contentType, address)).status).toBe(429);
  });
});
