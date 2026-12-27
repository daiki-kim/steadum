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

async function invite(shape: Shape): Promise<string> {
  const db = getTestDb();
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

async function remaining(ids: string[]): Promise<string[]> {
  const rows = await getTestDb().select({ id: invites.id }).from(invites).where(inArray(invites.id, ids));
  return rows.map((row) => row.id);
}

/** One invite of each kind; `gone` are the ones the purge must delete. */
async function fixtures() {
  const N = ENDED_INVITE_RETENTION_DAYS;
  const gone = {
    expiredLongAgo: await invite({ expiresAt: days(N + 1) }),
    expiredExactlyAtLimit: await invite({ expiresAt: days(N) }),
    revokedLongAgo: await invite({ expiresAt: days(N - 5), revokedAt: days(N + 1) }),
  };
  const kept = {
    expiredRecently: await invite({ expiresAt: days(N - 1) }),
    revokedRecently: await invite({ expiresAt: ahead, revokedAt: days(N - 1) }),
    active: await invite({ expiresAt: ahead }),
    // Used long ago and expired long ago: it registered an account, so it stays with it.
    usedLongAgo: await invite({ expiresAt: days(N + 30), used: true }),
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
    const { gone, kept } = await fixtures();
    await getTestDb().transaction((tx) => purgeEndedInvites(tx));
    expect(await remaining(gone)).toEqual([]);
    expect((await remaining(kept)).sort()).toEqual([...kept].sort());
  });

  it("creating an invite purges them", async () => {
    const { gone, kept } = await fixtures();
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
