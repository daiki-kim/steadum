import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { verifyGoogleIdToken } from "@/server/auth/google";
import { createRateLimiter } from "@/server/auth/rate-limit";
import { REAUTH_TTL_SECONDS, requireRecentReauth, verifyReauthToken } from "@/server/auth/reauth";
import { REAUTH_MAX_SIGN_IN_AGE_SECONDS, REAUTH_NONCE_TTL_SECONDS } from "@/server/auth/reauth-nonce";
import { devReauthRoute, reauthNonceRoute, reauthRoute } from "@/server/auth/routes";
import { createSession } from "@/server/auth/session";
import { closeAllDbClients } from "@/server/db/client";
import { allowedAccounts, authSessions, users } from "@/server/db/schema";
import { HttpError } from "@/server/http";

import { createFakeKey, fakeJwks, googleClaims, signIdToken, TEST_AUDIENCE } from "../../support/auth/fake-google";
import { closeTestDb, getTestDb, testDatabaseUrl, uniqueTestEmail } from "../../support/db";
import { callAuth, HOST, ORIGIN } from "./support";

const key = createFakeKey();
const verify = (token: string) => verifyGoogleIdToken(token, { jwks: fakeJwks(key), audience: TEST_AUDIENCE });
const reauth = reauthRoute({ verify });
const nonceRoute = reauthNonceRoute();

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
  const email = uniqueTestEmail("reauth");
  const sub = `sub-${randomUUID()}`;
  vi.stubEnv("STEADUM_ALLOWED_EMAILS", email);
  const [user] = await getTestDb().insert(users).values({ googleSub: sub }).returning();
  const session = await getTestDb().transaction((tx) => createSession(tx, user!.id, email));
  return { user: user!, sub, email, ...session };
}

type Me = Awaited<ReturnType<typeof signedIn>>;

/** A nonce issued for this session by `POST /api/v1/auth/reauth-nonce`. */
async function nonceFor(me: { token: string }, route = nonceRoute): Promise<string> {
  const res = await callAuth(route, "/api/v1/auth/reauth-nonce", { session: me.token });
  expect(res.status).toBe(200);
  // A relative validity too, so the browser does not time it with its own (possibly wrong) clock.
  expect(res.json!.expiresInSeconds).toBe(REAUTH_NONCE_TTL_SECONDS);
  return res.json!.nonce as string;
}

/** A Google ID token for this account, carrying `nonce`, issued 10 seconds ago unless overridden. */
const credentialFor = (me: Me, nonce: string | undefined, overrides: Record<string, unknown> = {}) =>
  signIdToken(key, googleClaims({ sub: me.sub, email: me.email, ...(nonce === undefined ? {} : { nonce }), ...overrides }));

async function signInWithGoogle(me: Me, nonce?: string, route = reauth) {
  const credential = credentialFor(me, nonce ?? (await nonceFor(me)));
  return callAuth(route, "/api/v1/auth/reauth", { session: me.token, body: { credential } });
}

const withCookie = (token: string) =>
  new Request(`${ORIGIN}/api/v1/account`, { method: "DELETE", headers: { host: HOST, origin: ORIGIN, cookie: `steadum_session=${token}` } });

