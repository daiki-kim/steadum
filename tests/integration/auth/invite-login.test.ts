import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { adminRoutes } from "@/server/admin";
import { sessionAuth } from "@/server/auth";
import { verifyGoogleIdToken } from "@/server/auth/google";
import { hashInviteToken, INVITE_COOKIE_MAX_AGE_SECONDS } from "@/server/auth/invite-token";
import { issueLoginNonce } from "@/server/auth/login-nonce";
import { createRateLimiter, type RateLimiter } from "@/server/auth/rate-limit";
import { inviteCookieRoute, loginRoute, sessionRoute } from "@/server/auth/routes";
import { closeAllDbClients } from "@/server/db/client";
import { allowedAccounts, authSessions, invites, users } from "@/server/db/schema";
import { defineRoute, ok } from "@/server/http";

import { createFakeKey, fakeJwks, googleClaims, signIdToken, TEST_AUDIENCE } from "../../support/auth/fake-google";
import { closeTestDb, getTestDb, testDatabaseUrl, uniqueTestEmail } from "../../support/db";
import { allowlistRow, inviteRow, userWithSession } from "../admin/support";
import { callAuth, sessionTokenFrom, userBySub } from "./support";

/**
 * Spec 2.3 / 4.1 / 4.4 (INV-2): an invite link carries its token through
 * Google sign-in (the invite cookie) to account creation; used, expired,
 * revoked and address-mismatched invites get the same refusal as an account
 * that is not on the allowlist.
 */

const key = createFakeKey();
const verify = (token: string) => verifyGoogleIdToken(token, { jwks: fakeJwks(key), audience: TEST_AUDIENCE });
const LOGIN_COOKIE = "Zm9vYmFyYmF6cXV4MDEyMzQ1Njc4OWFiY2RlZmdoaWo";
const DENIED = { error: { code: "access_denied", message: "Sign-in was not accepted." } };

const loose = () => createRateLimiter({ limit: 1000, windowMs: 60_000 });
const route = (inviteLimiter: RateLimiter = loose()) => loginRoute({ verify, limiter: loose(), inviteLimiter });
const credential = (claims: { sub: string; email: string }) =>
  signIdToken(key, googleClaims({ nonce: issueLoginNonce({ cookie: LOGIN_COOKIE }).nonce, ...claims }));
/** A Google sign-in from a browser holding `invite` (the invite cookie), if given. */
const login = (claims: { sub: string; email: string }, invite?: string, handler = route()) =>
  callAuth(handler, "/api/v1/auth/login", {
    body: { credential: credential(claims) },
    cookies: { steadum_login: LOGIN_COOKIE, ...(invite === undefined ? {} : { steadum_invite: invite }) },
  });

const whoami = defineRoute({ auth: sessionAuth, handler: async ({ user }) => ok({ id: user.id }) });
const admin = adminRoutes();
let adminEmail: string;
let adminToken: string;

/** Issues an invite through the admin API; returns its id and the raw token from the link. */
async function issueInvite(email?: string | null): Promise<{ id: string; token: string }> {
  const res = await callAuth(admin.createInvite, "/api/v1/admin/invites", { session: adminToken, body: email === undefined ? {} : { email } });
  expect(res.status).toBe(201);
  const path = res.json!.path as string;
  return { id: res.json!.invite.id as string, token: path.split("#")[1]! };
}

const newcomer = (label = "invitee") => ({ sub: `sub-${randomUUID()}`, email: uniqueTestEmail(label) });

beforeAll(() => {
  vi.stubEnv("DATABASE_URL", testDatabaseUrl());
});

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  adminEmail = uniqueTestEmail("admin");
  vi.stubEnv("STEADUM_ADMIN_EMAIL", adminEmail);
  vi.stubEnv("STEADUM_ALLOWED_EMAILS", uniqueTestEmail("bootstrap"));
  adminToken = (await userWithSession(adminEmail)).token;
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await closeAllDbClients();
  await closeTestDb();
});

