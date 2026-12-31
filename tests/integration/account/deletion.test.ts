import { randomUUID } from "node:crypto";

import { count, eq, getTableName, isNull, sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { accountDeletionRoute } from "@/server/account";
import { issueReauthToken, REAUTH_TTL_SECONDS } from "@/server/auth/reauth";
import { sessionAuth } from "@/server/auth/resolver";
import { devReauthRoute, sessionRoute } from "@/server/auth/routes";
import { createSession, resolveSessionToken } from "@/server/auth/session";
import { findOrCreateUser } from "@/server/auth/users";
import { closeAllDbClients } from "@/server/db/client";
import { exercises, foods, ownedTables, users } from "@/server/db/schema";
import { profileRoutes } from "@/server/profile";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { callAuth } from "../auth/support";
import { createUserWithEverything } from "../db/fixtures";

const db = getTestDb();
const PATH = "/api/v1/account/deletion";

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

async function ownedRowCounts(ownerId: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of ownedTables) {
    const [row] = await db.select({ n: count() }).from(table).where(eq(table.ownerId, ownerId));
    counts[getTableName(table)] = row?.n ?? 0;
  }
  return counts;
}

/** A user owning a row in every owned table, signed in on two devices; `token` is device A's re-authentication. */
async function leavingUser() {
  const user = await createUserWithEverything(db);
  vi.stubEnv("STEADUM_ALLOWED_EMAILS", user.email);
  const deviceA = await db.transaction((tx) => createSession(tx, user.id, user.email));
  const deviceB = await db.transaction((tx) => createSession(tx, user.id, user.email));
  const { token } = issueReauthToken({ userId: user.id, sessionId: deviceA.sessionId });
  return { user, deviceA, deviceB, reauthToken: token };
}

const withdraw = (session: string | undefined, reauthToken: unknown, extra: { origin?: string | false } = {}) =>
  callAuth(accountDeletionRoute, PATH, { session, body: { reauthToken }, ...extra });

async function userExists(id: string) {
  const [row] = await db.select({ n: count() }).from(users).where(eq(users.id, id));
  return (row?.n ?? 0) > 0;
}

