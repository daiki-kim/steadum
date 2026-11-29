import { randomUUID } from "node:crypto";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

const PATH = "/api/v1/foods";

type Food = { id: string; name: string; version: number; archived: boolean; servings: { id: string; label: string }[] };

test.describe("foods API (production build, real session)", () => {
  test("search, create, edit, candidates, archive with the session cookie; another user sees 404; no session is 401", async ({
    page,
    browser,
    baseURL,
    playwright,
  }) => {
    await signIn(page.context());
    const api = page.request;
    const headers = () => ({ origin: baseURL!, "Idempotency-Key": randomUUID() });

    const search = await api.get(`${PATH}?q=${encodeURIComponent("WHITE RICE")}`);
    expect(search.status()).toBe(200);
    const { items } = (await search.json()) as { items: (Food & { common: boolean; nameEn: string })[] };
    expect(items.some((f) => f.common && f.nameEn === "Cooked white rice")).toBe(true);

    const createdRes = await api.post(PATH, {
      headers: headers(),
      data: {
        name: "E2E プロテイン",
        baseUnit: "g",
        calories: 380,
        proteinG: 75,
        fatG: 6,
        carbG: 8,
        servings: [{ kind: "serving", label: "1スクープ", quantity: 30 }],
      },
    });
    expect(createdRes.status()).toBe(201);
    const created = (await createdRes.json()) as Food;
    expect(created).toMatchObject({ name: "E2E プロテイン", sugarG: null, version: 1 });

    const edited = await api.patch(`${PATH}/${created.id}`, {
      headers: headers(),
      data: { version: 1, saltG: 0.4 },
    });
    expect(edited.status()).toBe(200);
    expect(await edited.json()).toMatchObject({ calories: 380, saltG: 0.4, version: 2 });

    const added = await api.post(`${PATH}/${created.id}/servings`, {
      headers: headers(),
      data: { kind: "package", label: "1袋", quantity: 1000 },
    });
    expect(added.status()).toBe(201);
    const withTwo = (await added.json()) as Food;
    const reordered = await api.put(`${PATH}/${created.id}/servings/order`, {
      headers: headers(),
      data: { servingIds: withTwo.servings.map((s) => s.id).reverse() },
    });
    expect(reordered.status()).toBe(200);
    expect(((await reordered.json()) as Food).servings.map((s) => s.label)).toEqual(["1袋", "1スクープ"]);

    const removed = await api.delete(`${PATH}/${created.id}/servings/${withTwo.servings[0]!.id}`, { headers: headers() });
    expect(removed.status()).toBe(200);
    expect(((await removed.json()) as Food).servings.map((s) => s.label)).toEqual(["1袋"]);

    const stale = await api.patch(`${PATH}/${created.id}`, { headers: headers(), data: { version: 1, name: "古い" } });
    expect(stale.status()).toBe(409);

    const archived = await api.patch(`${PATH}/${created.id}`, { headers: headers(), data: { version: 2, archived: true } });
    expect(await archived.json()).toMatchObject({ archived: true, version: 3 });
    const listed = (await (await api.get(PATH)).json()) as { items: Food[] };
    expect(listed.items.map((f) => f.id)).not.toContain(created.id);

    const otherContext = await browser.newContext();
    await signIn(otherContext);
    const foreign = await otherContext.request.get(`${PATH}/${created.id}`);
    expect(foreign.status()).toBe(404);
    expect(await foreign.json()).toEqual((await (await otherContext.request.get(`${PATH}/${randomUUID()}`)).json()) as unknown);
    await otherContext.close();

    const anonymous = await playwright.request.newContext({ baseURL });
    expect((await anonymous.get(PATH)).status()).toBe(401);
    await anonymous.dispose();
  });
});