describe("POST /api/v1/auth/invite { token } (the /invite page hands the link's token over)", () => {
  const handOver = (body: unknown, headers: Record<string, string> = {}) =>
    callAuth(inviteCookieRoute, "/api/v1/auth/invite", { body, headers });

  it("keeps the token in an httpOnly cookie, without looking it up", async () => {
    const token = "A".repeat(20) + "b".repeat(23);
    const res = await handOver({ token });
    expect(res.status).toBe(204);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.getSetCookie()).toEqual([`steadum_invite=${token}; Path=/; Max-Age=${INVITE_COOKIE_MAX_AGE_SECONDS}; HttpOnly; SameSite=Lax`]);
  });

  it("answers a token without the token's shape the same way and sets no cookie", async () => {
    for (const token of ["short", "x".repeat(44), "A".repeat(42) + "!", "", 42, null]) {
      const res = await handOver({ token });
      expect(res.status, String(token)).toBe(204);
      expect(res.text).toBe("");
      expect(res.headers.getSetCookie()).toEqual([]);
    }
  });

  it("refuses a cross-site post, a non-JSON body and an oversized one", async () => {
    const token = "A".repeat(43);
    expect((await callAuth(inviteCookieRoute, "/api/v1/auth/invite", { body: { token }, origin: "https://evil.example" })).status).toBe(403);
    const form = await inviteCookieRoute(
      new Request("http://steadum.test/api/v1/auth/invite", { method: "POST", headers: { host: "steadum.test", origin: "http://steadum.test", "content-type": "text/plain" }, body: JSON.stringify({ token }) }),
      { params: Promise.resolve({}) },
    );
    expect(form.status).toBe(415);
    expect(form.headers.getSetCookie()).toEqual([]);
    expect((await handOver({ token, pad: "x".repeat(2000) })).status).toBe(413);
  });
});

