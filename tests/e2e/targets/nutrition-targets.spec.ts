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

    const created = await post({ calories: 2200, proteinG: 150, fatG: 60, carbG: 260, version: null });
    expect(created.status()).toBe(201);
    expect(await created.json()).toMatchObject({ effectiveFrom: date, calories: 2200, version: 1 });

    const replaced = await post({ calories: 2000, proteinG: 150.5, fatG: 60, carbG: 230, version: 1 });
    expect(replaced.status()).toBe(200);
    expect(await replaced.json()).toMatchObject({ effectiveFrom: date, calories: 2000, proteinG: 150.5, version: 2 });

    const stale = await post({ calories: 1800, proteinG: 150, fatG: 60, carbG: 200, version: 1 });
    expect(stale.status()).toBe(409);
    expect(await stale.json()).toMatchObject({ error: { code: "version_conflict", current: { version: 2 } } });

    const current = await api.get(PATH);
    expect(await current.json()).toMatchObject({ date, target: { calories: 2000, version: 2 } });

    const anonymous = await playwright.request.newContext({ baseURL });
    expect((await anonymous.get(PATH)).status()).toBe(401);
    await anonymous.dispose();
  });
});
