import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import { translateConstraintError } from "@/server/http";

import { closeTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, createWidget, ensureWidgetTable, getWidget, patchWidget, widgetCount } from "./support";

beforeAll(async () => {
  vi.stubEnv("DATABASE_URL", testDatabaseUrl());
  await ensureWidgetTable();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await closeAllDbClients();
  await closeTestDb();
});

const post = (owner: string, body: unknown) =>
  call(createWidget, "/api/v1/widgets", { method: "POST", owner, key: randomUUID(), body });

const patch = (owner: string, id: string, body: unknown) =>
  call(patchWidget, `/api/v1/widgets/${id}`, { method: "PATCH", owner, key: randomUUID(), params: { id }, body });

describe("optimistic locking", () => {
  it("increments version on update and returns 409 version_conflict with the latest representation", async () => {
    const owner = await createOwner();
    const id = (await post(owner, { name: "lock", quantity: 1 })).json!.id as string;

    const first = await patch(owner, id, { version: 1, quantity: 5 });
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ quantity: 5, version: 2 });

    const stale = await patch(owner, id, { version: 1, quantity: 7 });
    expect(stale.status).toBe(409);
    expect(stale.json).toEqual({
      error: {
        code: "version_conflict",
        message: "The resource was changed by another request.",
        current: first.json,
      },
    });
    const now = await call(getWidget, `/api/v1/widgets/${id}`, { owner, params: { id } });
    expect(now.json).toEqual(first.json);
  });

  it("keeps omitted keys and clears keys sent as null", async () => {
    const owner = await createOwner();
    const id = (await post(owner, { name: "partial", quantity: 4, note: "keep me" })).json!.id as string;

    const renamed = await patch(owner, id, { version: 1, name: "renamed" });
    expect(renamed.json).toMatchObject({ name: "renamed", quantity: 4, note: "keep me", version: 2 });

    const cleared = await patch(owner, id, { version: 2, note: null });
    expect(cleared.json).toMatchObject({ name: "renamed", quantity: 4, note: null, version: 3 });
  });
});

describe("constraint violations", () => {
  it("maps a unique violation to 409 with the route's field and code", async () => {
    const owner = await createOwner();
    await post(owner, { name: "dup", quantity: 1 });
    const res = await post(owner, { name: "dup", quantity: 1 });
    expect(res.status).toBe(409);
    expect(res.json).toEqual({
      error: {
        code: "duplicate_name",
        message: "A widget with this name already exists.",
        fields: { name: "A widget with this name already exists." },
      },
    });
    expect(res.text).not.toMatch(/widgets_owner_name_unique|duplicate key|INSERT/);
    expect(await widgetCount(owner)).toBe(1);
  });

  it("maps a CHECK violation to 422 on the mapped field", async () => {
    const owner = await createOwner();
    const res = await post(owner, { name: "zero", quantity: 0 });
    expect(res.status).toBe(422);
    expect(res.json).toEqual({
      error: { code: "validation_failed", message: "Must be greater than 0.", fields: { quantity: "Must be greater than 0." } },
    });
    expect(res.text).not.toMatch(/widgets_quantity_positive|violates/);
  });

  it("maps a CHECK violation on update too", async () => {
    const owner = await createOwner();
    const id = (await post(owner, { name: "upd", quantity: 1 })).json!.id as string;
    const res = await patch(owner, id, { version: 1, quantity: -3 });
    expect(res.status).toBe(422);
    expect(res.json!.error.fields).toEqual({ quantity: "Must be greater than 0." });
  });

  it("maps an unmapped foreign-key violation to 422 without fields or driver text", async () => {
    const owner = await createOwner();
    const res = await post(owner, { name: "orphan", quantity: 1, parentId: randomUUID() });
    expect(res.status).toBe(422);
    expect(res.json).toEqual({ error: { code: "validation_failed", message: "A referenced record does not exist." } });
    expect(res.text).not.toMatch(/parent_id|foreign key|widgets/);
  });

  it("leaves non-constraint errors to the caller", () => {
    expect(translateConstraintError(new Error("boom"))).toBeUndefined();
    expect(translateConstraintError(Object.assign(new Error("syntax"), { code: "42601" }))).toBeUndefined();
  });

  it("lets a rule override the default status", () => {
    const pg = Object.assign(new Error("dup"), { code: "23505", constraint_name: "slot_unique" });
    const translated = translateConstraintError(pg, { slot_unique: { status: 422, code: "slot_taken", field: "slot" } });
    expect(translated?.status).toBe(422);
    expect(translated?.toBody().error).toMatchObject({ code: "slot_taken", fields: { slot: expect.any(String) } });
  });

  it("finds the Postgres error through wrapping causes", () => {
    const pg = Object.assign(new Error("duplicate key value violates ..."), { code: "23505", constraint_name: "x_unique" });
    const wrapped = new Error("Failed query: INSERT ...", { cause: pg });
    const translated = translateConstraintError(wrapped, { x_unique: { field: "x" } });
    expect(translated?.status).toBe(409);
    expect(translated?.toBody()).toEqual({
      error: {
        code: "conflict",
        message: "The value conflicts with an existing record.",
        fields: { x: "The value conflicts with an existing record." },
      },
    });
  });
});
