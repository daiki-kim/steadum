import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { contributionRoutes } from "@/server/aggregates/contributions";
import { closeAllDbClients } from "@/server/db/client";
import { profiles, workoutSessions } from "@/server/db/schema";
import { catalogId } from "@/server/db/seed";
import { workoutProgressRoutes, type WorkoutSession } from "@/server/workouts";
import type { Contributions } from "@/shared/contributions";
import { toLocalDate } from "@/shared/time";
import type { ExerciseProgress, WorkoutHistoryPage } from "@/shared/workouts/progress";

import { closeTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";
import { addEntry, addSetTo, api, createTemplate, db, startEmpty } from "./support";

/**
 * WK-6 (DESIGN-7 2.3-2.5): a session's duration is entered by the user
 * (whole minutes, stored as seconds) or, for a cardio-only session with
 * nothing entered, the cardio total; completing never sets one. The start is
 * editable, may be after the completion time, and every aggregate follows it
 * in the owner's time zone. A session can be started on a past day.
 */

const WALKING = catalogId("exercise", "walking");
const BENCH = catalogId("exercise", "barbell-bench-press");

const progressApi = workoutProgressRoutes(testAuth);
const contributionApi = contributionRoutes(testAuth);

beforeAll(() => {
  vi.stubEnv("DATABASE_URL", testDatabaseUrl());
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await closeAllDbClients();
  await closeTestDb();
});

type ErrorBody = { error: { code: string; fields?: Record<string, string> } };
const errorOf = (response: { json?: unknown }) => (response.json as unknown as ErrorBody).error;
const asSession = (response: { json?: unknown }) => response.json as unknown as WorkoutSession;

async function ownerIn(timezone: string): Promise<string> {
  const owner = await createOwner();
  await db.insert(profiles).values({ ownerId: owner, timezone });
  return owner;
}

async function storedDuration(id: string): Promise<number | null> {
  const [row] = await db.select({ durationSeconds: workoutSessions.durationSeconds }).from(workoutSessions).where(eq(workoutSessions.id, id));
  return row!.durationSeconds;
}

/** The PO's walk: a cardio-only session with one hour of walking. */
async function walk(owner: string, seconds = 3600) {
  const session = await startEmpty(owner);
  const entry = await addEntry(owner, session.id, WALKING);
  const set = await addSetTo(owner, session.id, entry.id, { durationSeconds: seconds, distanceM: 5200 });
  return { session, entry, set };
}

async function patchOk(owner: string, id: string, body: Record<string, unknown>): Promise<WorkoutSession> {
  const response = await api.patch(owner, id, body);
  expect(response.status, response.text).toBe(200);
  return asSession(response);
}

describe("duration (spec 6.4, DESIGN-7 2.3)", () => {
  it("a new session has none; completing a minute after the start stores none (the PO's 0 分 case)", async () => {
    const owner = await createOwner();
    const { session } = await walk(owner);
    expect(session).toMatchObject({ durationSeconds: null, durationSource: null });
    const completed = await patchOk(owner, session.id, {
      version: session.version,
      status: "completed",
      startedAt: "2026-12-30T09:00:00Z",
      endedAt: "2026-12-30T09:01:00Z",
    });
    expect(await storedDuration(session.id)).toBeNull();
    // Shown: the cardio total, not end − start (60 s).
    expect(completed).toMatchObject({ durationSeconds: 3600, durationSource: "cardio" });
  });

  it("a cardio-only session follows its entries; a strength exercise removes the duration", async () => {
    const owner = await createOwner();
    const { session, entry, set } = await walk(owner, 2400);
    expect(asSession(await api.get(owner, session.id))).toMatchObject({ durationSeconds: 2400, durationSource: "cardio" });
    await api.patchSet(owner, session.id, entry.id, set.id, { version: set.version, durationSeconds: 3000 });
    expect(asSession(await api.get(owner, session.id))).toMatchObject({ durationSeconds: 3000, durationSource: "cardio" });
    await addEntry(owner, session.id, BENCH);
    expect(asSession(await api.get(owner, session.id))).toMatchObject({ durationSeconds: null, durationSource: null });
  });

  it("an entered value wins and stays when the cardio changes; null goes back to the cardio total", async () => {
    const owner = await createOwner();
    const { session, entry, set } = await walk(owner);
    const entered = await patchOk(owner, session.id, { version: session.version, durationSeconds: 2700 });
    expect(entered).toMatchObject({ durationSeconds: 2700, durationSource: "entered" });
    await api.patchSet(owner, session.id, entry.id, set.id, { version: set.version, durationSeconds: 1200 });
    expect(asSession(await api.get(owner, session.id))).toMatchObject({ durationSeconds: 2700, durationSource: "entered" });
    await addEntry(owner, session.id, BENCH);
    expect(asSession(await api.get(owner, session.id))).toMatchObject({ durationSeconds: 2700, durationSource: "entered" });

    // Omitted keeps it (lessons: omitted key = keep, explicit empty = clear).
    const renamed = await patchOk(owner, session.id, { version: entered.version, name: "朝の散歩" });
    expect(await storedDuration(session.id)).toBe(2700);
    const cleared = await patchOk(owner, session.id, { version: renamed.version, durationSeconds: null });
    expect(await storedDuration(session.id)).toBeNull();
    // Bench is in the session now: no cardio total to fall back on.
    expect(cleared).toMatchObject({ durationSeconds: null, durationSource: null });
  });

  it("accepts 60 to 86,400 seconds and refuses anything else on durationSeconds (422, nothing saved)", async () => {
    const owner = await createOwner();
    const session = await startEmpty(owner);
    let version = session.version;
    for (const seconds of [60, 86_400]) {
      version = (await patchOk(owner, session.id, { version, durationSeconds: seconds })).version;
      expect(await storedDuration(session.id)).toBe(seconds);
    }
    for (const seconds of [59, 86_401, 0, -60, 90.5, "3600"]) {
      const response = await api.patch(owner, session.id, { version, durationSeconds: seconds });
      expect(response.status, String(seconds)).toBe(422);
      expect(Object.keys(errorOf(response).fields ?? {})).toEqual(["durationSeconds"]);
    }
    expect(await storedDuration(session.id)).toBe(86_400);
  });
});

describe("start (spec 6.4, DESIGN-7 2.3)", () => {
  it("a completed session can be moved to a day after its completion time (no CHECK error)", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    const { session } = await walk(owner);
    const completed = await patchOk(owner, session.id, {
      version: session.version,
      status: "completed",
      startedAt: "2026-12-01T00:00:00Z",
      endedAt: "2026-12-01T01:00:00Z",
    });
    const moved = await patchOk(owner, session.id, { version: completed.version, startedAt: "2026-12-02T00:00:00Z" });
    expect(moved).toMatchObject({ startedAt: "2026-12-02T00:00:00.000Z", endedAt: "2026-12-01T01:00:00.000Z", durationSeconds: 3600 });
  });

  it.each([
    ["Asia/Tokyo", "2026-12-20T00:30:00+09:00", "2026-12-19T23:30:00+09:00", "2026-12-20", "2026-12-19"],
    ["America/New_York", "2026-12-20T00:30:00-05:00", "2026-12-19T23:30:00-05:00", "2026-12-20", "2026-12-19"],
  ])("in %s, moving the start from 00:30 to 23:30 of the day before moves the day list, history, map and progress", async (timezone, from, to, day, previous) => {
    const owner = await ownerIn(timezone);
    const session = await startEmpty(owner);
    const entry = await addEntry(owner, session.id, BENCH);
    await addSetTo(owner, session.id, entry.id, { weightKg: 60, reps: 8 });
    const completed = await patchOk(owner, session.id, { version: session.version, status: "completed", startedAt: from, endedAt: from });
    const where = async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-25T12:00:00Z"));
      const onDay = (asSessionList((await api.list(owner, `?date=${day}`)).json)).map((s) => s.id);
      const onPrevious = (asSessionList((await api.list(owner, `?date=${previous}`)).json)).map((s) => s.id);
      const history = ((await call(progressApi.history, "/api/v1/workout-history", { owner })).json as unknown as WorkoutHistoryPage).items;
      const map = (await call(contributionApi.GET, "/api/v1/contributions", { owner })).json as unknown as Contributions;
      const progress = (await call(progressApi.progress, `/api/v1/exercises/${BENCH}/progress?range=30d`, { owner, params: { id: BENCH } }))
        .json as unknown as ExerciseProgress;
      vi.useRealTimers();
      return {
        onDay,
        onPrevious,
        historyDate: history.find((item) => item.id === session.id)?.date,
        mapDays: map.workouts.map((cell) => cell.date),
        progressDays: progress.points.map((point) => point.date),
      };
    };
    expect(await where()).toEqual({ onDay: [session.id], onPrevious: [], historyDate: day, mapDays: [day], progressDays: [day] });
    await patchOk(owner, session.id, { version: completed.version, startedAt: to });
    expect(await where()).toEqual({ onDay: [], onPrevious: [session.id], historyDate: previous, mapDays: [previous], progressDays: [previous] });
  });
});

