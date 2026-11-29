import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createSession } from "@/server/auth/session";
import { closeAllDbClients } from "@/server/db/client";
import { authSessions, profiles, users } from "@/server/db/schema";
import { getProfile, preferencesForToken, profileRoutes, updateProfile } from "@/server/profile";

import { closeTestDb, getTestDb, testDatabaseUrl, uniqueTestEmail } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";

const db = getTestDb();
const routes = profileRoutes(testAuth);
const PATH = "/api/v1/profile";

const DEFAULTS = {
  locale: "ja",
  timezone: "Asia/Tokyo",
  heightCm: null,
  birthDate: null,
  bmrSex: null,
  activityFactor: null,
  version: 1,
};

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

/** An owner with the default profile row the first login creates (B-004). */
async function ownerWithProfile(values: Partial<typeof profiles.$inferInsert> = {}): Promise<string> {
  const owner = await createOwner();
  await db.insert(profiles).values({ ownerId: owner, ...values });
  return owner;
}

function get(owner: string) {
  return call(routes.GET, PATH, { method: "GET", owner });
}

function patch(owner: string, body: unknown, key = randomUUID()) {
  return call(routes.PATCH, PATH, { method: "PATCH", owner, key, body });
}

async function rowOf(owner: string) {
  const [row] = await db.select().from(profiles).where(eq(profiles.ownerId, owner));
  return row;
}

describe("GET /api/v1/profile", () => {
  it("answers 200 with the defaults for a first-time user, with or without a profile row", async () => {
    const withRow = await ownerWithProfile();
    expect((await get(withRow)).json).toEqual(DEFAULTS);

    const withoutRow = await createOwner();
    const res = await get(withoutRow);
    expect(res.status).toBe(200);
    expect(res.json).toEqual(DEFAULTS);
    expect(await rowOf(withoutRow)).toBeUndefined();
  });

  it("returns the owner's own values only", async () => {
    const owner = await ownerWithProfile({ heightCm: 171.5, bmrSex: "female", activityFactor: 1.55, birthDate: "1990-04-01" });
    await ownerWithProfile({ heightCm: 150, bmrSex: "male" });
    expect((await get(owner)).json).toEqual({
      ...DEFAULTS,
      heightCm: 171.5,
      bmrSex: "female",
      activityFactor: 1.55,
      birthDate: "1990-04-01",
    });
  });

  it("answers 401 without a user", async () => {
    expect((await call(routes.GET, PATH, { method: "GET" })).status).toBe(401);
  });
});

