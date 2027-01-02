import { randomUUID } from "node:crypto";

import type { BrowserContext, Page } from "@playwright/test";
import postgres from "postgres";

import { addDays, last53Weeks } from "../../../src/shared/time/local-date";
import { expect } from "../fixtures";
import { signIn } from "../support/login";

/**
 * Fixed data of the visual snapshots (B-062). The browser clock is pinned to
 * {@link NOW} with `page.clock.setFixedTime`, and every record that the
 * screens show is written for days around {@link DAY} — never the day the
 * suite runs (lessons), and with timestamps set in the database where the API
 * would stamp the server's now. Only the user (a new one per test) and its ids
 * differ between runs; the screens show neither.
 */

/** The browser's today: a Monday, 19:30 in Tokyo (the owner's default zone). */
export const DAY = "2026-06-15";
export const NOW = new Date(`${DAY}T19:30:00+09:00`);

export type Locale = "ja" | "en";

let sql: postgres.Sql | undefined;

function db(): postgres.Sql {
  const url = process.env.E2E_DATABASE_URL;
  if (!url) throw new Error("E2E_DATABASE_URL is not set; global-setup did not run");
  sql ??= postgres(url, { max: 2, onnotice: () => undefined });
  return sql;
}

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

async function send<T>(page: Page, method: "post" | "patch" | "put", path: string, data: unknown): Promise<T> {
  const response = await page.request[method](path, { headers: headers(), data });
  expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return response.json() as Promise<T>;
}

/** Tokyo wall-clock time on `date` as an ISO instant. */
const at = (date: string, time: string) => new Date(`${date}T${time}:00+09:00`).toISOString();

async function exerciseId(page: Page, name: string): Promise<string> {
  const response = await page.request.get("/api/v1/exercises");
  const { items } = (await response.json()) as { items: { id: string; name: string }[] };
  const found = items.find((item) => item.name === name);
  if (!found) throw new Error(`no exercise ${name}`);
  return found.id;
}

async function foodId(page: Page, name: string): Promise<string> {
  const response = await page.request.get(`/api/v1/foods?q=${encodeURIComponent(name)}`);
  const { items } = (await response.json()) as { items: { id: string; name: string }[] };
  const food = items.find((item) => item.name === name);
  if (!food) throw new Error(`no food ${name}`);
  return food.id;
}

type Session = { id: string; version: number; exercises: { id: string }[] };

/** The id of the food's estimated portion of `quantity` grams. */
async function portionOf(page: Page, foodId: string, quantity: number): Promise<string> {
  const response = await page.request.get(`/api/v1/foods/${foodId}`);
  expect(response.status()).toBe(200);
  const { servings } = (await response.json()) as { servings: { id: string; quantity: number; provenance: string }[] };
  const serving = servings.find((candidate) => candidate.quantity === quantity && candidate.provenance === "estimate");
  if (!serving) throw new Error(`no estimated portion of ${quantity} for food ${foodId}`);
  return serving.id;
}

/**
 * A signed-in owner in `locale` with a week of records ending on {@link DAY}:
 * a nutrition target from a month before, three meals logged today (and a few
 * past days), body records with an active goal, a completed session three days
 * before and one in progress today with that session's sets as its targets.
 * Returns the in-progress session's id.
 */
