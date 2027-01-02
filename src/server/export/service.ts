import { and, asc, eq } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import {
  authSessions,
  bodyGoals,
  bodyRecords,
  customMenuItems,
  customMenus,
  exercises,
  foodEntries,
  foodServings,
  foods,
  newsReadStates,
  nutritionTargets,
  onboardingStates,
  profiles,
  users,
  workoutSessionExercises,
  workoutSessions,
  workoutSets,
  workoutTemplateExercises,
  workoutTemplates,
  type OwnedTable,
} from "@/server/db/schema";
import type { Transaction } from "@/server/http";
import { DEFAULT_TIME_ZONE } from "@/shared/profile";
import { normalizeTimeZone, todayIn } from "@/shared/time";

/**
 * Version of the export format (spec 12.2). Bump it when a key is renamed,
 * removed or changes meaning; adding a key keeps the version.
 *
 * 2 (UX-2): exercises lost `nameEn` and session exercises `nameEnSnapshot`
 * (preset names are English only).
 * 3 (SEC-7): the profile lost `displayName`; `account.email` is the address
 * of the session that made the export (no email is kept on the user).
 * 4 (WK-3): the cardio record format. Exercises and session exercises can be
 * `category` / `recordMode(Snapshot)` `"cardio"`, and sets carry
 * `durationSeconds` and `distanceM` (metres); a reader of version 3 would
 * misread a cardio entry as an empty strength set.
 * 5 (ONB-3): the onboarding row gained `focus` ("workouts" | "meals" |
 * "both" | null), the intro's answer to what the user logs most.
 * 6 (WK-6): sessions gained `durationSeconds`, the duration the user entered
 * (null = not entered; a cardio-only session then counts its cardio time),
 * and `endedAt - startedAt` no longer means the duration: the start is
 * editable and may even be after `endedAt` (the completion time).
 * 7 (NEWS-1): `newsReadState` (`{ seenAt }` or null), how far the user has
 * read the service news. The news items themselves are service content and
 * are not exported.
 */
export const EXPORT_SCHEMA_VERSION = 7;

/**
 * The owned tables the export reads. Together with `exportExcludedTables`
 * (src/server/db/schema.ts) it must cover `ownedTables`; the integration test
 * tests/integration/export/export.test.ts fails otherwise.
 */
export const exportedTables: readonly OwnedTable[] = [
  profiles,
  onboardingStates,
  exercises,
  workoutTemplates,
  workoutTemplateExercises,
  workoutSessions,
  workoutSessionExercises,
  workoutSets,
  foods,
  foodServings,
  foodEntries,
  customMenus,
  customMenuItems,
  nutritionTargets,
  bodyRecords,
  bodyGoals,
  newsReadStates,
];

type Executor = Database | Transaction;

/**
 * The row as stored, minus `owner_id` (the whole file belongs to one owner)
 * and any `parent` key already implied by where the row is nested.
 */
function withoutOwner<T extends { ownerId: unknown }, K extends keyof T = never>(row: T, ...parent: K[]): Omit<T, "ownerId" | K> {
  const copy: Partial<T> = { ...row };
  delete copy.ownerId;
  for (const key of parent) delete copy[key];
  return copy as Omit<T, "ownerId" | K>;
}

function groupBy<T, K>(rows: readonly T[], key: (row: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const list = groups.get(key(row));
    if (list) list.push(row);
    else groups.set(key(row), [row]);
  }
  return groups;
}

/**
 * Everything the user owns, as one JSON-serializable document. Every query is
 * filtered by `owner_id = ownerId`; the shared catalog (`owner_id IS NULL`) is
 * never read, records only keep their reference ids to it. Run it inside a
 * repeatable-read transaction so all tables come from one snapshot.
 *
 * The order of the reads is fixed (the snapshot test locks a later table).
 */