describe("PATCH /api/v1/profile", () => {
  it("saves every field and reads it back", async () => {
    const owner = await ownerWithProfile();
    const body = {
      locale: "en",
      timezone: "Pacific/Kiritimati",
      heightCm: 172.5,
      birthDate: "1991-02-03",
      bmrSex: "male",
      activityFactor: 1.9,
    };
    const res = await patch(owner, { ...body, version: 1 });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ...body, version: 2 });
    expect((await get(owner)).json).toEqual({ ...body, version: 2 });
  });

  it("keeps omitted keys and clears the nullable ones sent as null", async () => {
    const owner = await ownerWithProfile({ heightCm: 160, birthDate: "1990-04-01", bmrSex: "female", activityFactor: 1.4, locale: "en" });

    const kept = await patch(owner, { heightCm: 161, version: 1 });
    expect(kept.json).toEqual({
      ...DEFAULTS,
      locale: "en",
      heightCm: 161,
      birthDate: "1990-04-01",
      bmrSex: "female",
      activityFactor: 1.4,
      version: 2,
    });

    const cleared = await patch(owner, { heightCm: null, birthDate: null, bmrSex: null, activityFactor: null, version: 2 });
    expect(cleared.json).toEqual({ ...DEFAULTS, locale: "en", version: 3 });
  });

  it("creates the row when a first-time user has none yet", async () => {
    const owner = await createOwner();
    const res = await patch(owner, { heightCm: 170, version: 1 });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ...DEFAULTS, heightCm: 170, version: 2 });
  });

  it("has no display name (SEC-7): one sent is refused like any unknown key, and none is read back", async () => {
    const owner = await ownerWithProfile();
    expect((await patch(owner, { displayName: "Aki", version: 1 })).status).toBe(422);
    expect((await patch(owner, { displayName: "Aki", heightCm: 170, version: 1 })).status).toBe(422);
    expect((await rowOf(owner))!.version).toBe(1);
    expect(Object.keys((await get(owner)).json!)).not.toContain("displayName");
  });

  it.each([
    ["activityFactor", 1.19],
    ["activityFactor", 1.91],
    ["activityFactor", 1.555],
    ["activityFactor", "1.5"],
    ["heightCm", 49.9],
    ["heightCm", 250.1],
    ["heightCm", 170.25],
    ["heightCm", "170"],
    ["birthDate", "1899-12-31"],
    ["birthDate", "1990-02-30"],
    ["birthDate", "1990/02/03"],
    ["bmrSex", "other"],
    ["bmrSex", ""],
    ["locale", "fr"],
    ["locale", null],
    ["timezone", null],
  ])("refuses %s = %j with 422 on that field and writes nothing", async (field, value) => {
    const owner = await ownerWithProfile();
    const res = await patch(owner, { [field]: value, version: 1 });
    expect(res.status).toBe(422);
    expect(Object.keys(res.json!.error.fields)).toEqual([field]);
    expect((await rowOf(owner))!.version).toBe(1);
  });

  it("accepts the bounds of the activity factor and height", async () => {
    const owner = await ownerWithProfile();
    expect((await patch(owner, { activityFactor: 1.2, heightCm: 50, version: 1 })).status).toBe(200);
    expect((await patch(owner, { activityFactor: 1.9, heightCm: 250, version: 2 })).json).toMatchObject({ activityFactor: 1.9, heightCm: 250 });
  });

  it.each(["asia/tokyo", "+09:00", "−09:00", "Mars/Olympus", "", "Asia/Calcutta "])(
    "refuses the time zone %j, which is not in the offered list",
    async (timezone) => {
      const owner = await ownerWithProfile();
      const res = await patch(owner, { timezone, version: 1 });
      expect(res.status).toBe(422);
      expect(Object.keys(res.json!.error.fields)).toEqual(["timezone"]);
    },
  );

  it("refuses a zone the B-008 heuristic accepts but the list does not offer", async () => {
    // Correctly cased and accepted by Intl, but not one of supportedValuesOf's names.
    const owner = await ownerWithProfile();
    const offered = new Set(Intl.supportedValuesOf("timeZone"));
    const alias = ["Asia/Kolkata", "Europe/Kyiv", "America/Nuuk"].find((zone) => !offered.has(zone));
    expect(alias).toBeDefined();
    expect((await patch(owner, { timezone: alias, version: 1 })).status).toBe(422);
    expect((await patch(owner, { timezone: "UTC", version: 1 })).status).toBe(200);
  });

  it("refuses unknown keys and a body with nothing to change", async () => {
    const owner = await ownerWithProfile();
    expect((await patch(owner, { version: 1, email: "x@example.com" })).status).toBe(422);
    expect((await patch(owner, { version: 1 })).status).toBe(422);
    expect((await patch(owner, { heightCm: 170 })).status).toBe(422);
    expect((await patch(owner, { heightCm: 170, version: 1.5 })).status).toBe(422);
  });

  describe("birth date and the owner's today", () => {
    // 2026-06-10T20:00Z: still 06-10 in UTC, already 06-11 (05:00) in Tokyo.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-06-10T20:00:00Z"));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("allows today in the owner's time zone and refuses the day after", async () => {
      const tokyo = await ownerWithProfile({ timezone: "Asia/Tokyo" });
      expect((await patch(tokyo, { birthDate: "2026-06-11", version: 1 })).status).toBe(200);

      const utc = await ownerWithProfile({ timezone: "UTC" });
      const res = await patch(utc, { birthDate: "2026-06-11", version: 1 });
      expect(res.status).toBe(422);
      expect(Object.keys(res.json!.error.fields)).toEqual(["birthDate"]);
      expect((await patch(utc, { birthDate: "2026-06-10", version: 1 })).status).toBe(200);
    });

    it("judges a birth date by the time zone saved in the same request", async () => {
      const owner = await ownerWithProfile({ timezone: "UTC" });
      expect((await patch(owner, { timezone: "Asia/Tokyo", birthDate: "2026-06-11", version: 1 })).status).toBe(200);
    });
  });

  it("answers 409 version_conflict with the latest profile for a stale version and writes nothing", async () => {
    const owner = await ownerWithProfile();
    await patch(owner, { heightCm: 170, version: 1 });
    const stale = await patch(owner, { heightCm: 180, version: 1 });
    expect(stale.status).toBe(409);
    expect(stale.json!.error).toMatchObject({ code: "version_conflict", current: { ...DEFAULTS, heightCm: 170, version: 2 } });
    expect((await rowOf(owner))!.heightCm).toBe(170);
  });

  it("changes only the caller's row", async () => {
    // Same version and same values: only the owner condition tells the rows apart.
    const owner = await ownerWithProfile();
    const other = await ownerWithProfile();
    await patch(owner, { heightCm: 170, version: 1 });
    expect(await rowOf(other)).toMatchObject({ heightCm: null, version: 1 });
  });

  it("replays a resend with the same Idempotency-Key instead of saving twice", async () => {
    const owner = await ownerWithProfile();
    const key = randomUUID();
    const first = await patch(owner, { heightCm: 170, version: 1 }, key);
    const again = await patch(owner, { heightCm: 170, version: 1 }, key);
    expect(again.status).toBe(200);
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    expect(again.json).toEqual(first.json);
    expect((await rowOf(owner))!.version).toBe(2);
  });

  it("requires an Idempotency-Key", async () => {
    const owner = await ownerWithProfile();
    expect((await call(routes.PATCH, PATH, { method: "PATCH", owner, body: { heightCm: 170, version: 1 } })).status).toBe(400);
  });

  describe("a save that waits on another transaction's uncommitted save", () => {
    async function waitUntilBlocked(pid: number) {
      for (let i = 0; i < 200; i++) {
        const rows = await db.execute<{ wait_event_type: string | null }>(sql`SELECT wait_event_type FROM pg_stat_activity WHERE pid = ${pid}`);
        if (rows[0]?.wait_event_type === "Lock") return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`backend ${pid} never blocked on a lock`);
    }

    it("re-checks the version against the committed row (409, no lost update)", async () => {
      const owner = await ownerWithProfile();
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let saved!: () => void;
      const firstSaved = new Promise<void>((resolve) => (saved = resolve));
      const tx1 = db.transaction(async (tx) => {
        await updateProfile(tx, owner, { heightCm: 170, version: 1 });
        saved();
        await held;
      });
      await firstSaved;

      let pid!: (n: number) => void;
      const pidKnown = new Promise<number>((resolve) => (pid = resolve));
      const tx2 = db
        .transaction(async (tx) => {
          const [row] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
          pid(row!.pid);
          return updateProfile(tx, owner, { heightCm: 180, version: 1 });
        })
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      await waitUntilBlocked(await pidKnown);
      release();
      await tx1;
      expect(await tx2).toMatchObject({ status: 409, code: "version_conflict", current: { heightCm: 170, version: 2 } });
      expect(await getProfile(db, owner)).toMatchObject({ heightCm: 170, version: 2 });
    });
  });
});

