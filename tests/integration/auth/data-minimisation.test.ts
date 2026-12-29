import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { sessionAuth } from "@/server/auth";
import { verifyGoogleIdToken } from "@/server/auth/google";
import { issueLoginNonce } from "@/server/auth/login-nonce";
import { createRateLimiter } from "@/server/auth/rate-limit";
import { loginRoute, logoutRoute, sessionRoute } from "@/server/auth/routes";
import { createSession } from "@/server/auth/session";
import { authSessions, users } from "@/server/db/schema";
import { defineRoute, ok } from "@/server/http";

import { createFakeKey, fakeJwks, googleClaims, signIdToken, TEST_AUDIENCE } from "../../support/auth/fake-google";
import { uniqueTestEmail } from "../../support/db";
import { dedicatedDatabase } from "../support/dedicated-database";
import { callAuth, sessionsOf as sessionsIn, sessionTokenFrom, userBySub as userIn } from "./support";

/**
 * SEC-7: the email address is not kept on the user. The verified token's
 * address is written on the session row at sign-in, so it is gone once the
 * user has no session left.
 *
 * Every sign-in deletes other users' expired sessions, and every integration
 * file signs in. In the run's shared database another file's sign-in could
 * sweep this file's expired session first, so the sweep test could not tell
 * its own sign-in's sweep from another file's (FIX-37). So this file has a
 * database of its own: only its own sign-ins sweep.
 */

const testDb = dedicatedDatabase();
const getTestDb = () => testDb.db();
const userBySub = (sub: string) => userIn(sub, getTestDb());
const sessionsOf = (userId: string) => sessionsIn(userId, getTestDb());

// dedicatedDatabase hands back DATABASE_URL only; the allowlist stubs below are this file's to undo.
afterAll(() => vi.unstubAllEnvs());

const key = createFakeKey();
const verify = (token: string) => verifyGoogleIdToken(token, { jwks: fakeJwks(key), audience: TEST_AUDIENCE });
const LOGIN_COOKIE = "Zm9vYmFyYmF6cXV4MDEyMzQ1Njc4OWFiY2RlZmdoaWo";
const login = (claims: { sub: string; email: string }) =>
  callAuth(loginRoute({ verify, limiter: createRateLimiter({ limit: 100, windowMs: 60_000 }) }), "/api/v1/auth/login", {
    body: { credential: signIdToken(key, googleClaims({ nonce: issueLoginNonce({ cookie: LOGIN_COOKIE }).nonce, ...claims })) },
    cookies: { steadum_login: LOGIN_COOKIE },
  });

const LISTED = "allowed_accounts";

const whoami = defineRoute({ auth: sessionAuth, handler: async ({ user }) => ok({ id: user.id }) });

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

async function columnsOf(table: string): Promise<string[]> {
  const rows = await getTestDb().execute<{ column_name: string }>(
    sql`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ${table} ORDER BY column_name`,
  );
  return rows.map((row) => row.column_name);
}

/** The tables (by name) holding a row whose text form contains `needle`, ignoring case: every table, every column. */
async function tablesContaining(needle: string): Promise<string[]> {
  const db = getTestDb();
  const tables = await db.execute<{ table_name: string }>(
    sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`,
  );
  const found: string[] = [];
  for (const { table_name } of tables) {
    const [row] = await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM ${sql.identifier(table_name)} AS t WHERE t::text ILIKE ${`%${needle}%`}`,
    );
    if (row!.n > 0) found.push(table_name);
  }
  return found;
}

