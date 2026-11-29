import { and, asc, eq, inArray, isNull, notInArray, or, sql, type SQL } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import { exercises, workoutTemplateExercises, workoutTemplates } from "@/server/db/schema";
import type { SideMultiplier } from "@/server/db/tables/enums";
import { notFound, updateVersioned, type Transaction } from "@/server/http";

import type { CreateTemplate, ListTemplatesQuery, Template, TemplateExercise, UpdateTemplate } from "./schema";

/** A handler's `tx`, or the database itself (scripts, tests). */
export type Executor = Database | Transaction;

type TemplateRow = typeof workoutTemplates.$inferSelect;

/**
 * Where kept exercises are parked while a list is reordered. Positions are
 * unique per template and the constraint is not DEFERRABLE, so a reorder moves
 * the rows out of the way first and then to their final positions
 * (B-002). Far above any real position (at most
 * `TEMPLATE_EXERCISES_MAX - 1`), and positive to keep `position >= 0`.
 */
const PARK_OFFSET = 1_000_000;

/** Only `ownerId`'s own template `id`. Templates have no common catalog. */
function ownedBy(ownerId: string, id: string): SQL {
  return and(eq(workoutTemplates.id, id), eq(workoutTemplates.ownerId, ownerId))!;
}

/** Rows of template `templateId` that belong to `ownerId` (both conditions, never the template id alone). */
function rowsOf(ownerId: string, templateId: string): SQL {
  return and(eq(workoutTemplateExercises.templateId, templateId), eq(workoutTemplateExercises.ownerId, ownerId))!;
}

/** The exercises of the given templates, each list in display order. */
async function exercisesOf(db: Executor, ownerId: string, templateIds: string[]): Promise<Map<string, TemplateExercise[]>> {
  const byTemplate = new Map<string, TemplateExercise[]>(templateIds.map((id) => [id, []]));
  if (templateIds.length === 0) return byTemplate;
  const rows = await db
    .select({ templateId: workoutTemplateExercises.templateId, exercise: exercises })
    .from(workoutTemplateExercises)
    .innerJoin(exercises, eq(exercises.id, workoutTemplateExercises.exerciseId))
    .where(and(inArray(workoutTemplateExercises.templateId, templateIds), eq(workoutTemplateExercises.ownerId, ownerId)))
    .orderBy(asc(workoutTemplateExercises.templateId), asc(workoutTemplateExercises.position));
  for (const { templateId, exercise } of rows) {
    byTemplate.get(templateId)?.push({
      exerciseId: exercise.id,
      name: exercise.name,
      category: exercise.category,
      equipment: exercise.equipment,
      recordMode: exercise.recordMode,
      sideMultiplier: exercise.sideMultiplier as SideMultiplier,
      common: exercise.ownerId === null,
      archived: exercise.archivedAt !== null,
    });
  }
  return byTemplate;
}

function present(row: TemplateRow, templateExercises: TemplateExercise[]): Template {
  return {
    id: row.id,
    name: row.name,
    note: row.note,
    exercises: templateExercises,
    archived: row.archivedAt !== null,
    version: row.version,
  };
}

async function presentOne(db: Executor, ownerId: string, row: TemplateRow): Promise<Template> {
  return present(row, (await exercisesOf(db, ownerId, [row.id])).get(row.id) ?? []);
}

async function readOne(db: Executor, ownerId: string, id: string): Promise<Template | undefined> {
  const [row] = await db.select().from(workoutTemplates).where(ownedBy(ownerId, id));
  return row && presentOne(db, ownerId, row);
}

/**
 * `ownerId`'s templates ordered by name, then creation. Archived templates are
 * left out unless `includeArchived` (they stay readable by id).
 */
export async function listTemplates(db: Executor, ownerId: string, query: ListTemplatesQuery = {}): Promise<Template[]> {
  const conditions: SQL[] = [eq(workoutTemplates.ownerId, ownerId)];
  if (query.includeArchived !== "true") conditions.push(isNull(workoutTemplates.archivedAt));
  const rows = await db
    .select()
    .from(workoutTemplates)
    .where(and(...conditions))
    .orderBy(asc(workoutTemplates.name), asc(workoutTemplates.createdAt), asc(workoutTemplates.id));
  const byTemplate = await exercisesOf(
    db,
    ownerId,
    rows.map((row) => row.id),
  );
  return rows.map((row) => present(row, byTemplate.get(row.id) ?? []));
}

/** One of `ownerId`'s templates (archived included), or `null`. */
export async function getTemplate(db: Executor, ownerId: string, id: string): Promise<Template | null> {
  return (await readOne(db, ownerId, id)) ?? null;
}

/**
 * Checks that every id is a common exercise or one of `ownerId`'s own
 * (archived ones are allowed: a legacy decision). Anything else
 * is the same 404 as an unknown id, so another owner's exercise is not
 * revealed (spec 4.2). Nothing is snapshotted (the template shows the live
 * catalog row), so no lock beyond the one the FK check itself takes is needed.
 */