describe("preferencesForToken", () => {
  async function signedIn(values: Partial<typeof profiles.$inferInsert> | null) {
    const email = uniqueTestEmail("prefs");
    vi.stubEnv("STEADUM_ALLOWED_EMAILS", email);
    const [user] = await db.insert(users).values({ googleSub: `sub-${randomUUID()}` }).returning();
    if (values) await db.insert(profiles).values({ ownerId: user!.id, ...values });
    const { token } = await db.transaction((tx) => createSession(tx, user!.id, email));
    return { userId: user!.id, token };
  }

  it("reads the signed-in user's language and time zone from the profile", async () => {
    const { token } = await signedIn({ locale: "en", timezone: "Pacific/Kiritimati" });
    expect(await preferencesForToken(token)).toEqual({ locale: "en", timeZone: "Pacific/Kiritimati" });
  });

  it("uses the defaults when the user has no profile row, and the default zone for one Intl cannot use", async () => {
    expect(await preferencesForToken((await signedIn(null)).token)).toEqual({ locale: "ja", timeZone: "Asia/Tokyo" });
    expect(await preferencesForToken((await signedIn({ locale: "en", timezone: "Mars/Olympus" })).token)).toEqual({ locale: "en", timeZone: "Asia/Tokyo" });
  });

  it("answers null without a live session", async () => {
    expect(await preferencesForToken(undefined)).toBeNull();
    expect(await preferencesForToken("unknown-token")).toBeNull();
    const { userId, token } = await signedIn({ locale: "en" });
    await db.update(authSessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(authSessions.ownerId, userId));
    expect(await preferencesForToken(token)).toBeNull();
  });
});
