import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import { workoutTemplates } from "@/server/db/schema";
import { catalogId } from "@/server/db/seed";
import { templateRoutes, type Template } from "@/server/templates";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";

/**
 * Spec 6.3-1 (GAP-3): a template is a reusable menu, not tied to a weekday or a
 * planned date. The API has no way to give it one: such keys are refused on
 * create and update (strict bodies), ignored by the list (no schedule filter),
 * and the template tables have no date or weekday column to store one in.
 */

const db = getTestDb();
const routes = templateRoutes(testAuth);
const PATH = "/api/v1/workout-templates";
const BENCH = catalogId("exercise", "barbell-bench-press");

/** Every spelling of "when" a client might try: weekday, a planned date, a recurrence. */
const SCHEDULE_KEYS: Record<string, unknown>[] = [
  { weekday: 1 },
  { weekdays: [1, 3, 5] },
  { dayOfWeek: "monday" },
  { daysOfWeek: ["mon", "thu"] },
  { date: "2026-12-01" },
  { localDate: "2026-12-01" },
  { scheduledDate: "2026-12-01" },
  { scheduledOn: "2026-12-01" },
  { plannedDate: "2026-12-01" },
  { dueDate: "2026-12-01" },
  { schedule: { weekday: 1 } },
  { recurrence: "FREQ=WEEKLY;BYDAY=MO" },
  { repeat: "weekly" },
];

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

function create(owner: string, body: unknown) {
  return call(routes.create, PATH, { method: "POST", owner, key: crypto.randomUUID(), body });
}

function patch(owner: string, id: string, body: unknown) {
  return call(routes.update, `${PATH}/${id}`, { method: "PATCH", owner, key: crypto.randomUUID(), body, params: { id } });
}

describe("templates carry no weekday or planned date (spec 6.3-1)", () => {
  it("POST refuses every schedule key with 422 and stores nothing; the same body without it is created", async () => {
    const owner = await createOwner();
    for (const extra of SCHEDULE_KEYS) {
      const response = await create(owner, { name: "Push", exerciseIds: [BENCH], ...extra });
      expect(response.status, JSON.stringify(extra)).toBe(422);
      expect(response.json?.error.code).toBe("validation_failed");
    }
    expect(await db.select().from(workoutTemplates).where(eq(workoutTemplates.ownerId, owner))).toHaveLength(0);

    const plain = await create(owner, { name: "Push", exerciseIds: [BENCH] });
    expect(plain.status).toBe(201);
    expect(Object.keys(plain.json!).sort()).toEqual(["archived", "exercises", "id", "name", "note", "version"]);
  });

  it("PATCH refuses every schedule key with 422 and leaves the template (and its version) as it was", async () => {
    const owner = await createOwner();
    const made = (await create(owner, { name: "Push", exerciseIds: [BENCH] })).json as unknown as Template;
    for (const extra of SCHEDULE_KEYS) {
      const response = await patch(owner, made.id, { version: made.version, ...extra });
      expect(response.status, JSON.stringify(extra)).toBe(422);
    }
    const [row] = await db.select().from(workoutTemplates).where(eq(workoutTemplates.id, made.id));
    expect(row).toMatchObject({ name: "Push", version: 1 });
  });

  it("the list has no schedule filter: weekday/date query keys are ignored, every template is listed", async () => {
    const owner = await createOwner();
    await create(owner, { name: "A", exerciseIds: [BENCH] });
    await create(owner, { name: "B", exerciseIds: [] });
    const all = await call(routes.list, PATH, { owner });
    expect(all.status).toBe(200);
    const names = (all.json as unknown as { items: Template[] }).items.map((t) => t.name).sort();
    expect(names).toEqual(["A", "B"]);
    for (const query of ["?weekday=1", "?date=2026-12-01", "?scheduledDate=2026-12-01&weekday=mon"]) {
      const filtered = await call(routes.list, `${PATH}${query}`, { owner });
      expect(filtered.status, query).toBe(200);
      expect((filtered.json as unknown as { items: Template[] }).items.map((t) => t.name).sort(), query).toEqual(names);
    }
  });

  it("the template tables have no date, weekday or schedule column (only the audit timestamps)", async () => {
    const rows = await db.execute<{ table_name: string; column_name: string; data_type: string }>(sql`
      SELECT table_name, column_name, data_type FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name IN ('workout_templates', 'workout_template_exercises')`);
    const columns = [...rows];
    expect(columns.map((c) => c.table_name)).toContain("workout_templates");
    expect(columns.map((c) => c.table_name)).toContain("workout_template_exercises");
    const temporal = columns.filter((c) => /date|time|interval/.test(c.data_type)).map((c) => `${c.table_name}.${c.column_name}`).sort();
    expect(temporal).toEqual([
      "workout_templates.archived_at",
      "workout_templates.created_at",
      "workout_templates.updated_at",
    ]);
    const named = columns.filter((c) => c.column_name !== "updated_at" && /day|date|week|schedul|plan|recur|repeat/i.test(c.column_name));
    expect(named.map((c) => `${c.table_name}.${c.column_name}`)).toEqual([]);
  });
});