export async function seedOwner(page: Page, context: BrowserContext, locale: Locale): Promise<{ sessionId: string; ownerId: string }> {
  const me = await signIn(context);
  if (locale === "en") await send(page, "patch", "/api/v1/profile", { version: 1, locale: "en" });
  const owner = me.userId;

  // Targets can only be saved from the server's today through the API, so the set is written directly.
  await db()`
    INSERT INTO nutrition_targets (owner_id, effective_from, calories, protein_g, fat_g, carb_g)
    VALUES (${owner}, ${addDays(DAY, -30)}, 2200, 130, 60, 260)`;

  // The first rice is logged from its estimated portion (茶碗1杯 150 g), so the meals screens picture 「約」 (FOOD-14).
  for (const [date, meal, name, quantity, portion] of [
    [DAY, "breakfast", "ごはん(精白米)", 150, true],
    [DAY, "breakfast", "鶏卵(全卵・生)", 50],
    [DAY, "lunch", "サラダチキン(プレーン)", 110],
    [DAY, "lunch", "ごはん(精白米)", 200],
    [DAY, "snack", "バナナ", 100],
    [addDays(DAY, -1), "dinner", "ごはん(精白米)", 180],
    [addDays(DAY, -2), "lunch", "サラダチキン(プレーン)", 110],
  ] as const) {
    const id = await foodId(page, name);
    const servingId = portion === true ? await portionOf(page, id, quantity) : undefined;
    await send(page, "post", "/api/v1/food-entries", { foodId: id, localDate: date, meal, quantity, ...(servingId === undefined ? {} : { servingId }) });
  }

  for (const [offset, weightKg, bodyFatPercent] of [
    [-28, 73.4, 21.2],
    [-21, 72.8, 20.9],
    [-14, 72.1, 20.4],
    [-7, 71.6, 20.1],
    [0, 71.2, 19.8],
  ] as const) {
    await send(page, "put", `/api/v1/body-records/${addDays(DAY, offset)}`, { weightKg, bodyFatPercent, version: null });
  }
  await db()`
    INSERT INTO body_goals (owner_id, target_weight_kg, target_body_fat_percent, deadline, status, start_weight_kg, start_body_fat_percent, started_at)
    VALUES (${owner}, 68, 17, ${addDays(DAY, 90)}, 'active', 73.4, 21.2, ${at(addDays(DAY, -28), "08:00")})`;

  const bench = await exerciseId(page, "Barbell Bench Press");
  const curl = await exerciseId(page, "Dumbbell Biceps Curl");
  const template = await send<{ id: string }>(page, "post", "/api/v1/workout-templates", { name: locale === "en" ? "Chest and arms" : "胸と腕", exerciseIds: [bench, curl] });

  const previous = await send<Session>(page, "post", "/api/v1/workout-sessions", { templateId: template.id });
  const [prevBench, prevCurl] = previous.exercises;
  for (const set of [
    { kind: "warmup", weightKg: 40, reps: 10 },
    { kind: "working", weightKg: 60, reps: 8 },
    { kind: "working", weightKg: 62.5, reps: 6 },
  ]) {
    await send(page, "post", `/api/v1/workout-sessions/${previous.id}/exercises/${prevBench!.id}/sets`, set);
  }
  await send(page, "post", `/api/v1/workout-sessions/${previous.id}/exercises/${prevCurl!.id}/sets`, { kind: "working", weightKg: 12, reps: 10 });
  const latest = (await (await page.request.get(`/api/v1/workout-sessions/${previous.id}`)).json()) as Session;
  await send(page, "patch", `/api/v1/workout-sessions/${previous.id}`, { version: latest.version, status: "completed" });
  await db()`
    UPDATE workout_sessions SET started_at = ${at(addDays(DAY, -3), "18:00")}, ended_at = ${at(addDays(DAY, -3), "19:05")}, duration_seconds = 3900
    WHERE id = ${previous.id}`;

  const current = await send<Session>(page, "post", "/api/v1/workout-sessions", { templateId: template.id });
  await send(page, "post", `/api/v1/workout-sessions/${current.id}/exercises/${current.exercises[0]!.id}/sets`, { kind: "warmup", weightKg: 40, reps: 10 });
  await send(page, "post", `/api/v1/workout-sessions/${current.id}/exercises/${current.exercises[0]!.id}/sets`, { kind: "working", weightKg: 60, reps: 8 });
  await db()`UPDATE workout_sessions SET started_at = ${at(DAY, "18:40")} WHERE id = ${current.id}`;

  return { sessionId: current.id, ownerId: owner };
}

/**
 * A signed-in owner in `locale` with a mixed session in progress on {@link DAY}
 * (WK-4, spec 6.4): started from a template of Barbell Bench Press and Running,
 * whose previous completed session three days before gives both targets; the
 * bench has a working set and the run one entry with a time and a distance.
 * Returns the in-progress session's id.
 */
export async function seedCardioSession(page: Page, context: BrowserContext, locale: Locale): Promise<{ sessionId: string }> {
  await signIn(context);
  if (locale === "en") await send(page, "patch", "/api/v1/profile", { version: 1, locale: "en" });
  const bench = await exerciseId(page, "Barbell Bench Press");
  const running = await exerciseId(page, "Running");
  const template = await send<{ id: string }>(page, "post", "/api/v1/workout-templates", { name: locale === "en" ? "Bench and run" : "ベンチとラン", exerciseIds: [bench, running] });
  const setsOf = (session: Session, index: number) => `/api/v1/workout-sessions/${session.id}/exercises/${session.exercises[index]!.id}/sets`;

  const previous = await send<Session>(page, "post", "/api/v1/workout-sessions", { templateId: template.id });
  await send(page, "post", setsOf(previous, 0), { kind: "working", weightKg: 60, reps: 8 });
  await send(page, "post", setsOf(previous, 1), { durationSeconds: 1815, distanceM: 5250 });
  await send(page, "post", setsOf(previous, 1), { durationSeconds: 300 });
  const latest = (await (await page.request.get(`/api/v1/workout-sessions/${previous.id}`)).json()) as Session;
  await send(page, "patch", `/api/v1/workout-sessions/${previous.id}`, { version: latest.version, status: "completed" });
  await db()`
    UPDATE workout_sessions SET started_at = ${at(addDays(DAY, -3), "07:00")}, ended_at = ${at(addDays(DAY, -3), "07:45")}
    WHERE id = ${previous.id}`;

  const current = await send<Session>(page, "post", "/api/v1/workout-sessions", { templateId: template.id });
  await send(page, "post", setsOf(current, 0), { kind: "working", weightKg: 62.5, reps: 8 });
  await send(page, "post", setsOf(current, 1), { durationSeconds: 1900, distanceM: 5500 });
  await db()`UPDATE workout_sessions SET started_at = ${at(DAY, "18:40")} WHERE id = ${current.id}`;
  return { sessionId: current.id };
}

