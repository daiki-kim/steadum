import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";

import { closeTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, createWidget, ensureWidgetTable, patchWidget, widgetCount } from "./support";

let owner: string;

beforeAll(async () => {
  vi.stubEnv("DATABASE_URL", testDatabaseUrl());
  await ensureWidgetTable();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await closeAllDbClients();
  await closeTestDb();
});

async function post(body: unknown) {
  owner ??= await createOwner();
  return call(createWidget, "/api/v1/widgets", { method: "POST", owner, key: randomUUID(), body });
}

describe("422 field errors", () => {
  it("rejects a string where a number is expected instead of coercing it", async () => {
    const res = await post({ name: "a", quantity: "12" });
    expect(res.status).toBe(422);
    expect(res.json?.error.code).toBe("validation_failed");
    expect(Object.keys(res.json!.error.fields)).toEqual(["quantity"]);
    expect(await widgetCount(owner)).toBe(0);
  });

  it("rejects a fractional integer instead of truncating it", async () => {
    const res = await post({ name: "a", quantity: 1.5 });
    expect(res.status).toBe(422);
    expect(Object.keys(res.json!.error.fields)).toEqual(["quantity"]);
    expect(await widgetCount(owner)).toBe(0);
  });

  it("rejects an integer beyond int4 before it reaches the database", async () => {
    owner ??= await createOwner();
    const id = (await post({ name: `big-${randomUUID()}`, quantity: 1 })).json!.id as string;
    const res = await call(patchWidget, `/api/v1/widgets/${id}`, {
      method: "PATCH",
      owner,
      key: randomUUID(),
      params: { id },
      body: { version: 3_000_000_000 },
    });
    expect(res.status).toBe(422);
    expect(Object.keys(res.json!.error.fields)).toEqual(["version"]);
  });

  it("maps a numeric overflow the schema let through (22003) to 422, not 500", async () => {
    // The test schema's `quantity` is a plain int (no int4 bound) on purpose.
    const fresh = await createOwner();
    const res = await call(createWidget, "/api/v1/widgets", {
      method: "POST",
      owner: fresh,
      key: randomUUID(),
      body: { name: "overflow", quantity: 3_000_000_000 },
    });
    expect(res.status).toBe(422);
    expect(res.json).toEqual({ error: { code: "validation_failed", message: "A number is out of range." } });
    expect(res.text).not.toMatch(/out of range for type|integer/);
    expect(await widgetCount(fresh)).toBe(0);
  });

  it("reports every invalid field at once", async () => {
    const res = await post({ name: "", quantity: null, parentId: "123" });
    expect(res.status).toBe(422);
    expect(Object.keys(res.json!.error.fields).sort()).toEqual(["name", "parentId", "quantity"]);
    for (const message of Object.values(res.json!.error.fields)) expect(typeof message).toBe("string");
  });

  it("reports a body that is not an object under _root", async () => {
    const res = await post([1, 2]);
    expect(res.status).toBe(422);
    expect(Object.keys(res.json!.error.fields)).toEqual(["_root"]);
  });

  it("rejects a fractional or string version with 422, without touching the row", async () => {
    owner ??= await createOwner();
    const made = await post({ name: `v-${randomUUID()}`, quantity: 3 });
    const id = made.json!.id as string;
    for (const version of [1.5, "1", 0, -1]) {
      const res = await call(patchWidget, `/api/v1/widgets/${id}`, {
        method: "PATCH",
        owner,
        key: randomUUID(),
        params: { id },
        body: { version, quantity: 9 },
      });
      expect(res.status, `version ${JSON.stringify(version)}`).toBe(422);
      expect(Object.keys(res.json!.error.fields)).toEqual(["version"]);
    }
    const after = await call(patchWidget, `/api/v1/widgets/${id}`, {
      method: "PATCH",
      owner,
      key: randomUUID(),
      params: { id },
      body: { version: 1 },
    });
    expect(after.json).toMatchObject({ quantity: 3, version: 2 });
  });
});