const asSessionList = (json: unknown) => (json as { items: WorkoutSession[] }).items;

describe("history duration (DESIGN-7 2.3)", () => {
  it("shows the entered value, else a cardio-only session's total, else none; never end − start", async () => {
    const owner = await createOwner();
    const complete = async (id: string, version: number, startedAt: string) =>
      patchOk(owner, id, { version, status: "completed", startedAt, endedAt: new Date(Date.parse(startedAt) + 7_200_000).toISOString() });

    const cardioOnly = await walk(owner, 3725);
    await complete(cardioOnly.session.id, cardioOnly.session.version, "2026-12-01T00:00:00Z");

    const mixed = await startEmpty(owner);
    const bench = await addEntry(owner, mixed.id, BENCH);
    await addSetTo(owner, mixed.id, bench.id, { weightKg: 60, reps: 8 });
    const walking = await addEntry(owner, mixed.id, WALKING);
    await addSetTo(owner, mixed.id, walking.id, { durationSeconds: 1200 });
    await complete(mixed.id, mixed.version, "2026-12-02T00:00:00Z");

    const entered = await startEmpty(owner);
    const bench2 = await addEntry(owner, entered.id, BENCH);
    await addSetTo(owner, entered.id, bench2.id, { weightKg: 60, reps: 8 });
    const withDuration = await patchOk(owner, entered.id, { version: entered.version, durationSeconds: 2700 });
    await complete(entered.id, withDuration.version, "2026-12-03T00:00:00Z");

    const items = ((await call(progressApi.history, "/api/v1/workout-history", { owner })).json as unknown as WorkoutHistoryPage).items;
    expect(Object.fromEntries(items.map((item) => [item.id, item.durationSeconds]))).toEqual({
      [cardioOnly.session.id]: 3725,
      [mixed.id]: null,
      [entered.id]: 2700,
    });
  });
});