/**
 * The consistency map counts up to the server's today, so its response is fixed to
 * 53 weeks ending on `today` ({@link DAY} unless given) with a steady pattern of records; `areas` leaves a map
 * empty when the screen shot must agree with an account that has no record of that area, and `today: false` leaves
 * today's cell empty when the account's records are on past days (ONB-7), so the maps agree with Today's cards.
 */
export async function fixContributions(page: Page, today: string = DAY, areas: { workouts?: boolean; meals?: boolean; today?: boolean } = {}) {
  const weeks = last53Weeks(today);
  const days = weeks.flat().filter((date) => (areas.today === false ? date < today : date <= today));
  const workouts = areas.workouts === false ? [] : days.flatMap((date, index) => (index % 3 === 0 ? [{ date, count: 4 + (index % 4) * 3, level: (1 + (index % 4)) as 1 | 2 | 3 | 4 }] : []));
  const meals = areas.meals === false ? [] : days.flatMap((date, index) => (index % 5 === 4 ? [] : [{ date, count: 1 + (index % 4), level: (1 + (index % 4)) as 1 | 2 | 3 | 4 }]));
  await page.route("**/api/v1/contributions", (route) => route.fulfill({ json: { today, from: weeks[0]![0]!, workouts, meals } }));
}

/** The exercise of {@link fixCardioProgress}: Running's progress answered with fixed points. */
export const CARDIO_EXERCISE_ID = "5f0c2a52-8a43-4f55-9d6e-0b3a3c1f7a10";

/**
 * Running's progress over 90 days ending on {@link DAY}, fixed (WK-5): six days,
 * one of them without a distance (no pace point), times from 20 minutes to over an hour.
 */
export async function fixCardioProgress(page: Page) {
  const point = (back: number, seconds: number, metres: number | null) => ({
    date: addDays(DAY, -back),
    sessionIds: [randomUUID()],
    totalDurationSeconds: seconds,
    totalDistanceM: metres,
    averagePaceSecondsPerKm: metres === null ? null : Math.round((seconds * 1000) / metres),
  });
  const body = {
    exercise: { id: CARDIO_EXERCISE_ID, name: "Running", archived: false },
    recordMode: "cardio",
    range: "90d",
    today: DAY,
    from: addDays(DAY, -89),
    points: [point(60, 1815, 5250), point(45, 2400, 7000), point(30, 1200, null), point(21, 3725, 12340), point(9, 1500, 4500), point(2, 1900, 5500)],
  };
  await page.route(`**/api/v1/exercises/${CARDIO_EXERCISE_ID}/progress*`, (route) => route.fulfill({ json: body }));
}

/** The exercise of {@link fixStrengthProgress}: Barbell Bench Press's progress answered with fixed points. */
export const STRENGTH_EXERCISE_ID = "7c1e4b2a-3d5f-4a6b-8c9d-0e1f2a3b4c5d";

/** Barbell Bench Press over 90 days ending on {@link DAY}, fixed: six days, volumes into the thousands (WK-5 axis). */
export async function fixStrengthProgress(page: Page) {
  const point = (back: number, totalVolumeKg: number, maxWeightKg: number) => ({ date: addDays(DAY, -back), sessionIds: [randomUUID()], totalVolumeKg, maxWeightKg });
  const body = {
    exercise: { id: STRENGTH_EXERCISE_ID, name: "Barbell Bench Press", archived: false },
    recordMode: "weighted",
    range: "90d",
    today: DAY,
    from: addDays(DAY, -89),
    points: [point(70, 1920, 60), point(52, 2400, 62.5), point(38, 2160, 65), point(24, 2880, 67.5), point(10, 3120, 70), point(3, 3360, 72.5)],
  };
  await page.route(`**/api/v1/exercises/${STRENGTH_EXERCISE_ID}/progress*`, (route) => route.fulfill({ json: body }));
}
