import { eq, isNull } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import {
  bodyGoals,
  bodyRecords,
  customMenuItems,
  customMenus,
  exercises,
  foodEntries,
  foodServings,
  foods,
  nutritionTargets,
  profiles,
  users,
  workoutSessionExercises,
  workoutSets,
  workoutTemplateExercises,
  workoutTemplates,
} from "@/server/db/schema";
import { closeTestDb, getTestDb, uniqueTestId } from "../../support/db";
import {
  createExercise,
  createFood,
  createSession,
  createSessionExercise,
  createUser,
  expectConstraintViolation,
} from "./fixtures";

const db = getTestDb();

afterAll(async () => {
  await closeTestDb();
});

const entry = (ownerId: string, foodId: string | null, overrides: Partial<typeof foodEntries.$inferInsert> = {}) => ({
  ownerId,
  foodId,
  localDate: "2026-11-01",
  meal: "lunch" as const,
  nameSnapshot: "白米",
  unitSnapshot: "g" as const,
  quantity: 150,
  ...overrides,
});

describe("users and profiles", () => {
  it("rejects a second user with the same Google subject", async () => {
    const sub = uniqueTestId("sub");
    await db.insert(users).values({ googleSub: sub });
    await expectConstraintViolation(
      () => db.insert(users).values({ googleSub: sub }),
      "users_google_sub_unique",
      "23505",
    );
  });

  it.each([1.19, 1.91])("rejects activity factor %s outside 1.2–1.9", async (activityFactor) => {
    const user = await createUser(db);
    await expectConstraintViolation(
      () => db.insert(profiles).values({ ownerId: user.id, activityFactor }),
      "profile_activity_factor_range",
      "23514",
    );
  });

  it.each([1.2, 1.9])("accepts activity factor %s at the range boundary", async (activityFactor) => {
    const user = await createUser(db);
    const [row] = await db.insert(profiles).values({ ownerId: user.id, activityFactor }).returning();
    expect(row?.activityFactor).toBe(activityFactor);
  });

  it("rejects an unknown BMR sex and locale", async () => {
    const user = await createUser(db);
    await expectConstraintViolation(
      () => db.insert(profiles).values({ ownerId: user.id, bmrSex: "other" as never }),
      "profile_bmr_sex_valid",
      "23514",
    );
    await expectConstraintViolation(
      () => db.insert(profiles).values({ ownerId: user.id, locale: "fr" as never }),
      "profile_locale_valid",
      "23514",
    );
  });
});

describe("exercises", () => {
  it("rejects an unknown category and record mode", async () => {
    const user = await createUser(db);
    await expectConstraintViolation(
      () => createExercise(db, user.id, { category: "neck" as never }),
      "exercise_category_valid",
      "23514",
    );
    await expectConstraintViolation(
      () => createExercise(db, user.id, { recordMode: "timed" as never }),
      "exercise_record_mode_valid",
      "23514",
    );
  });

  it("allows side multiplier 1 or 2 only", async () => {
    const user = await createUser(db);
    await createExercise(db, user.id, { sideMultiplier: 2 });
    await expectConstraintViolation(
      () => createExercise(db, user.id, { sideMultiplier: 3 }),
      "exercise_side_multiplier_valid",
      "23514",
    );
  });


  it("rejects a catalog slug on a user's own exercise", async () => {
    const user = await createUser(db);
    await expectConstraintViolation(
      () => createExercise(db, user.id, { catalogSlug: uniqueTestId("slug") }),
      "exercise_catalog_slug_only_common",
      "23514",
    );
  });

  it("rejects a template exercise whose owner differs from the template's owner", async () => {
    const owner = await createUser(db);
    const other = await createUser(db);
    const exercise = await createExercise(db, owner.id);
    const [template] = await db.insert(workoutTemplates).values({ ownerId: owner.id, name: "A" }).returning();
    await expectConstraintViolation(
      () =>
        db
          .insert(workoutTemplateExercises)
          .values({ ownerId: other.id, templateId: template!.id, exerciseId: exercise.id, position: 0 }),
      "workout_template_exercise_template_fk",
      "23503",
    );
  });
});