describe("signing in with an invite (POST /api/v1/auth/login)", () => {
  it("creates the account, puts it on the allowlist and uses the invite up", async () => {
    const { id, token } = await issueInvite();
    const who = newcomer();
    const res = await login(who, token);
    expect(res.status).toBe(200);

    const user = await userBySub(who.sub);
    expect(res.json).toEqual({ user: { id: user!.id, email: who.email } });
    expect((await allowlistRow(user!.id))?.email).toBe(who.email);
    const row = await inviteRow(id);
    expect(row!.usedBy).toBe(user!.id);
    expect(row!.usedAt).not.toBeNull();
    expect(row!.version).toBe(2);
    // The invite cookie is cleared with the session cookie.
    expect(res.headers.getSetCookie()).toContain("steadum_invite=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax");

    // The session passes the per-request allowlist check although the address is not in the environment.
    expect((await callAuth(whoami, "/x", { method: "GET", session: sessionTokenFrom(res.headers) })).status).toBe(200);
    // And the account signs in again later without any invite.
    expect((await login(who)).status).toBe(200);
  });

  it("stores the allowlist address in lower case", async () => {
    const { token } = await issueInvite();
    const who = { sub: `sub-${randomUUID()}`, email: uniqueTestEmail("MiXeD") };
    expect((await login(who, token)).status).toBe(200);
    expect((await allowlistRow((await userBySub(who.sub))!.id))?.email).toBe(who.email.toLowerCase());
  });

  it("an invite bound to an address accepts that address in any case, and only that address", async () => {
    const bound = uniqueTestEmail("bound");
    const { id, token } = await issueInvite(bound.toUpperCase());
    expect((await inviteRow(id))!.email).toBe(bound);

    const other = newcomer("not-bound");
    const refused = await login(other, token);
    expect(refused.status).toBe(403);
    expect(refused.json).toEqual(DENIED);
    expect((await inviteRow(id))!.usedAt).toBeNull();

    const who = { sub: `sub-${randomUUID()}`, email: bound.toUpperCase() };
    expect((await login(who, token)).status).toBe(200);
    expect((await inviteRow(id))!.usedBy).toBe((await userBySub(who.sub))!.id);
  });

  describe("a used, expired, revoked, mismatched or unknown invite gets the not-on-the-allowlist refusal", () => {
    const cases: Array<[string, () => Promise<string | undefined>]> = [
      ["no invite", async () => undefined],
      ["an unknown token", async () => "Q".repeat(43)],
      ["a malformed token", async () => "not-a-token"],
      [
        "a used invite",
        async () => {
          const { token } = await issueInvite();
          expect((await login(newcomer("first"), token)).status).toBe(200);
          return token;
        },
      ],
      [
        "an expired invite",
        async () => {
          const { id, token } = await issueInvite();
          await getTestDb().update(invites).set({ expiresAt: sql`now() - interval '1 millisecond'` }).where(eq(invites.id, id));
          return token;
        },
      ],
      [
        "a revoked invite",
        async () => {
          const { id, token } = await issueInvite();
          const res = await callAuth(admin.revokeInvite, `/api/v1/admin/invites/${id}`, {
            params: { id },
            method: "DELETE",
            session: adminToken,
            body: { version: 1 },
            headers: { "idempotency-key": randomUUID() },
          });
          expect(res.status).toBe(200);
          return token;
        },
      ],
      ["an invite for another address", async () => (await issueInvite(uniqueTestEmail("someone"))).token],
    ];

    it.each(cases)("%s", async (_label, make) => {
      const invite = await make();
      const who = newcomer();
      const res = await login(who, invite);
      expect(res.status).toBe(403);
      expect(res.json).toEqual(DENIED);
      expect(res.headers.getSetCookie()).toEqual([]);
      expect(await userBySub(who.sub)).toBeUndefined();
    });

    it("the bodies are byte-for-byte identical", async () => {
      const texts = new Set<string>();
      for (const [, make] of cases) texts.add((await login(newcomer(), await make())).text);
      expect([...texts]).toEqual([JSON.stringify(DENIED)]);
    });
  });

  it("an invite still valid one second before its expiry works (the expiry is checked in the same statement that uses it)", async () => {
    const { id, token } = await issueInvite();
    await getTestDb().update(invites).set({ expiresAt: sql`now() + interval '1 second'` }).where(eq(invites.id, id));
    expect((await login(newcomer(), token)).status).toBe(200);
  });

  it("lets exactly one of two concurrent sign-ins use an invite", async () => {
    const { id, token } = await issueInvite();
    const a = newcomer("race-a");
    const b = newcomer("race-b");
    // Hold the invite row so both sign-ins reach the claim before either commits.
    const holder = getTestDb().transaction(async (tx) => {
      await tx.select().from(invites).where(eq(invites.id, id)).for("update");
      const racing = Promise.all([login(a, token), login(b, token)]);
      await new Promise((resolve) => setTimeout(resolve, 300));
      // Wrapped, so the transaction commits (releasing the row) without waiting for the sign-ins.
      return { racing };
    });
    const [first, second] = await (await holder).racing;
    expect([first.status, second.status].sort()).toEqual([200, 403]);
    const winner = first.status === 200 ? a : b;
    const loser = first.status === 200 ? b : a;
    const row = await inviteRow(id);
    expect(row!.usedBy).toBe((await userBySub(winner.sub))!.id);
    expect(await userBySub(loser.sub)).toBeUndefined();
  });

  it("an account already on the allowlist signs in without using the invite it carries", async () => {
    const { id, token } = await issueInvite();
    const res = await login({ sub: `sub-${randomUUID()}`, email: adminEmail }, token);
    expect(res.status).toBe(200);
    expect((await inviteRow(id))!.usedAt).toBeNull();
    expect(res.headers.getSetCookie()).toContain("steadum_invite=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax");
  });

  it("limits failed invite redemptions per client, without blocking an allowlisted sign-in", async () => {
    const limiter = createRateLimiter({ limit: 3, windowMs: 60_000 });
    const handler = route(limiter);
    for (let i = 0; i < 3; i++) expect((await login(newcomer(), "Z".repeat(43), handler)).status).toBe(403);

    const { id, token } = await issueInvite();
    const blocked = await login(newcomer(), token, handler);
    expect(blocked.status).toBe(429);
    expect(blocked.json?.error.code).toBe("rate_limited");
    expect((await inviteRow(id))!.usedAt).toBeNull();

    expect((await login({ sub: `sub-${randomUUID()}`, email: adminEmail }, undefined, handler)).status).toBe(200);
    // A sign-in without an invite is not a redemption: it neither counts nor is blocked by this limit.
    expect((await login(newcomer("plain"), undefined, handler)).status).toBe(403);
  });

  it("a successful redemption resets the client's count", async () => {
    const limiter = createRateLimiter({ limit: 2, windowMs: 60_000 });
    const handler = route(limiter);
    expect((await login(newcomer(), "Z".repeat(43), handler)).status).toBe(403);
    expect((await login(newcomer(), (await issueInvite()).token, handler)).status).toBe(200);
    expect((await login(newcomer(), "Z".repeat(43), handler)).status).toBe(403);
    expect((await login(newcomer(), (await issueInvite()).token, handler)).status).toBe(200);
  });
});

