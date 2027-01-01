import { randomUUID } from "node:crypto";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

const PATH = "/api/v1/workout-sessions";

type WorkoutSet = { id: string; weightKg: number | null; reps: number | null; version: number };
type Entry = { id: string; exerciseId: string; sets: WorkoutSet[]; version: number };
type Session = { id: string; status: string; startedAt: string; durationSeconds: number | null; exercises: Entry[]; version: number };

test.describe("workout session API (production build, real session)", () => {
  test("start → add exercise and set → edit each field → complete → list by date → delete; isolation and 401", async ({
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

    const catalog = (await (await api.get(`${baseURL}/api/v1/exercises?category=chest`)).json()) as {
      items: { id: string; recordMode: string }[];
    };
    const weighted = catalog.items.find((e) => e.recordMode === "weighted")!;

    expect((await (await api.get(`${baseURL}${PATH}/active`)).json()).session).toBeNull();
    const started = await api.post(`${baseURL}${PATH}`, { headers: headers(), data: {} });
    expect(started.status()).toBe(201);
    const session = (await started.json()) as Session;
    expect((await api.post(`${baseURL}${PATH}`, { headers: headers(), data: {} })).status()).toBe(409);

    const entry = (await (
      await api.post(`${baseURL}${PATH}/${session.id}/exercises`, { headers: headers(), data: { exerciseId: weighted.id } })
    ).json()) as Entry;
    const setPath = `${baseURL}${PATH}/${session.id}/exercises/${entry.id}/sets`;
    const set = (await (await api.post(setPath, { headers: headers(), data: {} })).json()) as WorkoutSet;

    // Field by field on the set's own path and version.
    const weight = (await (await api.patch(`${setPath}/${set.id}`, { headers: headers(), data: { version: 1, weightKg: 60 } })).json()) as WorkoutSet;
    const reps = await api.patch(`${setPath}/${set.id}`, { headers: headers(), data: { version: weight.version, reps: 8 } });
    expect(await reps.json()).toMatchObject({ weightKg: 60, reps: 8, version: 3 });

    const completed = await api.patch(`${baseURL}${PATH}/${session.id}`, { headers: headers(), data: { version: 1, status: "completed" } });
    expect(completed.status()).toBe(200);
    const done = (await completed.json()) as Session;
    expect(done.status).toBe("completed");
    // WK-6: completing never computes a duration from the start and the end.
    expect(done).toMatchObject({ durationSeconds: null, durationSource: null });

    const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date(done.startedAt));
    const listed = (await (await api.get(`${baseURL}${PATH}?date=${date}`)).json()) as { items: Session[] };
    expect(listed.items.map((s) => s.id)).toEqual([session.id]);

    const foreign = await strangerContext.request.get(`${baseURL}${PATH}/${session.id}`);
    const unknown = await strangerContext.request.get(`${baseURL}${PATH}/${randomUUID()}`);
    expect(foreign.status()).toBe(404);
    expect(await foreign.text()).toBe(await unknown.text());

    expect((await api.delete(`${baseURL}${PATH}/${session.id}`, { headers: headers(), data: { version: 1 } })).status()).toBe(409);
    expect((await api.delete(`${baseURL}${PATH}/${session.id}`, { headers: headers(), data: { version: done.version } })).status()).toBe(204);
    expect((await api.get(`${baseURL}${PATH}/${session.id}`)).status()).toBe(404);

    const anonymous = await playwright.request.newContext({ baseURL });
    expect((await anonymous.get(`${PATH}/active`)).status()).toBe(401);
    await anonymous.dispose();
    await ownerContext.close();
    await strangerContext.close();
  });
});
