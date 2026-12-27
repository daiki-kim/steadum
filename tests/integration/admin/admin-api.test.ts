import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { adminRoutes, INVITE_TTL_DAYS } from "@/server/admin";
import { closeAllDbClients } from "@/server/db/client";
import { allowedAccounts, authSessions, invites, users } from "@/server/db/schema";

import { callAuth } from "../auth/support";
import { closeTestDb, getTestDb, testDatabaseUrl, uniqueTestEmail } from "../../support/db";
import { inviteRow, memberSession, userWithSession } from "./support";

/**
 * Spec 4.4 (INV-2): the admin API. Only the environment's addresses are
 * admins; to anyone else every admin route answers exactly like an address
 * that does not exist.
 */

const NOT_FOUND = { error: { code: "not_found", message: "Resource not found." } };
const admin = adminRoutes();
let adminEmail: string;
let adminToken: string;

beforeAll(() => {
  vi.stubEnv("DATABASE_URL", testDatabaseUrl());
});

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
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

const create = (body: unknown = {}, session = adminToken) => callAuth(admin.createInvite, "/api/v1/admin/invites", { session, body });
const list = (session = adminToken) => callAuth(admin.listInvites, "/api/v1/admin/invites", { method: "GET", session });
const allowlist = (session = adminToken) => callAuth(admin.allowlist, "/api/v1/admin/allowlist", { method: "GET", session });
const revoke = (id: string, body: unknown, session = adminToken) =>
  callAuth(admin.revokeInvite, `/api/v1/admin/invites/${id}`, { params: { id }, method: "DELETE", session, body, headers: { "idempotency-key": randomUUID() } });

describe("admin routes refuse everyone else with the not-found response", () => {
  const calls = (session?: string, origin?: string) => {
    const base = { session, origin };
    return [
      () => callAuth(admin.listInvites, "/api/v1/admin/invites", { method: "GET", ...base }),
      () => callAuth(admin.createInvite, "/api/v1/admin/invites", { ...base, body: { email: "x" } }),
      () => callAuth(admin.revokeInvite, "/api/v1/admin/invites/x", { params: { id: randomUUID() }, method: "DELETE", ...base, body: {} }),
      () => callAuth(admin.allowlist, "/api/v1/admin/allowlist", { method: "GET", ...base }),
      () => callAuth(admin.notFound, "/api/v1/admin/anything", { params: { rest: ["anything"] }, method: "GET", ...base }),
    ];
  };

  it.each([
    ["no session", async () => undefined],
    ["an expired session", async () => {
      const me = await userWithSession(adminEmail);
      await getTestDb().update(authSessions).set({ expiresAt: sql`now() - interval '1 second'` }).where(eq(authSessions.id, me.sessionId));
      return me.token;
    }],
    ["a signed-in account on the allowlist that is not an admin", async () => (await memberSession()).token],
    ["the admin's own account signed in with another address", async () => (await userWithSession(uniqueTestEmail("admin-alias"), { allowlisted: true })).token],
    ["a bootstrap address from STEADUM_ALLOWED_EMAILS", async () => {
      const email = uniqueTestEmail("bootstrap-session");
      vi.stubEnv("STEADUM_ALLOWED_EMAILS", email);
      return (await userWithSession(email)).token;
    }],
  ])("%s: every route and method answers the same 404 body as an unknown admin address", async (_label, sessionOf) => {
    const session = await sessionOf();
    for (const call of calls(session)) {
      const res = await call();
      expect(res.status).toBe(404);
      expect(res.text).toBe(JSON.stringify(NOT_FOUND));
    }
  });

  it("the admin gets the routes, and an unknown admin address is the same 404 for the admin too", async () => {
    expect((await list()).status).toBe(200);
    expect((await allowlist()).status).toBe(200);
    const unknown = await callAuth(admin.notFound, "/api/v1/admin/x", { params: { rest: ["x"] }, method: "GET", session: adminToken });
    expect(unknown.text).toBe(JSON.stringify(NOT_FOUND));
  });

  it("refuses nothing extra: a non-admin's invalid body or missing Idempotency-Key is still the 404, before any validation", async () => {
    const { token } = await memberSession();
    const res = await callAuth(admin.revokeInvite, "/api/v1/admin/invites/x", { method: "DELETE", session: token, body: { version: "x" } });
    expect(res.status).toBe(404);
  });
});