describe("POST /api/v1/account/deletion (spec 12.3, 17.4)", () => {
  it("deletes the account and every owned row, ends every session, and leaves other users and the catalog alone", async () => {
    const me = await leavingUser();
    const other = await createUserWithEverything(db);
    const otherSession = await db.transaction((tx) => createSession(tx, other.id, other.email));
    vi.stubEnv("STEADUM_ALLOWED_EMAILS", `${me.user.email},${other.email}`);
    // The onboarding row carries the intro's answer (ONB-3); it goes with the account.
    await db.execute(sql`UPDATE onboarding_states SET focus = 'meals' WHERE owner_id = ${me.user.id}`);
    const before = await ownedRowCounts(me.user.id);
    expect(Object.entries(before).filter(([, n]) => n === 0)).toEqual([]);
    const otherBefore = await ownedRowCounts(other.id);
    const [commonExercises] = await db.select({ n: count() }).from(exercises).where(isNull(exercises.ownerId));
    const [commonFoods] = await db.select({ n: count() }).from(foods).where(isNull(foods.ownerId));

    const res = await withdraw(me.deviceA.token, me.reauthToken);
    expect(res.status, res.text).toBe(200);
    expect(res.json).toEqual({ deleted: true });
    expect(res.headers.get("set-cookie")).toMatch(/^steadum_session=; Path=\/; Max-Age=0/);

    expect(await userExists(me.user.id)).toBe(false);
    const after = await ownedRowCounts(me.user.id);
    expect(Object.values(after).every((n) => n === 0), JSON.stringify(after)).toBe(true);
    const onboardingLeft = await db.execute(sql`SELECT focus FROM onboarding_states WHERE owner_id = ${me.user.id}`);
    expect(onboardingLeft).toHaveLength(0);

    expect(await ownedRowCounts(other.id)).toEqual(otherBefore);
    expect(await userExists(other.id)).toBe(true);
    expect((await resolveSessionToken(otherSession.token)).state).toBe("active");
    const [commonExercisesAfter] = await db.select({ n: count() }).from(exercises).where(isNull(exercises.ownerId));
    const [commonFoodsAfter] = await db.select({ n: count() }).from(foods).where(isNull(foods.ownerId));
    expect(commonExercisesAfter?.n).toBe(commonExercises?.n);
    expect(commonFoodsAfter?.n).toBe(commonFoods?.n);
  });

  it("deletes with a token the server issued through development re-authentication (POST /api/v1/auth/dev-reauth)", async () => {
    const me = await leavingUser();
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DEV_LOGIN", "1");
    try {
      const issued = await callAuth(devReauthRoute, "/api/v1/auth/dev-reauth", { session: me.deviceA.token });
      expect(issued.status, issued.text).toBe(200);
      const res = await withdraw(me.deviceA.token, issued.json?.reauthToken);
      expect(res.status, res.text).toBe(200);
      expect(await userExists(me.user.id)).toBe(false);
    } finally {
      vi.stubEnv("NODE_ENV", "test");
      vi.stubEnv("DEV_LOGIN", "");
    }
  });

  it("answers the old cookies of every device with 401 afterwards", async () => {
    const me = await leavingUser();
    // Both devices are signed in before.
    expect((await callAuth(sessionRoute, "/api/v1/auth/session", { method: "GET", session: me.deviceB.token })).status).toBe(200);

    expect((await withdraw(me.deviceA.token, me.reauthToken)).status).toBe(200);

    const profile = profileRoutes(sessionAuth);
    for (const token of [me.deviceA.token, me.deviceB.token]) {
      expect((await callAuth(sessionRoute, "/api/v1/auth/session", { method: "GET", session: token })).status).toBe(401);
      expect((await callAuth(profile.GET, "/api/v1/profile", { method: "GET", session: token })).status).toBe(401);
      expect((await resolveSessionToken(token)).state).toBe("expired");
    }
  });

  it("requires a live re-authentication of this session: missing, tampered, expired or another session's token is 403 and deletes nothing", async () => {
    const me = await leavingUser();
    const before = await ownedRowCounts(me.user.id);
    const expired = issueReauthToken({
      userId: me.user.id,
      sessionId: me.deviceA.sessionId,
      now: Date.now() - (REAUTH_TTL_SECONDS + 1) * 1000,
    }).token;
    const otherDevice = issueReauthToken({ userId: me.user.id, sessionId: me.deviceB.sessionId }).token;

    for (const token of [undefined, "", `${me.reauthToken.slice(0, -2)}xx`, expired, otherDevice]) {
      const res = await withdraw(me.deviceA.token, token);
      expect(res.status, String(token)).toBe(403);
      expect(res.json?.error.code).toBe("reauth_required");
    }
    expect(await userExists(me.user.id)).toBe(true);
    expect(await ownedRowCounts(me.user.id)).toEqual(before);
  });

  it("is 401 without a session, and 403 csrf_failed from another origin", async () => {
    const me = await leavingUser();
    const anonymous = await withdraw(undefined, me.reauthToken);
    // A token for a user who still exists does not stand in for the session.
    expect(anonymous.status).toBe(401);
    expect(anonymous.json?.error.code).toBe("unauthenticated");

    const crossSite = await withdraw(me.deviceA.token, me.reauthToken, { origin: "https://evil.example" });
    expect(crossSite.status).toBe(403);
    expect(crossSite.json?.error.code).toBe("csrf_failed");
    expect(await userExists(me.user.id)).toBe(true);
  });

  it("answers a resend of the same request after success with the same 200 (the reply may have been lost)", async () => {
    const me = await leavingUser();
    expect((await withdraw(me.deviceA.token, me.reauthToken)).status).toBe(200);

    const again = await withdraw(me.deviceA.token, me.reauthToken);
    expect(again.status, again.text).toBe(200);
    expect(again.json).toEqual({ deleted: true });
    expect(again.headers.get("set-cookie")).toMatch(/^steadum_session=; /);

    // Without the cookie too (the browser already dropped it).
    expect((await withdraw(undefined, me.reauthToken)).status).toBe(200);
    // But a token this server did not sign proves nothing: 401.
    expect((await withdraw(me.deviceA.token, `${me.reauthToken.slice(0, -2)}xx`)).status).toBe(401);
    expect((await withdraw(me.deviceA.token, undefined)).status).toBe(401);
  });

  it("answers a resend after the token has expired with 200 too: the account is gone, and saying so authorizes nothing", async () => {
    const me = await leavingUser();
    expect((await withdraw(me.deviceA.token, me.reauthToken)).status).toBe(200);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // The reply was lost and the user retries after the 5-minute validity.
      vi.setSystemTime(Date.now() + (REAUTH_TTL_SECONDS + 60) * 1000);
      const late = await withdraw(me.deviceA.token, me.reauthToken);
      expect(late.status, late.text).toBe(200);
      expect(late.json).toEqual({ deleted: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not let an expired token delete, even with its session alive", async () => {
    const me = await leavingUser();
    const stale = issueReauthToken({ userId: me.user.id, sessionId: me.deviceA.sessionId, now: Date.now() - (REAUTH_TTL_SECONDS + 1) * 1000 });
    expect((await withdraw(me.deviceA.token, stale.token)).status).toBe(403);
    // Without a session, a token (expired or not) of a user who still exists is 401.
    expect((await withdraw(undefined, stale.token)).status).toBe(401);
    expect((await withdraw(undefined, me.reauthToken)).status).toBe(401);
    expect(await userExists(me.user.id)).toBe(true);
  });

  it("answers two concurrent sends both with 200 and deletes once: the second waits on the first's row lock", async () => {
    const me = await leavingUser();
    // Hold the first deletion inside its transaction (after it has locked the users row) until released.
    const lockKey = Math.floor(Math.random() * 2 ** 31);
    const fn = `b051_hold_${randomUUID().replaceAll("-", "")}`;
    await db.execute(
      sql.raw(`
        CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF OLD.id = '${me.user.id}' THEN PERFORM pg_advisory_xact_lock(${lockKey}); END IF;
          RETURN OLD;
        END $$;
        CREATE TRIGGER ${fn} BEFORE DELETE ON users FOR EACH ROW EXECUTE FUNCTION ${fn}();
      `),
    );
    const appName = `b051-concurrent-${randomUUID()}`;
    const url = new URL(testDatabaseUrl());
    url.searchParams.set("application_name", appName);
    vi.stubEnv("DATABASE_URL", url.toString());
    const holder = postgres(testDatabaseUrl(), { max: 1, onnotice: () => undefined });
    try {
      await holder`SELECT pg_advisory_lock(${lockKey})`;
      const waits = async () =>
        (await db.execute(sql`
          SELECT wait_event_type, wait_event FROM pg_stat_activity
          WHERE application_name = ${appName} AND state = 'active' AND wait_event_type = 'Lock'`)) as unknown as {
          wait_event_type: string;
          wait_event: string;
        }[];
      const until = async (done: (rows: Awaited<ReturnType<typeof waits>>) => boolean, what: string) => {
        for (let i = 0; i < 500; i += 1) {
          if (done(await waits())) return;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw new Error(`never observed: ${what}`);
      };

      const first = withdraw(me.deviceA.token, me.reauthToken);
      await until((rows) => rows.some((row) => row.wait_event === "advisory"), "the first deletion holding the row");
      const second = withdraw(me.deviceA.token, me.reauthToken);
      // The second waits for the first's transaction (the users row lock), not on the advisory lock.
      await until((rows) => rows.length === 2 && rows.some((row) => row.wait_event !== "advisory"), "the second deletion waiting");

      await holder`SELECT pg_advisory_unlock(${lockKey})`;
      const [a, b] = await Promise.all([first, second]);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(a.json).toEqual({ deleted: true });
      expect(b.json).toEqual({ deleted: true });
      expect(await userExists(me.user.id)).toBe(false);
    } finally {
      await holder.end({ timeout: 5 });
      vi.stubEnv("DATABASE_URL", testDatabaseUrl());
      await db.execute(sql.raw(`DROP TRIGGER ${fn} ON users; DROP FUNCTION ${fn}();`));
    }
  });

  it("deletes nothing when the deletion fails part way, and a retry with the same token then succeeds", async () => {
    const me = await leavingUser();
    const before = await ownedRowCounts(me.user.id);
    const fn = `b051_fail_${randomUUID().replaceAll("-", "")}`;
    // Fails the cascade at body_records, after users / sessions / other tables were already being deleted.
    await db.execute(
      sql.raw(`
        CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF OLD.owner_id = '${me.user.id}' THEN RAISE EXCEPTION 'injected failure'; END IF;
          RETURN OLD;
        END $$;
        CREATE TRIGGER ${fn} BEFORE DELETE ON body_records FOR EACH ROW EXECUTE FUNCTION ${fn}();
      `),
    );
    try {
      const failed = await withdraw(me.deviceA.token, me.reauthToken);
      expect(failed.status).toBe(500);
      expect(failed.json?.error.code).toBe("internal_error");
      expect(failed.text).not.toContain("injected");
      expect(failed.headers.get("set-cookie")).toBeNull();
    } finally {
      await db.execute(sql.raw(`DROP TRIGGER ${fn} ON body_records; DROP FUNCTION ${fn}();`));
    }

    expect(await userExists(me.user.id)).toBe(true);
    expect(await ownedRowCounts(me.user.id)).toEqual(before);
    expect((await resolveSessionToken(me.deviceA.token)).state).toBe("active");
    expect((await resolveSessionToken(me.deviceB.token)).state).toBe("active");

    const retried = await withdraw(me.deviceA.token, me.reauthToken);
    expect(retried.status, retried.text).toBe(200);
    expect(await userExists(me.user.id)).toBe(false);
  });

  it("signing in again with the same Google account afterwards starts an empty new account", async () => {
    const me = await leavingUser();
    expect((await withdraw(me.deviceA.token, me.reauthToken)).status).toBe(200);
    const again = await db.transaction((tx) => findOrCreateUser(tx, { sub: me.user.googleSub }));
    expect(again.id).not.toBe(me.user.id);
    const counts = await ownedRowCounts(again.id);
    // Only the default profile and the first-run onboarding (ONB-2) that every new account gets.
    expect(Object.entries(counts).filter(([, n]) => n > 0)).toEqual([
      ["profiles", 1],
      ["onboarding_states", 1],
    ]);
  });
});