describe("POST /api/v1/auth/reauth", () => {
  it("accepts an invited account (on the allowlist, not in the environment) (INV-2)", async () => {
    const me = await signedIn();
    await getTestDb().insert(allowedAccounts).values({ ownerId: me.user.id, email: me.email });
    vi.stubEnv("STEADUM_ALLOWED_EMAILS", uniqueTestEmail("admin"));
    expect((await signInWithGoogle(me)).status).toBe(200);
  });

  it("refuses a Google sign-in whose address is in neither the environment nor, for this account, the allowlist (INV-2)", async () => {
    // The session signed in with an environment address; the account's Google address has changed since.
    const me = await signedIn();
    const changed = { ...me, email: uniqueTestEmail("changed") };
    const res = await signInWithGoogle(changed);
    expect(res.status).toBe(403);
    expect(res.json?.error.code).toBe("access_denied");
    // The same sign-in passes once the account is on the allowlist, so the refusal was that check.
    await getTestDb().insert(allowedAccounts).values({ ownerId: me.user.id, email: me.email });
    expect((await signInWithGoogle(changed)).status).toBe(200);
  });

  it("issues a short-lived token after a fresh Google sign-in as the same account", async () => {
    const me = await signedIn();
    const res = await signInWithGoogle(me);
    expect(res.status).toBe(200);
    const { reauthToken, expiresAt } = res.json as { reauthToken: string; expiresAt: string };
    const ttl = new Date(expiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan((REAUTH_TTL_SECONDS - 5) * 1000);
    expect(ttl).toBeLessThanOrEqual(REAUTH_TTL_SECONDS * 1000);

    const [row] = await getTestDb().select().from(authSessions).where(eq(authSessions.id, me.sessionId));
    expect(row!.reauthenticatedAt).not.toBeNull();

    await expect(requireRecentReauth(withCookie(me.token), reauthToken)).resolves.toBeUndefined();
  });

  it("rejects a Google sign-in as a different account with the common rejection", async () => {
    const me = await signedIn();
    const res = await callAuth(reauth, "/api/v1/auth/reauth", {
      session: me.token,
      body: { credential: signIdToken(key, googleClaims({ email: me.email, nonce: await nonceFor(me) })) },
    });
    expect(res.status).toBe(403);
    expect(res.json?.error.code).toBe("access_denied");
  });

  it("limits failed attempts per user: after the limit even the right account gets 429", async () => {
    const me = await signedIn();
    const limited = reauthRoute({ verify, limiter: createRateLimiter({ limit: 2, windowMs: 60_000 }) });
    const nonce = await nonceFor(me);
    const wrong = () => signIdToken(key, googleClaims({ email: me.email, nonce }));
    for (let i = 0; i < 2; i += 1) {
      expect((await callAuth(limited, "/api/v1/auth/reauth", { session: me.token, body: { credential: wrong() } })).status).toBe(403);
    }
    const res = await signInWithGoogle(me, nonce, limited);
    expect(res.status).toBe(429);
    expect(res.json?.error.code).toBe("rate_limited");

    // Another user is not affected.
    const other = await signedIn();
    const ok = await signInWithGoogle(other, undefined, limited);
    expect(ok.status).toBe(200);
  });

  it("requires a session", async () => {
    const res = await callAuth(reauth, "/api/v1/auth/reauth", { body: { credential: "x" } });
    expect(res.status).toBe(401);
    expect((await callAuth(nonceRoute, "/api/v1/auth/reauth-nonce", {})).status).toBe(401);
  });

  it("reauth-nonce refuses another origin (csrf_failed) and issues nothing", async () => {
    const me = await signedIn();
    for (const origin of ["https://evil.example", false] as const) {
      const res = await callAuth(nonceRoute, "/api/v1/auth/reauth-nonce", { session: me.token, origin });
      expect(res.status).toBe(403);
      expect(res.json?.error.code).toBe("csrf_failed");
      expect(res.json?.nonce).toBeUndefined();
    }
  });
});

describe("POST /api/v1/auth/reauth: the Google sign-in must be fresh (spec 12.3, GAP-6)", () => {
  const denied = (res: { status: number; json?: Record<string, unknown> }) => {
    expect(res.status).toBe(403);
    expect((res.json as { error: { code: string } }).error.code).toBe("access_denied");
  };

  it("refuses the token of an earlier sign-in (iat older than the limit) and leaves the session un-reauthenticated", async () => {
    const me = await signedIn();
    const now = Math.floor(Date.now() / 1000);
    // What the browser still has from the login 10 minutes ago: valid for Google (exp ahead), but not fresh.
    const credential = credentialFor(me, await nonceFor(me), { iat: now - 600, exp: now + 3000 });
    denied(await callAuth(reauth, "/api/v1/auth/reauth", { session: me.token, body: { credential } }));
    // No iat at all is not fresh either.
    const noIat = googleClaims({ sub: me.sub, email: me.email, nonce: await nonceFor(me) });
    delete noIat.iat;
    denied(await callAuth(reauth, "/api/v1/auth/reauth", { session: me.token, body: { credential: signIdToken(key, noIat) } }));

    const [row] = await getTestDb().select().from(authSessions).where(eq(authSessions.id, me.sessionId));
    expect(row!.reauthenticatedAt).toBeNull();
  });

  it(`accepts iat exactly ${REAUTH_MAX_SIGN_IN_AGE_SECONDS} seconds old and slightly in the future, not one second older`, async () => {
    const at = Math.floor(Date.now() / 1000) * 1000;
    const pinned = reauthRoute({ verify, now: () => at });
    const nowSec = at / 1000;
    const me = await signedIn();
    const attempt = async (iat: number) =>
      callAuth(pinned, "/api/v1/auth/reauth", { session: me.token, body: { credential: credentialFor(me, await nonceFor(me), { iat }) } });

    denied(await attempt(nowSec - REAUTH_MAX_SIGN_IN_AGE_SECONDS - 1));
    expect((await attempt(nowSec - REAUTH_MAX_SIGN_IN_AGE_SECONDS)).status).toBe(200);
    // Google's clock a little ahead of ours (within the verifier's 60 seconds).
    expect((await attempt(nowSec + 30)).status).toBe(200);
  });

  it("refuses a token without the nonce, with a tampered nonce, or with another session's nonce", async () => {
    const me = await signedIn();
    denied(await callAuth(reauth, "/api/v1/auth/reauth", { session: me.token, body: { credential: credentialFor(me, undefined) } }));

    const nonce = await nonceFor(me);
    const tampered = `${nonce.slice(0, -2)}${nonce.endsWith("AA") ? "BB" : "AA"}`;
    denied(await signInWithGoogle(me, tampered));
    denied(await signInWithGoogle(me, "made-up"));

    // Another device of the same user: its nonce is not this session's.
    const otherDevice = await getTestDb().transaction((tx) => createSession(tx, me.user.id, me.email));
    denied(await signInWithGoogle(me, await nonceFor({ token: otherDevice.token })));

    // The nonce was not used up by the refusals.
    expect((await signInWithGoogle(me, nonce)).status).toBe(200);
  });

  it("uses a nonce once: the same token or another token with the same nonce is refused after a success", async () => {
    const me = await signedIn();
    const nonce = await nonceFor(me);
    const credential = credentialFor(me, nonce);
    expect((await callAuth(reauth, "/api/v1/auth/reauth", { session: me.token, body: { credential } })).status).toBe(200);
    denied(await callAuth(reauth, "/api/v1/auth/reauth", { session: me.token, body: { credential } }));
    denied(await signInWithGoogle(me, nonce));
    // A new nonce works again.
    expect((await signInWithGoogle(me)).status).toBe(200);
  });

  it("lets only one of two simultaneous uses of the same nonce through", async () => {
    const me = await signedIn();
    const credential = credentialFor(me, await nonceFor(me));
    const send = () => callAuth(reauth, "/api/v1/auth/reauth", { session: me.token, body: { credential } });
    // Another transaction holds the session row, so both requests are in flight past their reads
    // (or waiting on the row) before either commits: the race happens every time, not by chance.
    // The routes' connections are told apart by application_name (lessons: B-050).
    const appName = `gap6-concurrent-${randomUUID()}`;
    const url = new URL(testDatabaseUrl());
    url.searchParams.set("application_name", appName);
    vi.stubEnv("DATABASE_URL", url.toString());
    const holder = postgres(testDatabaseUrl(), { max: 1, onnotice: () => undefined });
    const watcher = postgres(testDatabaseUrl(), { max: 1, onnotice: () => undefined });
    try {
      // The promise is wrapped: returning it bare would make the holder wait for it before committing.
      const { both } = await holder.begin(async (tx) => {
        await tx`SELECT 1 FROM auth_sessions WHERE id = ${me.sessionId} FOR UPDATE`;
        const both = Promise.all([send(), send()]);
        for (let i = 0; ; i += 1) {
          const [row] = await watcher<{ n: number }[]>`
            SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = ${appName} AND wait_event_type = 'Lock'`;
          if (row?.n === 2) break;
          if (i > 500) throw new Error("the two re-authentications never both waited on the session row");
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        return { both };
      });
      const statuses = await both;
      expect(statuses.map((res) => res.status).sort()).toEqual([200, 403]);
    } finally {
      await Promise.all([holder.end(), watcher.end()]);
      vi.stubEnv("DATABASE_URL", testDatabaseUrl());
    }
  });

  it(`refuses a nonce older than ${REAUTH_NONCE_TTL_SECONDS} seconds`, async () => {
    const me = await signedIn();
    const issuedAt = Date.now();
    const nonce = await nonceFor(me, reauthNonceRoute({ now: () => issuedAt - REAUTH_NONCE_TTL_SECONDS * 1000 - 1000 }));
    denied(await signInWithGoogle(me, nonce));
    const justInTime = await nonceFor(me, reauthNonceRoute({ now: () => issuedAt - REAUTH_NONCE_TTL_SECONDS * 1000 + 5000 }));
    expect((await signInWithGoogle(me, justInTime)).status).toBe(200);
  });

  it("dev-reauth still needs no Google token or nonce", async () => {
    const me = await signedIn();
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DEV_LOGIN", "1");
    const res = await callAuth(devReauthRoute, "/api/v1/auth/dev-reauth", { session: me.token });
    expect(res.status).toBe(200);
    expect(verifyReauthToken(res.json?.reauthToken, { userId: me.user.id, sessionId: me.sessionId })).toBe(true);
  });
});

describe("verifyReauthToken / requireRecentReauth", () => {
  it("rejects an expired, tampered or foreign-session token", async () => {
    const me = await signedIn();
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DEV_LOGIN", "1");
    const res = await callAuth(devReauthRoute, "/api/v1/auth/dev-reauth", { session: me.token });
    expect(res.status).toBe(200);
    const token = res.json?.reauthToken as string;
    const binding = { userId: me.user.id, sessionId: me.sessionId };

    expect(verifyReauthToken(token, binding)).toBe(true);
    expect(verifyReauthToken(token, { ...binding, now: Date.now() + (REAUTH_TTL_SECONDS + 1) * 1000 })).toBe(false);
    expect(verifyReauthToken(`${token.slice(0, -2)}xx`, binding)).toBe(false);
    expect(verifyReauthToken(token, { ...binding, sessionId: randomUUID() })).toBe(false);
    expect(verifyReauthToken(token, { ...binding, userId: randomUUID() })).toBe(false);
    expect(verifyReauthToken("", binding)).toBe(false);

    const otherSession = await getTestDb().transaction((tx) => createSession(tx, me.user.id, me.email));
    await expect(requireRecentReauth(withCookie(otherSession.token), token)).rejects.toMatchObject({
      status: 403,
      code: "reauth_required",
    });
    await expect(requireRecentReauth(withCookie(me.token), undefined)).rejects.toBeInstanceOf(HttpError);
  });

  it("dev-reauth is 404 when development login is off", async () => {
    const me = await signedIn();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DEV_LOGIN", "1");
    vi.stubEnv("SESSION_SECRET", "0123456789abcdef".repeat(4));
    const res = await callAuth(devReauthRoute, "/api/v1/auth/dev-reauth", { session: me.token });
    expect(res.status).toBe(404);
  });
});
