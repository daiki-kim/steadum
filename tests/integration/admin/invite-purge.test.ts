import { randomUUID } from "node:crypto";

import { inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { adminRoutes } from "@/server/admin";
import { ENDED_INVITE_RETENTION_DAYS, purgeEndedInvites } from "@/server/auth/access";
import { verifyGoogleIdToken } from "@/server/auth/google";
import { issueLoginNonce } from "@/server/auth/login-nonce";
import { createRateLimiter } from "@/server/auth/rate-limit";
import { loginRoute } from "@/server/auth/routes";
import { closeAllDbClients } from "@/server/db/client";
import { invites, users } from "@/server/db/schema";

import { createFakeKey, fakeJwks, googleClaims, signIdToken, TEST_AUDIENCE } from "../../support/auth/fake-google";
import { callAuth } from "../auth/support";
import { closeTestDb, getTestDb, testDatabaseUrl, uniqueTestEmail } from "../../support/db";
import { userWithSession } from "../admin/support";

/**
 * INV-4: the privacy policy says an address typed into an invite that was
 * never used is deleted about ${ENDED_INVITE_RETENTION_DAYS} days after the
 * invite ended (expired or revoked). The purge runs on invite creation and on
 * every successful sign-in, like the expired-session sweep, so it keeps
 * running after the admin's last invite. Used invites stay with the account
 * they registered (deleted with it on withdrawal, INV-2).
 */

const days = (n: number) => sql`now() - make_interval(days => ${n})`;
const ahead = sql`now() + make_interval(days => 3)`;

type Shape = { expiresAt: ReturnType<typeof sql>; revokedAt?: ReturnType<typeof sql>; used?: boolean };

type Tx = Parameters<Parameters<ReturnType<typeof getTestDb>["transaction"]>[0]>[0];
type Db = ReturnType<typeof getTestDb> | Tx;

async function invite(shape: Shape, db: Db = getTestDb()): Promise<string> {
  let usedBy: string | null = null;
  if (shape.used) {
    const [user] = await db.insert(users).values({ googleSub: `sub-${randomUUID()}` }).returning();
    usedBy = user!.id;
  }
  const [row] = await db
    .insert(invites)
    .values({
      tokenHash: `purge-${randomUUID()}`,
      email: uniqueTestEmail("invitee").toLowerCase(),
      expiresAt: shape.expiresAt,
      revokedAt: shape.revokedAt ?? null,
      usedAt: shape.used ? days(40) : null,
      usedBy,
    })
    .returning({ id: invites.id });
  return row!.id;
}

async function remaining(ids: string[], db: Db = getTestDb()): Promise<string[]> {
  const rows = await db.select({ id: invites.id }).from(invites).where(inArray(invites.id, ids));
  return rows.map((row) => row.id);
}

/**
 * One invite of each kind; `gone` are the ones the purge must delete.
 *
 * Other files sign in at the same time, and each sign-in purges too (oldest
 * first, a bounded batch). So the "gone" rows of the route-level tests ended
 * thousands of days ago, at a distance of their own (`farPast`), which puts
 * them at the head of any batch, and each test checks they exist right before
 * its own call. The boundary case (exactly N days) is checked in the direct
 * test, whose rows are inserted in the same transaction as the purge and so
 * are invisible to every other one.
 */
async function fixtures(options: { boundary?: boolean; db?: Db } = {}) {
  const db = options.db ?? getTestDb();
  const N = ENDED_INVITE_RETENTION_DAYS;
  const farPast = N + 5000 + Math.floor(Math.random() * 1000);
  const gone = {
    expiredLongAgo: await invite({ expiresAt: days(options.boundary ? N + 1 : farPast) }, db),
    ...(options.boundary ? { expiredExactlyAtLimit: await invite({ expiresAt: days(N) }, db) } : {}),
    revokedLongAgo: await invite({ expiresAt: days(options.boundary ? N - 5 : farPast + 1), revokedAt: days(options.boundary ? N + 1 : farPast + 2) }, db),
  };
  const kept = {
    expiredRecently: await invite({ expiresAt: days(N - 1) }, db),
    revokedRecently: await invite({ expiresAt: ahead, revokedAt: days(N - 1) }, db),
    active: await invite({ expiresAt: ahead }, db),
    // Used long ago and expired long ago: it registered an account, so it stays with it.
    usedLongAgo: await invite({ expiresAt: days(N + 30), used: true }, db),
  };
  return { gone: Object.values(gone), kept: Object.values(kept) };
}

const admin = adminRoutes();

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

describe("unused invites are deleted ${ENDED_INVITE_RETENTION_DAYS} days after they ended (INV-4)", () => {
  it("purgeEndedInvites deletes only unused invites that expired or were revoked at least that long ago", async () => {
    await getTestDb().transaction(async (tx) => {
      const { gone, kept } = await fixtures({ boundary: true, db: tx });
      await purgeEndedInvites(tx);
      expect(await remaining(gone, tx)).toEqual([]);
      expect((await remaining(kept, tx)).sort()).toEqual([...kept].sort());
    });
  });

  it("creating an invite purges them", async () => {
    const { gone, kept } = await fixtures();
    expect(await remaining(gone), "the fixtures exist before the call").toHaveLength(gone.length);
    const adminEmail = uniqueTestEmail("admin");
    vi.stubEnv("STEADUM_ADMIN_EMAIL", adminEmail);
    const { token } = await userWithSession(adminEmail);
    const response = await callAuth(admin.createInvite, "/api/v1/admin/invites", { session: token, body: {} });
    expect(response.status).toBe(201);
    expect(await remaining(gone)).toEqual([]);
    expect((await remaining(kept)).sort()).toEqual([...kept].sort());
  });

  it("a successful sign-in of any account purges them, through the real login route", async () => {
    const { gone, kept } = await fixtures();
    expect(await remaining(gone), "the fixtures exist before the call").toHaveLength(gone.length);
    const email = uniqueTestEmail("owner");
    vi.stubEnv("STEADUM_ALLOWED_EMAILS", email);
    const key = createFakeKey();
    const loginCookie = "Zm9vYmFyYmF6cXV4MDEyMzQ1Njc4OWFiY2RlZmdoaWo";
    const handler = loginRoute({
      verify: (token: string) => verifyGoogleIdToken(token, { jwks: fakeJwks(key), audience: TEST_AUDIENCE }),
      limiter: createRateLimiter({ limit: 100, windowMs: 60_000 }),
    });
    const credential = signIdToken(key, googleClaims({ sub: `sub-${randomUUID()}`, email, nonce: issueLoginNonce({ cookie: loginCookie }).nonce }));
    const response = await callAuth(handler, "/api/v1/auth/login", { body: { credential }, cookies: { steadum_login: loginCookie } });
    expect(response.status, response.text).toBe(200);
    expect(await remaining(gone)).toEqual([]);
    expect((await remaining(kept)).sort()).toEqual([...kept].sort());
  });
});
