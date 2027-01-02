import { expect } from "vitest";

import type { Database } from "@/server/db/client";
import {
  allowedAccounts,
  authSessions,
  bodyGoals,
  bodyRecords,
  customMenuItems,
  customMenus,
  exercises,
  foodEntries,
  foodServings,
  foods,
  idempotencyRecords,
  newsReadStates,
  nutritionTargets,
  onboardingStates,
  profiles,
  users,
  workoutTemplateExercises,
  workoutSessionExercises,
  workoutSessions,
  workoutSets,
  workoutTemplates,
} from "@/server/db/schema";
import { nutrientSources } from "@/server/db/tables/meals";
import { normalizeSearch } from "@/shared/search";

import { uniqueTestEmail, uniqueTestId } from "../../support/db";

/** Postgres error fields, whether the driver error is thrown directly or wrapped by drizzle. */
type PgErrorFields = { code?: string; constraint_name?: string };

function pgError(error: unknown): PgErrorFields {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current && typeof current === "object"; depth += 1) {
    const fields = current as PgErrorFields & { cause?: unknown };
    if (fields.code && /^[0-9A-Z]{5}$/.test(fields.code)) return fields;
    current = fields.cause;
  }
  return {};
}

/** Asserts that `action` is rejected by the database constraint `constraint` (SQLSTATE `code`). */
export async function expectConstraintViolation(
  action: () => Promise<unknown>,
  constraint: string,
  code: "23505" | "23514" | "23503" | "23502",
): Promise<void> {
  let caught: unknown;
  try {
    await action();
  } catch (error) {
    caught = error;
  }
  expect(caught, `expected ${constraint} to reject the write`).toBeDefined();
  expect(pgError(caught)).toMatchObject({ code, constraint_name: constraint });
}

export async function createUser(db: Database) {
  const [user] = await db
    .insert(users)
    .values({ googleSub: uniqueTestId("sub") })
    .returning();
  if (!user) throw new Error("user insert returned nothing");
  return user;
}

export async function createExercise(db: Database, ownerId: string, overrides: Partial<typeof exercises.$inferInsert> = {}) {
  const [row] = await db
    .insert(exercises)
    .values({
      ownerId,
      name: "自作ベンチ",
      category: "chest",
      equipment: "barbell",
      recordMode: "weighted",
      sideMultiplier: 1,
      ...overrides,
    })
    .returning();
  if (!row) throw new Error("exercise insert returned nothing");
  return row;
}

export async function createSession(db: Database, ownerId: string, overrides: Partial<typeof workoutSessions.$inferInsert> = {}) {
  const [row] = await db
    .insert(workoutSessions)
    .values({ ownerId, name: "Push", status: "active", startedAt: new Date(), ...overrides })
    .returning();
  if (!row) throw new Error("session insert returned nothing");
  return row;
}

export async function createSessionExercise(db: Database, ownerId: string, sessionId: string, exerciseId: string | null) {
  const [row] = await db
    .insert(workoutSessionExercises)
    .values({
      ownerId,
      sessionId,
      exerciseId,
      position: 0,
      nameSnapshot: "自作ベンチ",
      recordModeSnapshot: "weighted",
      sideMultiplierSnapshot: 1,
    })
    .returning();
  if (!row) throw new Error("session exercise insert returned nothing");
  return row;
}

/** An own food (origin `user`, every given value sourced `user`) unless `overrides` say otherwise. */
export async function createFood(db: Database, ownerId: string, overrides: Partial<typeof foods.$inferInsert> = {}) {
  const values = { ownerId, name: "自作食品", baseUnit: "g" as const, calories: 100, proteinG: 10, fatG: 5, carbG: 3, ...overrides };
  const [row] = await db
    .insert(foods)
    .values({ origin: "user", searchKey: normalizeSearch(values.name), ...nutrientSources(values, "user"), ...values })
    .returning();
  if (!row) throw new Error("food insert returned nothing");
  return row;
}

/**
 * Creates one row in every owned table for a fresh user, so withdrawal tests
 * can prove that deleting the user leaves nothing behind. `email` is the
 * address that user's session signed in with (sessions hold it, SEC-7).
 */
export async function createUserWithEverything(db: Database) {
  const user = await createUser(db);
  const ownerId = user.id;
  const email = uniqueTestEmail();
  await db.insert(profiles).values({ ownerId, heightCm: 172.5, activityFactor: 1.55 });
  await db.insert(onboardingStates).values({ ownerId, intro: "completed", dismissedHints: ["today", "meals"] });
  await db.insert(authSessions).values({
    ownerId,
    tokenHash: uniqueTestId("token"),
    expiresAt: new Date(Date.now() + 60_000),
    email,
  });
  await db.insert(allowedAccounts).values({ ownerId, email });
  const exercise = await createExercise(db, ownerId);
  const [template] = await db.insert(workoutTemplates).values({ ownerId, name: "Push day" }).returning();
  await db.insert(workoutTemplateExercises).values({ ownerId, templateId: template!.id, exerciseId: exercise.id, position: 0 });
  const session = await createSession(db, ownerId, { templateId: template!.id });
  const sessionExercise = await createSessionExercise(db, ownerId, session.id, exercise.id);
  await db.insert(workoutSets).values({ ownerId, sessionExerciseId: sessionExercise.id, position: 0, kind: "working", weightKg: 60, reps: 8 });
  const food = await createFood(db, ownerId);
  await db.insert(foodServings).values({ ownerId, foodId: food.id, kind: "serving", label: "1食", quantity: 120, position: 0 });
  await db.insert(foodEntries).values({
    ownerId,
    foodId: food.id,
    localDate: "2026-11-01",
    meal: "breakfast",
    nameSnapshot: food.name,
    unitSnapshot: "g",
    quantity: 120,
    calories: 120,
    proteinG: 12,
    fatG: 6,
    carbG: 3.6,
  });
  const [menu] = await db.insert(customMenus).values({ ownerId, name: "朝定食" }).returning();
  await db.insert(customMenuItems).values({ ownerId, menuId: menu!.id, foodId: food.id, quantity: 100, position: 0 });
  await db.insert(nutritionTargets).values({ ownerId, effectiveFrom: "2026-11-01", calories: 2200, proteinG: 140, fatG: 60, carbG: 260 });
  await db.insert(bodyRecords).values({ ownerId, localDate: "2026-11-01", weightKg: 70.2, bodyFatPercent: 18.5 });
  await db.insert(bodyGoals).values({ ownerId, targetWeightKg: 68, status: "active", startWeightKg: 70.2 });
  await db.insert(newsReadStates).values({ ownerId, seenAt: new Date("2026-11-02T00:00:00.000Z") });
  await db.insert(idempotencyRecords).values({
    ownerId,
    routeKey: "POST /api/v1/food-entries",
    idempotencyKey: uniqueTestId("idem"),
    requestHash: "hash",
    responseStatus: 201,
    responseBody: { ok: true },
    expiresAt: new Date(Date.now() + 60_000),
  });

  return { ...user, email };
}