describe("workout sessions", () => {
  it("allows only one active session per user", async () => {
    const user = await createUser(db);
    await createSession(db, user.id);
    await expectConstraintViolation(() => createSession(db, user.id), "workout_one_active_per_owner", "23505");
  });

  it("allows any number of completed sessions next to the active one", async () => {
    const user = await createUser(db);
    await createSession(db, user.id);
    const startedAt = new Date("2026-11-01T10:00:00Z");
    const endedAt = new Date("2026-11-01T11:00:00Z");
    await createSession(db, user.id, { status: "completed", startedAt, endedAt });
    await createSession(db, user.id, { status: "completed", startedAt, endedAt });
  });

  it("does not let another user's active session block this user", async () => {
    const a = await createUser(db);
    const b = await createUser(db);
    await createSession(db, a.id);
    await createSession(db, b.id);
  });

  it("requires an end time exactly when completed; an edited start may be after it (WK-6)", async () => {
    const user = await createUser(db);
    await expectConstraintViolation(
      () => createSession(db, user.id, { status: "completed" }),
      "workout_session_ended_iff_completed",
      "23514",
    );
    // A session completed on the 1st and moved to the 2nd is valid (DESIGN-7 2.4).
    await createSession(db, user.id, {
      status: "completed",
      startedAt: new Date("2026-11-02T10:00:00Z"),
      endedAt: new Date("2026-11-01T09:00:00Z"),
    });
  });

  it("keeps an entered duration between 60 and 86,400 seconds (WK-6)", async () => {
    const user = await createUser(db);
    for (const durationSeconds of [60, 86_400, null]) {
      await createSession(db, user.id, { status: "completed", endedAt: new Date(), durationSeconds });
    }
    for (const durationSeconds of [59, 86_401, 0]) {
      await expectConstraintViolation(
        () => createSession(db, user.id, { status: "completed", endedAt: new Date(), durationSeconds }),
        "workout_session_duration_range",
        "23514",
      );
    }
  });

  it("rejects added weight and assistance weight on the same set", async () => {
    const user = await createUser(db);
    const exercise = await createExercise(db, user.id, { recordMode: "bodyweight", equipment: "bodyweight" });
    const session = await createSession(db, user.id);
    const sessionExercise = await createSessionExercise(db, user.id, session.id, exercise.id);
    const set = { ownerId: user.id, sessionExerciseId: sessionExercise.id, kind: "working" as const, reps: 8 };

    await db.insert(workoutSets).values({ ...set, position: 0, addedWeightKg: 10 });
    await db.insert(workoutSets).values({ ...set, position: 1, assistanceWeightKg: 20 });
    await expectConstraintViolation(
      () => db.insert(workoutSets).values({ ...set, position: 2, addedWeightKg: 10, assistanceWeightKg: 20 }),
      "workout_set_added_xor_assistance",
      "23514",
    );
  });

  it("requires added and assistance weights to be positive", async () => {
    const user = await createUser(db);
    const exercise = await createExercise(db, user.id);
    const session = await createSession(db, user.id);
    const sessionExercise = await createSessionExercise(db, user.id, session.id, exercise.id);
    const set = { ownerId: user.id, sessionExerciseId: sessionExercise.id, kind: "working" as const, position: 0 };
    await expectConstraintViolation(
      () => db.insert(workoutSets).values({ ...set, addedWeightKg: 0 }),
      "workout_set_added_weight_positive",
      "23514",
    );
    await expectConstraintViolation(
      () => db.insert(workoutSets).values({ ...set, assistanceWeightKg: -5 }),
      "workout_set_assistance_weight_positive",
      "23514",
    );
  });

  it("only knows warmup and working set kinds", async () => {
    const user = await createUser(db);
    const exercise = await createExercise(db, user.id);
    const session = await createSession(db, user.id);
    const sessionExercise = await createSessionExercise(db, user.id, session.id, exercise.id);
    await db.insert(workoutSets).values({ ownerId: user.id, sessionExerciseId: sessionExercise.id, position: 0, kind: "warmup" });
    await expectConstraintViolation(
      () =>
        db
          .insert(workoutSets)
          .values({ ownerId: user.id, sessionExerciseId: sessionExercise.id, position: 1, kind: "dropset" as never }),
      "workout_set_kind_valid",
      "23514",
    );
  });

  it("rejects a set owned by someone other than the session exercise's owner", async () => {
    const owner = await createUser(db);
    const other = await createUser(db);
    const session = await createSession(db, owner.id);
    const sessionExercise = await createSessionExercise(db, owner.id, session.id, null);
    await expectConstraintViolation(
      () =>
        db
          .insert(workoutSets)
          .values({ ownerId: other.id, sessionExerciseId: sessionExercise.id, position: 0, kind: "working" }),
      "workout_set_session_exercise_fk",
      "23503",
    );
  });

  it("keeps the session exercise snapshot when the exercise row goes away", async () => {
    const user = await createUser(db);
    const exercise = await createExercise(db, user.id, { name: "消える種目" });
    const session = await createSession(db, user.id);
    const sessionExercise = await createSessionExercise(db, user.id, session.id, exercise.id);
    await db.delete(exercises).where(eq(exercises.id, exercise.id));
    const [row] = await db.select().from(workoutSessionExercises).where(eq(workoutSessionExercises.id, sessionExercise.id));
    expect(row).toMatchObject({ exerciseId: null, nameSnapshot: "自作ベンチ", recordModeSnapshot: "weighted" });
  });

  it("rejects a session exercise owned by someone other than the session's owner", async () => {
    const owner = await createUser(db);
    const other = await createUser(db);
    const session = await createSession(db, owner.id);
    await expectConstraintViolation(
      () => createSessionExercise(db, other.id, session.id, null),
      "workout_session_exercise_session_fk",
      "23503",
    );
  });
});

