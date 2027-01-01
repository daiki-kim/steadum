import { randomUUID } from "node:crypto";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

const PATH = "/api/v1/nutrition-targets";

test.describe("nutrition targets API (production build, real session)", () => {
  test("GET → POST → GET with the session cookie; stale version is 409; no session is 401", async ({
    page,
    baseURL,
    playwright,
  }) => {
    await signIn(page.context());
    const api = page.request;
    const post = (data: unknown) =>
      api.post(PATH, { headers: { origin: baseURL!, "Idempotency-Key": randomUUID() }, data });

    const empty = await api.get(PATH);
    expect(empty.status()).toBe(200);
    const { date } = (await empty.json()) as { date: string };
    expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(await empty.json()).toEqual({ date, target: null });

    const created = await post({ calories: 2200, proteinPct: 25, fatPct: 25, carbPct: 50, version: null });
    expect(created.status()).toBe(201);
    expect(await created.json()).toMatchObject({ effectiveFrom: date, calories: 2200, proteinG: 138, fatG: 61, carbG: 275, proteinPct: 25, version: 1 });

    const replaced = await post({ calories: 2000, proteinPct: 20, fatPct: 25, carbPct: 55, version: 1 });
    expect(replaced.status()).toBe(200);
    expect(await replaced.json()).toMatchObject({ effectiveFrom: date, calories: 2000, proteinG: 100, fatG: 56, carbG: 275, version: 2 });

    // The grams are derived, never sent; a split that does not total 100 is refused on `pfcTotal`.
    const grams = await post({ calories: 2000, proteinG: 100, fatG: 56, carbG: 275, version: 2 });
    expect(grams.status()).toBe(422);
    const off = await post({ calories: 2000, proteinPct: 20, fatPct: 25, carbPct: 56, version: 2 });
    expect(off.status()).toBe(422);
    expect(await off.json()).toMatchObject({ error: { code: "validation_failed", fields: { pfcTotal: expect.any(String) } } });

    const stale = await post({ calories: 1800, proteinPct: 20, fatPct: 25, carbPct: 55, version: 1 });
    expect(stale.status()).toBe(409);
    expect(await stale.json()).toMatchObject({ error: { code: "version_conflict", current: { version: 2 } } });

    const current = await api.get(PATH);
    expect(await current.json()).toMatchObject({ date, target: { calories: 2000, version: 2 } });

    const anonymous = await playwright.request.newContext({ baseURL });
    expect((await anonymous.get(PATH)).status()).toBe(401);
    await anonymous.dispose();
  });
});
