import { randomUUID } from "node:crypto";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

const PATH = "/api/v1/exercises";

type Exercise = { id: string; name: string; common: boolean; archived: boolean; version: number; category: string };

test.describe("exercise catalog API (production build, real session)", () => {
  test("list → create → edit → archive with the session cookie; common is read-only; no session is 401", async ({
    page,
    baseURL,
    playwright,
  }) => {
    await signIn(page.context());
    const api = page.request;
    const headers = () => ({ origin: baseURL!, "Idempotency-Key": randomUUID() });
    const listIds = async (query = "") => {
      const response = await api.get(`${PATH}${query}`);
      expect(response.status()).toBe(200);
      return ((await response.json()) as { items: Exercise[] }).items;
    };

    const initial = await listIds();
    expect(initial.length).toBeGreaterThan(0);
    expect(initial.every((e) => e.common)).toBe(true);
    const common = initial[0]!;

    const created = await api.post(PATH, {
      headers: headers(),
      data: { name: "E2E 種目", category: "arms", equipment: "cable", recordMode: "weighted", sideMultiplier: 2 },
    });
    expect(created.status()).toBe(201);
    const mine = (await created.json()) as Exercise;
    expect(mine).toMatchObject({ name: "E2E 種目", common: false, archived: false, version: 1 });

    const arms = await listIds("?category=arms&equipment=cable");
    expect(arms.map((e) => e.id)).toContain(mine.id);
    expect(arms.every((e) => e.category === "arms")).toBe(true);

    const edited = await api.patch(`${PATH}/${mine.id}`, { headers: headers(), data: { version: 1, name: "E2E 種目(改)" } });
    expect(edited.status()).toBe(200);
    expect(await edited.json()).toMatchObject({ name: "E2E 種目(改)", sideMultiplier: 2, version: 2 });

    const stale = await api.patch(`${PATH}/${mine.id}`, { headers: headers(), data: { version: 1, name: "古い" } });
    expect(stale.status()).toBe(409);

    const archived = await api.patch(`${PATH}/${mine.id}`, { headers: headers(), data: { version: 2, archived: true } });
    expect(archived.status()).toBe(200);
    expect((await listIds()).map((e) => e.id)).not.toContain(mine.id);
    expect((await listIds("?includeArchived=true")).map((e) => e.id)).toContain(mine.id);
    expect(await (await api.get(`${PATH}/${mine.id}`)).json()).toMatchObject({ name: "E2E 種目(改)", archived: true });

    const unknown = await api.patch(`${PATH}/${randomUUID()}`, { headers: headers(), data: { version: 1, name: "x" } });
    const toCommon = await api.patch(`${PATH}/${common.id}`, { headers: headers(), data: { version: common.version, name: "x" } });
    expect(toCommon.status()).toBe(404);
    expect(await toCommon.text()).toBe(await unknown.text());

    const anonymous = await playwright.request.newContext({ baseURL });
    expect((await anonymous.get(PATH)).status()).toBe(401);
    await anonymous.dispose();
  });

  test("another user's exercise is the same 404 as an unknown id", async ({ browser }) => {
    const ownerContext = await browser.newContext();
    const strangerContext = await browser.newContext();
    await signIn(ownerContext);
    await signIn(strangerContext);
    const baseURL = process.env.E2E_BASE_URL!;
    const created = await ownerContext.request.post(`${baseURL}${PATH}`, {
      headers: { origin: baseURL, "Idempotency-Key": randomUUID() },
      data: { name: "私の種目", category: "core", equipment: "bodyweight", recordMode: "bodyweight" },
    });
    const mine = (await created.json()) as Exercise;

    const foreign = await strangerContext.request.get(`${baseURL}${PATH}/${mine.id}`);
    const unknown = await strangerContext.request.get(`${baseURL}${PATH}/${randomUUID()}`);
    expect(foreign.status()).toBe(404);
    expect(await foreign.text()).toBe(await unknown.text());
    const list = (await (await strangerContext.request.get(`${baseURL}${PATH}`)).json()) as { items: Exercise[] };
    expect(list.items.map((e) => e.id)).not.toContain(mine.id);
    await ownerContext.close();
    await strangerContext.close();
  });
});