describe("POST /api/v1/admin/invites", () => {
  it("issues a 256-bit random token in the link and stores only its hash", async () => {
    const res = await create();
    expect(res.status).toBe(201);
    const path = res.json!.path as string;
    // The token is in the fragment, which no request line (or log) carries.
    expect(path).toMatch(/^\/invite#[A-Za-z0-9_-]{43}$/);
    const token = path.split("#")[1]!;
    expect(Buffer.from(token, "base64url")).toHaveLength(32);

    const invite = res.json!.invite;
    expect(Object.keys(invite).sort()).toEqual(["createdAt", "email", "expiresAt", "id", "revokedAt", "status", "usedAt", "version"]);
    expect(invite).toMatchObject({ email: null, status: "active", usedAt: null, revokedAt: null, version: 1 });
    expect(JSON.stringify(invite)).not.toContain(token);

    // The raw token is in no table (the detector does find the hash, so it is not vacuous).
    const row = await inviteRow(invite.id);
    const holding = async (needle: string) =>
      (await getTestDb().execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM invites AS t WHERE t::text LIKE ${`%${needle}%`}`))[0]!.n;
    expect(await holding(row!.tokenHash)).toBe(1);
    expect(await holding(token)).toBe(0);
    expect(row!.tokenHash).not.toContain(token);
  });

  it("issues a different token every time", async () => {
    const tokens = new Set<string>();
    for (let i = 0; i < 20; i++) tokens.add((await create()).json!.path as string);
    expect(tokens.size).toBe(20);
  });

  it(`expires ${INVITE_TTL_DAYS} days after it is issued`, async () => {
    const res = await create();
    const row = await inviteRow(res.json!.invite.id);
    expect(row!.expiresAt.getTime() - row!.createdAt.getTime()).toBe(7 * 24 * 60 * 60 * 1000);
    expect(res.json!.invite.expiresAt).toBe(row!.expiresAt.toISOString());
  });

  it("binds the invite to an address when one is given (stored in lower case), or to none", async () => {
    const email = uniqueTestEmail("Guest");
    expect((await create({ email: ` ${email} ` })).json!.invite.email).toBe(email.toLowerCase());
    expect((await create({ email: null })).json!.invite.email).toBeNull();
    expect((await create({})).json!.invite.email).toBeNull();
    expect((await create({ email: "" })).json!.invite.email).toBeNull();
  });

  it("rejects an address that is not one with 422", async () => {
    for (const email of ["not-an-email", 42, "a@b", `${"x".repeat(250)}@example.com`]) {
      const res = await create({ email });
      expect(res.status, String(email)).toBe(422);
      expect(res.json?.error.fields).toHaveProperty("email");
    }
  });
});

describe("GET /api/v1/admin/invites", () => {
  it("lists invites newest first with their status, never a token or hash", async () => {
    const active = (await create()).json!.invite;
    const expired = (await create()).json!.invite;
    await getTestDb().update(invites).set({ expiresAt: sql`now() - interval '1 second'` }).where(eq(invites.id, expired.id));
    const revoked = (await create()).json!.invite;
    expect((await revoke(revoked.id, { version: 1 })).status).toBe(200);
    const used = (await create()).json!.invite;
    const [member] = await getTestDb().insert(users).values({ googleSub: `sub-${randomUUID()}` }).returning();
    await getTestDb().update(invites).set({ usedAt: sql`now()`, usedBy: member!.id, version: 2 }).where(eq(invites.id, used.id));

    const res = await list();
    expect(res.status).toBe(200);
    const mine = new Set([active.id, expired.id, revoked.id, used.id]);
    const rows = (res.json!.invites as Array<{ id: string; status: string }>).filter((row) => mine.has(row.id));
    expect(rows.map((row) => [row.id, row.status])).toEqual([
      [used.id, "used"],
      [revoked.id, "revoked"],
      [expired.id, "expired"],
      [active.id, "active"],
    ]);
    expect(res.text).not.toMatch(/token/i);
  });
});

describe("DELETE /api/v1/admin/invites/[id] { version } (revoke)", () => {
  const revokeById = (id: string, body: unknown) =>
    callAuth(admin.revokeInvite, `/api/v1/admin/invites/${id}`, { params: { id }, method: "DELETE", session: adminToken, body, headers: { "idempotency-key": randomUUID() } });

  it("revokes an active invite and bumps its version", async () => {
    const { id } = (await create()).json!.invite;
    const res = await revokeById(id, { version: 1 });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ id, status: "revoked", version: 2 });
    expect((await inviteRow(id))!.revokedAt).not.toBeNull();
  });

  it("answers a stale version with 409 version_conflict and the current invite", async () => {
    const { id } = (await create()).json!.invite;
    await getTestDb().update(invites).set({ version: 3 }).where(eq(invites.id, id));
    const res = await revokeById(id, { version: 1 });
    expect(res.status).toBe(409);
    expect(res.json?.error.code).toBe("version_conflict");
    expect(res.json?.error.current).toMatchObject({ id, status: "active", version: 3 });
    expect((await inviteRow(id))!.revokedAt).toBeNull();
  });

  it("refuses to revoke a used invite (409) and leaves it used", async () => {
    const { id } = (await create()).json!.invite;
    const [member] = await getTestDb().insert(users).values({ googleSub: `sub-${randomUUID()}` }).returning();
    await getTestDb().update(invites).set({ usedAt: sql`now()`, usedBy: member!.id, version: 2 }).where(eq(invites.id, id));
    const res = await revokeById(id, { version: 2 });
    expect(res.status).toBe(409);
    expect(res.json?.error.code).toBe("version_conflict");
    expect(res.json?.error.current).toMatchObject({ id, status: "used" });
    expect((await inviteRow(id))!.revokedAt).toBeNull();
  });

  it("revoking an already revoked invite again is 409 version_conflict with the revoked invite", async () => {
    const { id } = (await create()).json!.invite;
    expect((await revokeById(id, { version: 1 })).status).toBe(200);
    const again = await revokeById(id, { version: 2 });
    expect(again.status).toBe(409);
    expect(again.json?.error.current).toMatchObject({ id, status: "revoked", version: 2 });
  });

  it("a retry with the same Idempotency-Key replays the first answer", async () => {
    const { id } = (await create()).json!.invite;
    const key = randomUUID();
    const send = () => callAuth(admin.revokeInvite, `/api/v1/admin/invites/${id}`, { params: { id }, method: "DELETE", session: adminToken, body: { version: 1 }, headers: { "idempotency-key": key } });
    const first = await send();
    const retry = await send();
    expect(first.status).toBe(200);
    expect(retry.status).toBe(200);
    expect(retry.headers.get("idempotent-replayed")).toBe("true");
    expect(retry.json).toEqual(first.json);
  });

  it("answers an unknown or malformed id with the one 404, and requires the version", async () => {
    expect((await revokeById(randomUUID(), { version: 1 })).text).toBe(JSON.stringify(NOT_FOUND));
    expect((await revokeById("not-a-uuid", { version: 1 })).text).toBe(JSON.stringify(NOT_FOUND));
    const { id } = (await create()).json!.invite;
    expect((await revokeById(id, {})).status).toBe(422);
  });
});

describe("GET /api/v1/admin/allowlist", () => {
  it("lists each allowlisted account's address and registration date only, newest first", async () => {
    const older = await userWithSession(uniqueTestEmail("older"), { allowlisted: true });
    const newer = await userWithSession(uniqueTestEmail("newer"), { allowlisted: true });
    await getTestDb().update(allowedAccounts).set({ createdAt: sql`now() - interval '1 day'` }).where(eq(allowedAccounts.ownerId, older.user.id));
    const res = await allowlist();
    expect(res.status).toBe(200);
    const accounts = res.json!.accounts as Array<Record<string, unknown>>;
    const mine = accounts.filter((row) => row.email === older.email.toLowerCase() || row.email === newer.email.toLowerCase());
    expect(mine.map((row) => row.email)).toEqual([newer.email.toLowerCase(), older.email.toLowerCase()]);
    for (const row of accounts) expect(Object.keys(row).sort()).toEqual(["createdAt", "email"]);
  });
});
