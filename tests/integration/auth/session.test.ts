import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createSession, resolveSessionToken } from "@/server/auth/session";
import { sessionAuth } from "@/server/auth";
import { devLoginRoute, logoutRoute, sessionRoute } from "@/server/auth/routes";
import { closeAllDbClients } from "@/server/db/client";
import { authSessions, users } from "@/server/db/schema";
import { defineRoute, ok } from "@/server/http";

import { closeTestDb, getTestDb, testDatabaseUrl, uniqueTestEmail } from "../../support/db";
import { callAuth, sessionsOf, sessionTokenFrom } from "./support";

beforeAll(() => {
  vi.stubEnv("DATABASE_URL", testDatabaseUrl());
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await closeAllDbClients();
  await closeTestDb();
});

async function signedIn() {
  const email = uniqueTestEmail("session");
  vi.stubEnv("STEADUM_ALLOWED_EMAILS", email);
  const [user] = await getTestDb()
    .insert(users)
    .values({ googleSub: `sub-${randomUUID()}` })
    .returning();
  const { token } = await getTestDb().transaction((tx) => createSession(tx, user!.id, email));
  return { user: user!, email, token };
}

const whoami = defineRoute({ auth: sessionAuth, handler: async ({ user }) => ok({ id: user.id }) });
const poke = defineRoute({ auth: sessionAuth, handler: async ({ user }) => ok({ id: user.id }) });

describe("sessionAuth", () => {
  it("resolves the user from the session cookie", async () => {
    const { user, token } = await signedIn();
    const res = await callAuth(whoami, "/api/v1/whoami", { method: "GET", session: token });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ id: user.id });
  });

  it("answers 401 without a cookie, with an unknown token and with an expired session", async () => {
    expect((await callAuth(whoami, "/x", { method: "GET" })).status).toBe(401);
    expect((await callAuth(whoami, "/x", { method: "GET", session: "unknown-token" })).status).toBe(401);

    const { user, token } = await signedIn();
    await getTestDb()
      .update(authSessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(authSessions.ownerId, user.id));
    const res = await callAuth(whoami, "/x", { method: "GET", session: token });
    expect(res.status).toBe(401);
    expect(res.json?.error.code).toBe("unauthenticated");
  });

  it("answers 403 csrf_failed to a body-less POST with a foreign or missing Origin, even with a valid cookie", async () => {
    const { token } = await signedIn();
    for (const origin of ["https://evil.example", false] as const) {
      const res = await callAuth(poke, "/x", { method: "POST", session: token, origin });
      expect(res.status).toBe(403);
      expect(res.json?.error.code).toBe("csrf_failed");
    }
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      expect((await callAuth(poke, "/x", { method, session: token, origin: "https://evil.example" })).status).toBe(403);
    }
    expect((await callAuth(poke, "/x", { method: "POST", session: token })).status).toBe(200);
  });

  it("drops the sessions of a user who was removed from the allow-list", async () => {
    const { token } = await signedIn();
    vi.stubEnv("STEADUM_ALLOWED_EMAILS", uniqueTestEmail("someone-else"));
    expect((await callAuth(whoami, "/x", { method: "GET", session: token })).status).toBe(401);
    expect(await resolveSessionToken(token)).toEqual({ state: "expired" });
  });

  it("resolveSessionToken tells a missing cookie apart from an expired or revoked one", async () => {
    expect(await resolveSessionToken(undefined)).toEqual({ state: "none" });
    expect(await resolveSessionToken("revoked")).toEqual({ state: "expired" });
    const { user, token } = await signedIn();
    expect(await resolveSessionToken(token)).toMatchObject({ state: "active", userId: user.id });
  });
});

describe("GET /api/v1/auth/session", () => {
  it("returns the signed-in user's id and the email this session signed in with", async () => {
    const { user, email, token } = await signedIn();
    const res = await callAuth(sessionRoute, "/api/v1/auth/session", { method: "GET", session: token });
    expect(res.status).toBe(200);
    // A STEADUM_ALLOWED_EMAILS address has no admin rights (INV-2); the invite tests cover the admin.
    expect(res.json).toEqual({ user: { id: user.id, email, isAdmin: false } });
  });
});