export async function buildExport(db: Executor, ownerId: string, now: Date, sessionId: string | null) {
  const [user] = await db.select({ createdAt: users.createdAt }).from(users).where(eq(users.id, ownerId));
  // `account.email` is the address of the session making the export (no email is kept on the user,
  // SEC-7), read in the same snapshot; null when the request has no session (or it ended meanwhile).
  const [session] = sessionId
    ? await db
        .select({ email: authSessions.email })
        .from(authSessions)
        .where(and(eq(authSessions.id, sessionId), eq(authSessions.ownerId, ownerId)))
    : [];
  const email = session?.email ?? null;
  const [profile] = await db.select().from(profiles).where(eq(profiles.ownerId, ownerId));
  const [onboarding] = await db.select().from(onboardingStates).where(eq(onboardingStates.ownerId, ownerId));

  const ownExercises = await db
    .select()
    .from(exercises)
    .where(eq(exercises.ownerId, ownerId))
    .orderBy(asc(exercises.createdAt), asc(exercises.id));

  const templates = await db
    .select()
    .from(workoutTemplates)
    .where(eq(workoutTemplates.ownerId, ownerId))
    .orderBy(asc(workoutTemplates.createdAt), asc(workoutTemplates.id));
  const templateExercises = await db
    .select()
    .from(workoutTemplateExercises)
    .where(eq(workoutTemplateExercises.ownerId, ownerId))
    .orderBy(asc(workoutTemplateExercises.position));

  const sessions = await db
    .select()
    .from(workoutSessions)
    .where(eq(workoutSessions.ownerId, ownerId))
    .orderBy(asc(workoutSessions.startedAt), asc(workoutSessions.id));
  const sessionExercises = await db
    .select()
    .from(workoutSessionExercises)
    .where(eq(workoutSessionExercises.ownerId, ownerId))
    .orderBy(asc(workoutSessionExercises.position));
  const sets = await db
    .select()
    .from(workoutSets)
    .where(eq(workoutSets.ownerId, ownerId))
    .orderBy(asc(workoutSets.position));

  const ownFoods = await db
    .select()
    .from(foods)
    .where(eq(foods.ownerId, ownerId))
    .orderBy(asc(foods.createdAt), asc(foods.id));
  const servings = await db
    .select()
    .from(foodServings)
    .where(eq(foodServings.ownerId, ownerId))
    .orderBy(asc(foodServings.position));
  const entries = await db
    .select()
    .from(foodEntries)
    .where(eq(foodEntries.ownerId, ownerId))
    .orderBy(asc(foodEntries.localDate), asc(foodEntries.createdAt), asc(foodEntries.id));

  const menus = await db
    .select()
    .from(customMenus)
    .where(eq(customMenus.ownerId, ownerId))
    .orderBy(asc(customMenus.createdAt), asc(customMenus.id));
  const menuItems = await db
    .select()
    .from(customMenuItems)
    .where(eq(customMenuItems.ownerId, ownerId))
    .orderBy(asc(customMenuItems.position));

  const targets = await db
    .select()
    .from(nutritionTargets)
    .where(eq(nutritionTargets.ownerId, ownerId))
    .orderBy(asc(nutritionTargets.effectiveFrom));
  const records = await db
    .select()
    .from(bodyRecords)
    .where(eq(bodyRecords.ownerId, ownerId))
    .orderBy(asc(bodyRecords.localDate));
  const goals = await db
    .select()
    .from(bodyGoals)
    .where(eq(bodyGoals.ownerId, ownerId))
    .orderBy(asc(bodyGoals.startedAt), asc(bodyGoals.id));
  const [newsReadState] = await db
    .select({ seenAt: newsReadStates.seenAt })
    .from(newsReadStates)
    .where(eq(newsReadStates.ownerId, ownerId));

  const exercisesByTemplate = groupBy(templateExercises, (row) => row.templateId);
  const exercisesBySession = groupBy(sessionExercises, (row) => row.sessionId);
  const setsBySessionExercise = groupBy(sets, (row) => row.sessionExerciseId);
  const servingsByFood = groupBy(servings, (row) => row.foodId);
  const itemsByMenu = groupBy(menuItems, (row) => row.menuId);

  const timezone = (profile && normalizeTimeZone(profile.timezone)) ?? DEFAULT_TIME_ZONE;

  return {
    /** The user's local date of the export, for the file name. */
    localDate: todayIn(timezone, now),
    document: {
      schemaVersion: EXPORT_SCHEMA_VERSION,
      exportedAt: now.toISOString(),
      account: user ? { email, createdAt: user.createdAt } : null,
      profile: profile ? withoutOwner(profile) : null,
      onboarding: onboarding ? withoutOwner(onboarding) : null,
      exercises: ownExercises.map((row) => withoutOwner(row)),
      workoutTemplates: templates.map((template) => ({
        ...withoutOwner(template),
        exercises: (exercisesByTemplate.get(template.id) ?? []).map((row) => withoutOwner(row, "templateId")),
      })),
      workoutSessions: sessions.map((session) => ({
        ...withoutOwner(session),
        exercises: (exercisesBySession.get(session.id) ?? []).map((sessionExercise) => ({
          ...withoutOwner(sessionExercise, "sessionId"),
          sets: (setsBySessionExercise.get(sessionExercise.id) ?? []).map((row) => withoutOwner(row, "sessionExerciseId")),
        })),
      })),
      foods: ownFoods.map((food) => ({
        ...withoutOwner(food),
        servings: (servingsByFood.get(food.id) ?? []).map((row) => withoutOwner(row, "foodId")),
      })),
      foodEntries: entries.map((row) => withoutOwner(row)),
      customMenus: menus.map((menu) => ({
        ...withoutOwner(menu),
        items: (itemsByMenu.get(menu.id) ?? []).map((row) => withoutOwner(row, "menuId")),
      })),
      nutritionTargets: targets.map((row) => withoutOwner(row)),
      bodyRecords: records.map((row) => withoutOwner(row)),
      bodyGoals: goals.map((row) => withoutOwner(row)),
      newsReadState: newsReadState ? { seenAt: newsReadState.seenAt } : null,
    },
  };
}

/** `steadum-export-YYYY-MM-DD.json` for the user's local date. ASCII only. */
export function exportFileName(localDate: string): string {
  return `steadum-export-${localDate}.json`;
}

/**
 * `Content-Disposition` for the download (RFC 6266): a quoted ASCII
 * `filename` for old clients plus `filename*=UTF-8''…` (RFC 8187). The name is
 * percent-encoded, so the header value stays ASCII whatever it contains.
 */
export function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]|["\\]/g, "_");
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