describe("foods and meals", () => {
  it("requires calories and PFC on a user's own food but not on common foods", async () => {
    const user = await createUser(db);
    await expectConstraintViolation(
      () => createFood(db, user.id, { calories: null }),
      "food_owned_requires_core_nutrients",
      "23514",
    );
    // A common food may lack any value (spec 7.2). Rolled back so the shared catalog stays untouched.
    const rollback = new Error("rollback");
    let common: typeof foods.$inferSelect | undefined;
    await expect(
      db.transaction(async (tx) => {
        [common] = await tx
          .insert(foods)
          .values({ ownerId: null, catalogSlug: uniqueTestId("food"), name: "欠損食品", nameEn: "Missing", searchKey: "欠損食品", baseUnit: "g", kind: "product", origin: "typical" })
          .returning();
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(common).toMatchObject({ calories: null, proteinG: null, sugarG: null });
  });

  it("rejects negative nutrient values and unknown base units", async () => {
    const user = await createUser(db);
    await expectConstraintViolation(() => createFood(db, user.id, { saltG: -0.1 }), "food_salt_non_negative", "23514");
    await expectConstraintViolation(
      () => createFood(db, user.id, { baseUnit: "oz" as never }),
      "food_base_unit_valid",
      "23514",
    );
  });

  it("requires positive serving quantities", async () => {
    const user = await createUser(db);
    const food = await createFood(db, user.id);
    await expectConstraintViolation(
      () => db.insert(foodServings).values({ ownerId: user.id, foodId: food.id, kind: "package", label: "1袋", quantity: 0, position: 0 }),
      "food_serving_quantity_positive",
      "23514",
    );
  });

  it.each([0, -1])("rejects food entry quantity %s", async (quantity) => {
    const user = await createUser(db);
    const food = await createFood(db, user.id);
    await expectConstraintViolation(
      () => db.insert(foodEntries).values(entry(user.id, food.id, { quantity })),
      "food_entry_quantity_positive",
      "23514",
    );
  });

  it("stores entry snapshots with missing nutrient values as NULL", async () => {
    const user = await createUser(db);
    const [row] = await db
      .insert(foodEntries)
      .values(entry(user.id, null, { calories: 234, proteinG: 3.8, fatG: 0.5, carbG: 55.7 }))
      .returning();
    expect(row).toMatchObject({ calories: 234, sugarG: null, fiberG: null, saltG: null, nameSnapshot: "白米", unitSnapshot: "g" });
  });

  it("rejects unknown meal slots", async () => {
    const user = await createUser(db);
    await expectConstraintViolation(
      () => db.insert(foodEntries).values(entry(user.id, null, { meal: "brunch" as never })),
      "food_entry_meal_valid",
      "23514",
    );
  });

  it("keeps the entry snapshot when the food row goes away", async () => {
    const user = await createUser(db);
    const food = await createFood(db, user.id);
    const [created] = await db.insert(foodEntries).values(entry(user.id, food.id, { calories: 150 })).returning();
    await db.delete(foods).where(eq(foods.id, food.id));
    const [row] = await db.select().from(foodEntries).where(eq(foodEntries.id, created!.id));
    expect(row).toMatchObject({ foodId: null, nameSnapshot: "白米", calories: 150 });
  });

  it("rejects a menu item owned by someone other than the menu's owner", async () => {
    const owner = await createUser(db);
    const other = await createUser(db);
    const food = await createFood(db, other.id);
    const [menu] = await db.insert(customMenus).values({ ownerId: owner.id, name: "朝" }).returning();
    await expectConstraintViolation(
      () => db.insert(customMenuItems).values({ ownerId: other.id, menuId: menu!.id, foodId: food.id, quantity: 100, position: 0 }),
      "custom_menu_item_menu_fk",
      "23503",
    );
  });

  it("rejects a serving owned by someone other than the food's owner", async () => {
    const owner = await createUser(db);
    const other = await createUser(db);
    const food = await createFood(db, owner.id);
    await expectConstraintViolation(
      () => db.insert(foodServings).values({ ownerId: other.id, foodId: food.id, kind: "serving", label: "1食", quantity: 100, position: 0 }),
      "food_serving_food_owner_fk",
      "23503",
    );
  });

  it("requires an English name and a kind on common foods, and no kind on own foods", async () => {
    const user = await createUser(db);
    await expectConstraintViolation(
      () => db.insert(foods).values({ ownerId: null, catalogSlug: uniqueTestId("food"), name: "英名なし", searchKey: "英名なし", baseUnit: "g", kind: "ingredient", origin: "typical" }),
      "food_common_requires_name_en",
      "23514",
    );
    await expectConstraintViolation(
      () => db.insert(foods).values({ ownerId: null, catalogSlug: uniqueTestId("food"), name: "区分なし", nameEn: "No kind", searchKey: "区分なし", baseUnit: "g", origin: "typical" }),
      "food_kind_only_common",
      "23514",
    );
    await expectConstraintViolation(() => createFood(db, user.id, { kind: "product" }), "food_kind_only_common", "23514");
    const own = await createFood(db, user.id);
    expect(own.kind).toBeNull();
  });

  it("requires an English label on common servings", async () => {
    const [common] = await db.select().from(foods).where(isNull(foods.ownerId)).limit(1);
    await expectConstraintViolation(
      () => db.insert(foodServings).values({ ownerId: null, foodId: common!.id, kind: "serving", label: "英名なし", quantity: 10, position: 999 }),
      "food_serving_common_requires_label_en",
      "23514",
    );
  });

  it("requires positive custom menu item quantities", async () => {
    const user = await createUser(db);
    const food = await createFood(db, user.id);
    const [menu] = await db.insert(customMenus).values({ ownerId: user.id, name: "朝" }).returning();
    await expectConstraintViolation(
      () => db.insert(customMenuItems).values({ ownerId: user.id, menuId: menu!.id, foodId: food.id, quantity: 0, position: 0 }),
      "custom_menu_item_quantity_positive",
      "23514",
    );
  });

  it("allows one nutrition target set per effective date", async () => {
    const user = await createUser(db);
    const target = { ownerId: user.id, effectiveFrom: "2026-11-01", calories: 2000, proteinG: 120, fatG: 60, carbG: 240 };
    await db.insert(nutritionTargets).values(target);
    await expectConstraintViolation(
      () => db.insert(nutritionTargets).values(target),
      "nutrition_target_one_per_owner_date",
      "23505",
    );
  });

  // DESIGN-7: a set carries either no split (saved in grams only) or three whole percents totalling 100.
  it.each([
    ["a total of 99", { proteinPct: 20, fatPct: 25, carbPct: 54 }],
    ["a total of 101", { proteinPct: 20, fatPct: 25, carbPct: 56 }],
    ["a share over 100", { proteinPct: 101, fatPct: -1, carbPct: 0 }],
    ["only some shares", { proteinPct: 20, fatPct: 80, carbPct: null }],
  ])("refuses a split with %s", async (_label, split) => {
    const user = await createUser(db);
    await expectConstraintViolation(
      () => db.insert(nutritionTargets).values({ ownerId: user.id, effectiveFrom: "2026-11-01", calories: 2000, proteinG: 100, fatG: 56, carbG: 275, ...split }),
      "nutrition_target_pfc_split",
      "23514",
    );
  });

  it("keeps a set with no split and one whose split totals 100", async () => {
    const user = await createUser(db);
    const base = { ownerId: user.id, calories: 2000, proteinG: 100, fatG: 56, carbG: 275 };
    await db.insert(nutritionTargets).values({ ...base, effectiveFrom: "2026-11-01" });
    await db.insert(nutritionTargets).values({ ...base, effectiveFrom: "2026-11-02", proteinPct: 0, fatPct: 0, carbPct: 100 });
    const rows = await db.select().from(nutritionTargets).where(eq(nutritionTargets.ownerId, user.id));
    expect(rows.map((row) => [row.proteinPct, row.fatPct, row.carbPct])).toEqual(expect.arrayContaining([[null, null, null], [0, 0, 100]]));
  });
});

describe("body records and goals", () => {
  it("allows one body record per user per local date", async () => {
    const user = await createUser(db);
    await db.insert(bodyRecords).values({ ownerId: user.id, localDate: "2026-11-02", weightKg: 70 });
    await expectConstraintViolation(
      () => db.insert(bodyRecords).values({ ownerId: user.id, localDate: "2026-11-02", weightKg: 71 }),
      "body_record_one_per_owner_date",
      "23505",
    );
    // Another user on the same date is fine.
    const other = await createUser(db);
    await db.insert(bodyRecords).values({ ownerId: other.id, localDate: "2026-11-02", weightKg: 60 });
  });

  it("rejects non-positive weight and body fat outside 0–100", async () => {
    const user = await createUser(db);
    await expectConstraintViolation(
      () => db.insert(bodyRecords).values({ ownerId: user.id, localDate: "2026-11-03", weightKg: 0 }),
      "body_record_weight_positive",
      "23514",
    );
    await expectConstraintViolation(
      () => db.insert(bodyRecords).values({ ownerId: user.id, localDate: "2026-11-03", weightKg: 70, bodyFatPercent: 101 }),
      "body_record_body_fat_range",
      "23514",
    );
  });

  it("allows only one active body goal per user", async () => {
    const user = await createUser(db);
    await db.insert(bodyGoals).values({ ownerId: user.id, targetWeightKg: 65, status: "active" });
    await expectConstraintViolation(
      () => db.insert(bodyGoals).values({ ownerId: user.id, targetWeightKg: 64, status: "active" }),
      "body_goal_one_active_per_owner",
      "23505",
    );
    const endedAt = new Date();
    await db.insert(bodyGoals).values({ ownerId: user.id, targetWeightKg: 66, status: "achieved", endedAt });
    await db.insert(bodyGoals).values({ ownerId: user.id, targetWeightKg: 67, status: "cancelled", endedAt });
  });

  it("requires an end time exactly when a goal is no longer active", async () => {
    const user = await createUser(db);
    await expectConstraintViolation(
      () => db.insert(bodyGoals).values({ ownerId: user.id, targetWeightKg: 66, status: "achieved" }),
      "body_goal_ended_iff_closed",
      "23514",
    );
  });
});