describe("POST /api/v1/auth/logout", () => {
  it("revokes the session and clears the cookie; the old cookie is then rejected", async () => {
    const { user, email, token } = await signedIn();
    const other = await getTestDb().transaction((tx) => createSession(tx, user.id, email));

    const res = await callAuth(logoutRoute, "/api/v1/auth/logout", { session: token });
    expect(res.status).toBe(204);
    const cleared = res.headers.getSetCookie().find((value) => value.startsWith("steadum_session="));
    expect(cleared).toMatch(/^steadum_session=;/);
    expect(cleared).toMatch(/Max-Age=0/);

    const remaining = await sessionsOf(user.id);
    expect(remaining).toHaveLength(1); // only this device signs out
    expect((await callAuth(whoami, "/x", { method: "GET", session: token })).status).toBe(401);
    expect((await callAuth(whoami, "/x", { method: "GET", session: other.token })).status).toBe(200);
  });

  it("clears the cookie and deletes the row for an expired session too, and answers 204 without any cookie", async () => {
    const { user, token } = await signedIn();
    await getTestDb()
      .update(authSessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(authSessions.ownerId, user.id));
    const res = await callAuth(logoutRoute, "/api/v1/auth/logout", { session: token });
    expect(res.status).toBe(204);
    expect(res.headers.getSetCookie().find((value) => value.startsWith("steadum_session="))).toMatch(/Max-Age=0/);
    expect(await sessionsOf(user.id)).toHaveLength(0);

    const none = await callAuth(logoutRoute, "/api/v1/auth/logout");
    expect(none.status).toBe(204);
    expect(none.headers.getSetCookie().some((value) => value.startsWith("steadum_session=;"))).toBe(true);
  });

  it("is protected by the Origin check", async () => {
    const { user, token } = await signedIn();
    const res = await callAuth(logoutRoute, "/api/v1/auth/logout", { session: token, origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect(await sessionsOf(user.id)).toHaveLength(1);
  });
});

describe("POST /api/v1/auth/dev-login", () => {
  it("signs in as the first allow-listed email when NODE_ENV is not production and DEV_LOGIN=1", async () => {
    const email = uniqueTestEmail("dev");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DEV_LOGIN", "1");
    vi.stubEnv("STEADUM_ALLOWED_EMAILS", `${email},${uniqueTestEmail("other")}`);
    const res = await callAuth(devLoginRoute, "/api/v1/auth/dev-login");
    expect(res.status).toBe(200);
    expect(res.json?.user.email).toBe(email);
    const token = sessionTokenFrom(res.headers)!;
    expect((await callAuth(whoami, "/x", { method: "GET", session: token })).json).toEqual({ id: res.json?.user.id });

    const again = await callAuth(devLoginRoute, "/api/v1/auth/dev-login");
    expect(again.json?.user.id).toBe(res.json?.user.id);
  });

  it.each([
    ["production with DEV_LOGIN=1", "production", "1"],
    ["development without DEV_LOGIN", "development", ""],
  ])("is 404 in %s", async (_label, nodeEnv, devLogin) => {
    vi.stubEnv("NODE_ENV", nodeEnv);
    vi.stubEnv("DEV_LOGIN", devLogin);
    vi.stubEnv("SESSION_SECRET", "0123456789abcdef".repeat(4));
    vi.stubEnv("STEADUM_ALLOWED_EMAILS", uniqueTestEmail("dev"));
    const res = await callAuth(devLoginRoute, "/api/v1/auth/dev-login");
    expect(res.status).toBe(404);
    expect(res.json).toEqual({ error: { code: "not_found", message: "Resource not found." } });
    expect(res.headers.getSetCookie()).toEqual([]);
  });
});
