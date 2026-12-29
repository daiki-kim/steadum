import { randomUUID } from "node:crypto";

import { inArray, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { adminRoutes } from "@/server/admin";
import { ENDED_INVITE_RETENTION_DAYS, purgeEndedInvites } from "@/server/auth/access";
import { verifyGoogleIdToken } from "@/server/auth/google";
import { issueLoginNonce } from "@/server/auth/login-nonce";
import { createRateLimiter } from "@/server/auth/rate-limit";
import { loginRoute } from "@/server/auth/routes";
import type { Database } from "@/server/db/client";
import { invites, users } from "@/server/db/schema";

import { createFakeKey, fakeJwks, googleClaims, signIdToken, TEST_AUDIENCE } from "../../support/auth/fake-google";
import { callAuth } from "../auth/support";
import { uniqueTestEmail } from "../../support/db";
import { dedicatedDatabase } from "../support/dedicated-database";
import { userWithSession } from "../admin/support";

/**
 * INV-4: the privacy policy says an address typed into an invite that was
 * never used is deleted about ${ENDED_INVITE_RETENTION_DAYS} days after the
 * invite ended (expired or revoked). The purge runs on invite creation and on
 * every successful sign-in, like the expired-session sweep, so it keeps
 * running after the admin's last invite. Used invites stay with the account
 * they registered (deleted with it on withdrawal, INV-2).
 *
 * The purge deletes every owner's ended invites, and every sign-in of every
 * integration file runs it. In the run's shared database another file's
 * sign-in deleted these fixtures before the call under test (FIX-35), and a
 * test could not tell its own call's purge from another file's. So this file
 * has a database of its own: only its own calls purge.
 */

const testDb = dedicatedDatabase();

// dedicatedDatabase hands back DATABASE_URL only; the admin and allowlist stubs below are this file's to undo.
afterAll(() => vi.unstubAllEnvs());

const days = (n: number) => sql`now() - make_interval(days => ${n})`;
const ahead = sql`now() + make_interval(days => 3)`;

type Shape = { expiresAt: ReturnType<typeof sql>; revokedAt?: ReturnType<typeof sql>; used?: boolean };

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Db = Database | Tx;

async function invite(db: Db, shape: Shape): Promise<string> {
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

async function remaining(ids: string[], db: Db = testDb.db()): Promise<string[]> {
  const rows = await db.select({ id: invites.id }).from(invites).where(inArray(invites.id, ids));
  return rows.map((row) => row.id);
}

/** One invite of each kind, boundaries included; `gone` are the ones the purge must delete. */
async function fixtures(db: Db = testDb.db()) {
  const N = ENDED_INVITE_RETENTION_DAYS;
  const gone = {
    expiredLongAgo: await invite(db, { expiresAt: days(N + 1) }),
    expiredExactlyAtLimit: await invite(db, { expiresAt: days(N) }),
    // Expired N - 5 days ago, but revoked before that: it ended when it was revoked.
    revokedLongAgo: await invite(db, { expiresAt: days(N - 5), revokedAt: days(N + 1) }),
  };
  const kept = {
    expiredRecently: await invite(db, { expiresAt: days(N - 1) }),
    revokedRecently: await invite(db, { expiresAt: ahead, revokedAt: days(N - 1) }),
    active: await invite(db, { expiresAt: ahead }),
    // Used long ago and expired long ago: it registered an account, so it stays with it.
    usedLongAgo: await invite(db, { expiresAt: days(N + 30), used: true }),
  };
  return { gone: Object.values(gone), kept: Object.values(kept) };
}

const admin = adminRoutes();

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe(`unused invites are deleted ${ENDED_INVITE_RETENTION_DAYS} days after they ended (INV-4)`, () => {
  it("purgeEndedInvites deletes only unused invites that expired or were revoked at least that long ago", async () => {
    await testDb.db().transaction(async (tx) => {
      const { gone, kept } = await fixtures(tx);
      await purgeEndedInvites(tx);
      expect(await remaining(gone, tx)).toEqual([]);
      expect((await remaining(kept, tx)).sort()).toEqual([...kept].sort());
    });
  });

  it("creating an invite purges them", async () => {
    // The admin signs in first: that sign-in purges too, so with the fixtures
    // already there this test would pass with no purge in createInvite.
    const adminEmail = uniqueTestEmail("admin");
    vi.stubEnv("STEADUM_ADMIN_EMAIL", adminEmail);
    const { token } = await userWithSession(adminEmail, { db: testDb.db() });
    const { gone, kept } = await fixtures();
    expect(await remaining(gone), "the fixtures exist before the call").toHaveLength(gone.length);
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
