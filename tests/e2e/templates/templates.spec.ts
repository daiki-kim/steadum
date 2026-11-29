import { randomUUID } from "node:crypto";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

const PATH = "/api/v1/workout-templates";

type Template = { id: string; name: string; note: string; archived: boolean; version: number; exercises: { exerciseId: string }[] };

test.describe("workout template API (production build, real session)", () => {
  test("create → reorder → archive with the session cookie; another user's template is the unknown-id 404; no session is 401", async ({
    browser,
    playwright,
  }) => {
    const baseURL = process.env.E2E_BASE_URL!;
    const ownerContext = await browser.newContext();
    const strangerContext = await browser.newContext();
    await signIn(ownerContext);
    await signIn(strangerContext);
    const api = ownerContext.request;
    const headers = () => ({ origin: baseURL, "Idempotency-Key": randomUUID() });

    const catalog = (await (await api.get(`${baseURL}/api/v1/exercises`)).json()) as { items: { id: string }[] };
    const [first, second] = catalog.items.map((e) => e.id);

    const created = await api.post(`${baseURL}${PATH}`, { headers: headers(), data: { name: "E2E Push", note: "メモ", exerciseIds: [first, second] } });
    expect(created.status()).toBe(201);
    const mine = (await created.json()) as Template;
    expect(mine).toMatchObject({ name: "E2E Push", note: "メモ", archived: false, version: 1 });
    expect(mine.exercises.map((e) => e.exerciseId)).toEqual([first, second]);

    const reordered = await api.patch(`${baseURL}${PATH}/${mine.id}`, { headers: headers(), data: { version: 1, exerciseIds: [second, first] } });
    expect(reordered.status()).toBe(200);
    expect(((await reordered.json()) as Template).exercises.map((e) => e.exerciseId)).toEqual([second, first]);

    const stale = await api.patch(`${baseURL}${PATH}/${mine.id}`, { headers: headers(), data: { version: 1, name: "古い" } });
    expect(stale.status()).toBe(409);

    expect((await api.patch(`${baseURL}${PATH}/${mine.id}`, { headers: headers(), data: { version: 2, archived: true } })).status()).toBe(200);
    const active = (await (await api.get(`${baseURL}${PATH}`)).json()) as { items: Template[] };
    expect(active.items.map((t) => t.id)).not.toContain(mine.id);
    const all = (await (await api.get(`${baseURL}${PATH}?includeArchived=true`)).json()) as { items: Template[] };
    expect(all.items.find((t) => t.id === mine.id)).toMatchObject({ archived: true, version: 3 });

    const foreign = await strangerContext.request.get(`${baseURL}${PATH}/${mine.id}`);
    const unknown = await strangerContext.request.get(`${baseURL}${PATH}/${randomUUID()}`);
    expect(foreign.status()).toBe(404);
    expect(await foreign.text()).toBe(await unknown.text());

    const anonymous = await playwright.request.newContext({ baseURL });
    expect((await anonymous.get(PATH)).status()).toBe(401);
    await anonymous.dispose();
    await ownerContext.close();
    await strangerContext.close();
  });
});