async function assertUsableExercises(db: Executor, ownerId: string, exerciseIds: string[]): Promise<void> {
  if (exerciseIds.length === 0) return;
  const found = await db
    .select({ id: exercises.id })
    .from(exercises)
    .where(and(inArray(exercises.id, exerciseIds), or(isNull(exercises.ownerId), eq(exercises.ownerId, ownerId))));
  if (found.length !== exerciseIds.length) throw notFound();
}

/**
 * Makes `exerciseIds` the ordered exercise list of template `templateId`.
 * Exercises that stay keep their rows; removed ones are deleted and new ones
 * inserted. Kept rows are moved in two UPDATEs (parked at a positive offset,
 * then to their final positions) so no intermediate state collides with the
 * unique position constraint. Callers hold the template row lock.
 */
async function replaceExercises(db: Executor, ownerId: string, templateId: string, exerciseIds: string[]): Promise<void> {
  const existing = await db
    .select({ exerciseId: workoutTemplateExercises.exerciseId })
    .from(workoutTemplateExercises)
    .where(rowsOf(ownerId, templateId));
  const wanted = new Set(exerciseIds);
  const kept = existing.map((row) => row.exerciseId).filter((id) => wanted.has(id));
  const keptSet = new Set(kept);

  await db
    .delete(workoutTemplateExercises)
    .where(
      exerciseIds.length === 0
        ? rowsOf(ownerId, templateId)
        : and(rowsOf(ownerId, templateId), notInArray(workoutTemplateExercises.exerciseId, exerciseIds)),
    );

  if (kept.length > 0) {
    const keptRows = and(rowsOf(ownerId, templateId), inArray(workoutTemplateExercises.exerciseId, kept));
    await db
      .update(workoutTemplateExercises)
      .set({ position: sql`${workoutTemplateExercises.position} + ${PARK_OFFSET}` })
      .where(keptRows);
    const finalPosition = sql.join(
      kept.map((id) => sql`WHEN ${id}::uuid THEN ${exerciseIds.indexOf(id)}::integer`),
      sql` `,
    );
    await db
      .update(workoutTemplateExercises)
      .set({ position: sql`CASE ${workoutTemplateExercises.exerciseId} ${finalPosition} END` })
      .where(keptRows);
  }

  const added = exerciseIds
    .map((exerciseId, position) => ({ ownerId, templateId, exerciseId, position }))
    .filter((row) => !keptSet.has(row.exerciseId));
  if (added.length > 0) await db.insert(workoutTemplateExercises).values(added);
}

/** Creates a template of `ownerId`'s own with its exercises in the given order. */
export async function createTemplate(db: Executor, ownerId: string, values: CreateTemplate): Promise<Template> {
  const { exerciseIds, ...fields } = values;
  await assertUsableExercises(db, ownerId, exerciseIds);
  const [row] = await db
    .insert(workoutTemplates)
    .values({ ownerId, ...fields })
    .returning();
  if (!row) throw new Error("workout template insert returned nothing");
  await replaceExercises(db, ownerId, row.id, exerciseIds);
  return presentOne(db, ownerId, row);
}

/**
 * Edits / reorders / archives / restores `ownerId`'s template `id` (spec 6.3).
 *
 * - Another owner's or an unknown id is a 404.
 * - `changes.version` must be the current version: it is in the WHERE of the
 *   template's UPDATE, which runs first and holds the row lock, so a second
 *   edit from the same version waits and then is a 409 `version_conflict`
 *   with the latest template. Every edit, including a reorder, bumps the version.
 * - `exerciseIds`, when sent, replaces the ordered list; omitted keeps it.
 * - Only the template's own rows change: sessions keep their own copies of
 *   the exercises (spec 6.3: changing a template does not affect existing sessions).
 */
export async function updateTemplate(db: Executor, ownerId: string, id: string, changes: UpdateTemplate): Promise<Template> {
  const { version, archived, exerciseIds, ...values } = changes;
  const owned = ownedBy(ownerId, id);
  const archivedAt =
    archived === undefined ? undefined : archived ? sql`COALESCE(${workoutTemplates.archivedAt}, now())` : null;

  return updateVersioned({
    update: async () => {
      const [updated] = await db
        .update(workoutTemplates)
        .set({ ...values, archivedAt, version: sql`${workoutTemplates.version} + 1`, updatedAt: sql`now()` })
        .where(and(owned, eq(workoutTemplates.version, version)))
        .returning();
      if (!updated) return undefined;
      if (exerciseIds !== undefined) {
        await assertUsableExercises(db, ownerId, exerciseIds);
        await replaceExercises(db, ownerId, id, exerciseIds);
      }
      return presentOne(db, ownerId, updated);
    },
    load: () => readOne(db, ownerId, id),
    represent: (latest) => latest,
  });
}