describe("starting on a past day (DESIGN-7 2.5)", () => {
  /** Local wall clock of `instant` in `timezone`, "HH:MM:SS". */
  const clockIn = (instant: Date, timezone: string) =>
    new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(instant);

  it.each([
    // [zone, now (UTC), the owner's today there]
    ["Asia/Tokyo", "2026-12-31T14:30:00Z", "2026-12-31"], // 23:30 JST
    ["Asia/Tokyo", "2026-12-31T15:30:00Z", "2027-01-01"], // 00:30 JST
    ["America/New_York", "2027-01-01T04:30:00Z", "2026-12-31"], // 23:30 EST
    ["America/New_York", "2027-01-01T05:30:00Z", "2027-01-01"], // 00:30 EST
  ])("in %s at %s: a past date starts that day at the current local clock time; a date after today is 422", async (timezone, nowIso, today) => {
    const owner = await ownerIn(timezone);
    const now = new Date(nowIso);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);

    const tomorrow = await api.start(owner, { startedOn: nextDay(today) });
    expect(tomorrow.status).toBe(422);
    expect(Object.keys(errorOf(tomorrow).fields ?? {})).toEqual(["startedOn"]);
    expect((asSessionOrNull((await api.active(owner)).json))).toBeNull();

    const past = previousDay(previousDay(today));
    const response = await api.start(owner, { startedOn: past });
    expect(response.status, response.text).toBe(201);
    const started = new Date(asSession(response).startedAt);
    expect(toLocalDate(started, timezone)).toBe(past);
    expect(clockIn(started, timezone)).toBe(clockIn(now, timezone));
  });

  it("today is the same as omitting it (the server's now)", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    const before = Date.now();
    const response = await api.start(owner, { startedOn: toLocalDate(new Date(), "Asia/Tokyo") });
    expect(response.status, response.text).toBe(201);
    expect(Date.parse(asSession(response).startedAt)).toBeGreaterThanOrEqual(before - 5_000);
    expect(Date.parse(asSession(response).startedAt)).toBeLessThanOrEqual(Date.now() + 5_000);
  });

  it("works with a template, and a session in progress still refuses it with 409 active_session_exists", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    const template = await createTemplate(owner, "Legs", [BENCH]);
    const first = await api.start(owner, { templateId: template.id, startedOn: "2026-12-20" });
    expect(first.status, first.text).toBe(201);
    expect(asSession(first)).toMatchObject({ templateId: template.id, name: "Legs", exercises: [{ exerciseId: BENCH }] });
    expect(toLocalDate(new Date(asSession(first).startedAt), "Asia/Tokyo")).toBe("2026-12-20");
    const second = await api.start(owner, { startedOn: "2026-12-21" });
    expect(second.status).toBe(409);
    expect(errorOf(second).code).toBe("active_session_exists");
  });

  it("refuses a malformed startedOn (422)", async () => {
    const owner = await createOwner();
    for (const startedOn of ["2026-02-30", "2026/12/20", "2026-12-20T00:00:00Z", 20261220, null]) {
      const response = await api.start(owner, { startedOn });
      expect(response.status, String(startedOn)).toBe(422);
      expect(Object.keys(errorOf(response).fields ?? {})).toEqual(["startedOn"]);
    }
  });
});

const asSessionOrNull = (json: unknown) => (json as { session: WorkoutSession | null }).session;

function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function previousDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}