describe("data minimisation (SEC-7)", () => {
  it("keeps only the id, the Google sub and the creation time on users; sessions and profiles hold nothing unused", async () => {
    expect(await columnsOf("users")).toEqual(["created_at", "google_sub", "id"]);
    expect(await columnsOf("auth_sessions")).toEqual(["created_at", "email", "expires_at", "id", "owner_id", "reauthenticated_at", "token_hash"]);
    expect(await columnsOf("profiles")).not.toContain("display_name");
    // INV-2: the allowlist keeps the address the admin sees with the date, nothing else; invites keep no account data.
    expect(await columnsOf("allowed_accounts")).toEqual(["created_at", "email", "owner_id"]);
    expect(await columnsOf("invites")).toEqual(["created_at", "email", "expires_at", "id", "revoked_at", "token_hash", "used_at", "used_by", "version"]);
  });

  it("writes the token's email on the session row, never on the user, and each session keeps the address it signed in with", async () => {
    const sub = `sub-${randomUUID()}`;
    const first = uniqueTestEmail("first");
    const second = first.toUpperCase();
    vi.stubEnv("STEADUM_ALLOWED_EMAILS", first);

    const one = await login({ sub, email: first });
    const two = await login({ sub, email: second });
    expect(one.status).toBe(200);
    expect(two.json?.user).toEqual({ id: one.json?.user.id, email: second });

    const user = await userBySub(sub);
    expect(Object.keys(user!).sort()).toEqual(["createdAt", "googleSub", "id"]);
    const sessions = await sessionsOf(user!.id);
    expect(sessions.map((row) => row.email).sort()).toEqual([second, first].sort());

    // The settings screen reads the address of its own session.
    for (const [response, email] of [[one, first], [two, second]] as const) {
      const me = await callAuth(sessionRoute, "/api/v1/auth/session", { method: "GET", session: sessionTokenFrom(response.headers) });
      expect(me.json).toEqual({ user: { id: user!.id, email, isAdmin: false } });
    }
  });

  it("checks access on every request: the session's address in the environment, or the account on the allowlist", async () => {
    const kept = uniqueTestEmail("kept");
    const dropped = uniqueTestEmail("dropped");
    vi.stubEnv("STEADUM_ALLOWED_EMAILS", `${kept},${dropped}`);
    // A sign-in through the login route records the account on the allowlist (the environment is its first registration).
    const recorded = sessionTokenFrom((await login({ sub: `sub-${randomUUID()}`, email: dropped })).headers);
    // A session written without that record (an account from before INV-2 that has not signed in since).
    const [user] = await getTestDb().insert(users).values({ googleSub: `sub-${randomUUID()}` }).returning();
    const unrecorded = (await getTestDb().transaction((tx) => createSession(tx, user!.id, dropped))).token;
    const keptToken = sessionTokenFrom((await login({ sub: `sub-${randomUUID()}`, email: kept })).headers);

    vi.stubEnv("STEADUM_ALLOWED_EMAILS", kept);
    expect((await callAuth(whoami, "/x", { method: "GET", session: keptToken })).status).toBe(200);
    expect((await callAuth(whoami, "/x", { method: "GET", session: recorded })).status).toBe(200);
    expect((await callAuth(whoami, "/x", { method: "GET", session: unrecorded })).status).toBe(401);
  });

  it("a sign-in by anyone deletes other users' expired sessions, so an expired session does not keep its address", async () => {
    const a = { sub: `sub-${randomUUID()}`, email: uniqueTestEmail("expired-a") };
    const b = { sub: `sub-${randomUUID()}`, email: uniqueTestEmail("signs-in-b") };
    vi.stubEnv("STEADUM_ALLOWED_EMAILS", `${a.email},${b.email}`);
    expect((await login(a)).status).toBe(200);
    const userA = await userBySub(a.sub);
    // Expired a minute ago; no other file's sign-in reaches this database, so only b's sign-in can delete it.
    await getTestDb().update(authSessions).set({ expiresAt: sql`now() - interval '1 minute'` }).where(eq(authSessions.ownerId, userA!.id));
    expect(await sessionsOf(userA!.id), "the expired session exists before b signs in").toHaveLength(1);

    expect((await login(b)).status).toBe(200);
    expect(await sessionsOf(userA!.id)).toEqual([]);
    // Only the allowlist entry keeps it, until the account is withdrawn.
    expect(await tablesContaining(a.email)).toEqual([LISTED]);
  });

  it("stores the address on the session and the allowlist only; signing out removes the session's copy, withdrawal the last one", async () => {
    const sub = `sub-${randomUUID()}`;
    const email = uniqueTestEmail("last-copy");
    vi.stubEnv("STEADUM_ALLOWED_EMAILS", email);
    const res = await login({ sub, email });
    expect(res.status).toBe(200);
    // The detector finds the address where it is (it would pass vacuously otherwise).
    expect(await tablesContaining(email)).toEqual([LISTED, "auth_sessions"]);

    const out = await callAuth(logoutRoute, "/api/v1/auth/logout", { session: sessionTokenFrom(res.headers) });
    expect(out.status).toBe(204);
    // Spec 4.4: the admin sees the allowlist's addresses, so the entry stays while the account exists.
    expect(await tablesContaining(email)).toEqual([LISTED]);
    const user = await userBySub(sub);
    expect(user).toBeDefined();

    await getTestDb().delete(users).where(eq(users.id, user!.id));
    expect(await tablesContaining(email)).toEqual([]);
  });
});