describe("the environment's addresses (the one admin and the bootstrap allowlist)", () => {
  it("of two bootstrap addresses and the admin's, only the admin's session is an admin's (spec 4.4: one admin)", async () => {
    const first = uniqueTestEmail("bootstrap-1");
    const second = uniqueTestEmail("bootstrap-2");
    vi.stubEnv("STEADUM_ALLOWED_EMAILS", `${first},${second}`);
    const results: Array<[string, boolean, number]> = [];
    for (const email of [first, second, adminEmail]) {
      const res = await login({ sub: `sub-${randomUUID()}`, email });
      expect(res.status, email).toBe(200);
      const token = sessionTokenFrom(res.headers);
      const me = await callAuth(sessionRoute, "/api/v1/auth/session", { method: "GET", session: token });
      const list = await callAuth(admin.listInvites, "/api/v1/admin/invites", { method: "GET", session: token });
      results.push([email, me.json!.user.isAdmin as boolean, list.status]);
    }
    expect(results).toEqual([
      [first, false, 404],
      [second, false, 404],
      [adminEmail, true, 200],
    ]);
  });


  it("a bootstrap address signs in as before and is recorded on the allowlist once", async () => {
    const bootstrap = uniqueTestEmail("bootstrap");
    vi.stubEnv("STEADUM_ALLOWED_EMAILS", bootstrap);
    const sub = `sub-${randomUUID()}`;
    expect((await login({ sub, email: bootstrap })).status).toBe(200);
    expect((await login({ sub, email: bootstrap.toUpperCase() })).status).toBe(200);
    const rows = await getTestDb().select().from(allowedAccounts).where(eq(allowedAccounts.ownerId, (await userBySub(sub))!.id));
    expect(rows.map((row) => row.email)).toEqual([bootstrap]);
  });

  it("the admin's address signs in without being in STEADUM_ALLOWED_EMAILS and is recorded on the allowlist once", async () => {
    const sub = `sub-${randomUUID()}`;
    expect((await login({ sub, email: adminEmail })).status).toBe(200);
    expect((await login({ sub, email: adminEmail.toUpperCase() })).status).toBe(200);
    const user = await userBySub(sub);
    const rows = await getTestDb().select().from(allowedAccounts).where(eq(allowedAccounts.ownerId, user!.id));
    expect(rows.map((row) => row.email)).toEqual([adminEmail]);
  });

  it("GET /api/v1/auth/session says whether the session is an admin's", async () => {
    const asAdmin = await callAuth(sessionRoute, "/api/v1/auth/session", { method: "GET", session: adminToken });
    expect(asAdmin.json).toEqual({ user: { id: expect.any(String), email: adminEmail, isAdmin: true } });

    const { token } = await issueInvite();
    const who = newcomer();
    const signedIn = await login(who, token);
    const asMember = await callAuth(sessionRoute, "/api/v1/auth/session", { method: "GET", session: sessionTokenFrom(signedIn.headers) });
    expect(asMember.json).toEqual({ user: { id: signedIn.json!.user.id, email: who.email, isAdmin: false } });
  });
});

describe("the per-request allowlist check", () => {
  it("accepts an allowlisted account's session and refuses it once the account is off every list", async () => {
    const member = await userWithSession(uniqueTestEmail("listed"), { allowlisted: true });
    expect((await callAuth(whoami, "/x", { method: "GET", session: member.token })).status).toBe(200);
    // Another user's allowlist row does not let this one in (the row is matched by owner).
    const stranger = await userWithSession(member.email);
    expect((await callAuth(whoami, "/x", { method: "GET", session: stranger.token })).status).toBe(401);

    await getTestDb().delete(allowedAccounts).where(eq(allowedAccounts.ownerId, member.user.id));
    expect((await callAuth(whoami, "/x", { method: "GET", session: member.token })).status).toBe(401);
  });
});

describe("withdrawing an invited account (spec 4.4, 12.3)", () => {
  it("deletes its allowlist row and the invite it used, so its address is stored nowhere", async () => {
    const { id, token } = await issueInvite();
    const who = newcomer("leaving");
    expect((await login(who, token)).status).toBe(200);
    const user = await userBySub(who.sub);

    await getTestDb().delete(users).where(eq(users.id, user!.id));
    expect(await allowlistRow(user!.id)).toBeUndefined();
    expect(await inviteRow(id)).toBeUndefined();
    expect(await getTestDb().select().from(authSessions).where(eq(authSessions.ownerId, user!.id))).toEqual([]);
  });
});

describe("the invite token", () => {
  it("is stored only as a keyed hash", async () => {
    const { id, token } = await issueInvite();
    const row = await inviteRow(id);
    expect(row!.tokenHash).toBe(hashInviteToken(token));
    expect(row!.tokenHash).not.toContain(token);
  });
});
