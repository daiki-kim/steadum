import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * The workout screens (B-014, spec 6.4–6.6, 17.1) against the production
 * build, a real session and this run's database: starting (empty, from a
 * template, with one already in progress), targets and their one-tap copy,
 * recording sets through the save queue (offline included), completing,
 * correcting and deleting, and the day list. Each test signs in as its own
 * user, so its sessions are its own.
 */

const API = "/api/v1/workout-sessions";

type WorkoutSet = { id: string; kind: string; weightKg: number | null; reps: number | null; addedWeightKg: number | null; assistanceWeightKg: number | null; version: number };
type Entry = { id: string; exerciseId: string; name: string; sets: WorkoutSet[]; version: number };
type Session = { id: string; name: string; note: string; status: string; startedAt: string; exercises: Entry[]; version: number };

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

async function exerciseId(page: Page, name: string): Promise<string> {
  const response = await page.request.get("/api/v1/exercises");
  const { items } = (await response.json()) as { items: { id: string; name: string }[] };
  const found = items.find((item) => item.name === name);
  expect(found, name).toBeDefined();
  return found!.id;
}

async function post<T>(page: Page, path: string, data: unknown): Promise<T> {
  const response = await page.request.post(path, { headers: headers(), data });
  expect(response.status(), `${path} ${await response.text()}`).toBe(201);
  return response.json();
}

async function patch<T>(page: Page, path: string, data: unknown): Promise<T> {
  const response = await page.request.patch(path, { headers: headers(), data });
  expect(response.status(), `${path} ${await response.text()}`).toBe(200);
  return response.json();
}

async function readSession(page: Page, id: string): Promise<Session> {
  const response = await page.request.get(`${API}/${id}`);
  expect(response.status()).toBe(200);
  return response.json();
}

async function sessionStatus(page: Page, id: string): Promise<number> {
  return (await page.request.get(`${API}/${id}`)).status();
}

/** Starts a session through the API with one exercise and the given sets. */
async function sessionWith(page: Page, exerciseName: string, sets: Record<string, unknown>[], body: Record<string, unknown> = {}): Promise<{ session: Session; entry: Entry }> {
  const session = await post<Session>(page, API, body);
  const entry = await post<Entry>(page, `${API}/${session.id}/exercises`, { exerciseId: await exerciseId(page, exerciseName) });
  for (const set of sets) await post(page, `${API}/${session.id}/exercises/${entry.id}/sets`, set);
  return { session: await readSession(page, session.id), entry };
}

/** A completed session of `exerciseName` with these sets, then a template with the exercises (B-011). */
async function templateWithHistory(page: Page) {
  const bench = await exerciseId(page, "Barbell Bench Press");
  const curl = await exerciseId(page, "Dumbbell Biceps Curl");
  const template = await post<{ id: string; name: string }>(page, "/api/v1/workout-templates", { name: "胸と腕", exerciseIds: [bench, curl] });
  const previous = await post<Session>(page, API, { templateId: template.id });
  const benchEntry = previous.exercises[0]!;
  for (const set of [
    { kind: "warmup", weightKg: 40, reps: 10 },
    { kind: "working", weightKg: 60, reps: 8 },
    { kind: "working", weightKg: 62.5, reps: 6 },
  ]) {
    await post(page, `${API}/${previous.id}/exercises/${benchEntry.id}/sets`, set);
  }
  const done = await patch<Session>(page, `${API}/${previous.id}`, { version: previous.version, status: "completed" });
  return { template, previous: done };
}

const exerciseCard = (page: Page, name: string) => page.getByRole("article", { name });
const actionBar = (page: Page) => page.locator(".ui-action-bar");

test.describe("starting and the targets (spec 6.4, 6.5)", () => {
  test("a template start shows last time's working sets as targets; one tap copies one into a recorded set that stays editable apart from its target", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { template } = await templateWithHistory(page);
    await page.reload();

    await page.getByRole("button", { name: `テンプレート「${template.name}」で開始` }).click();
    await expect(page).toHaveURL(/\/workouts\/sessions\/[0-9a-f-]{36}$/);
    const id = page.url().split("/").at(-1)!;
    await expect(page.getByText("進行中", { exact: true }).first()).toBeVisible();

    const bench = exerciseCard(page, "Barbell Bench Press");
    const targets = bench.getByRole("region", { name: "Barbell Bench Pressの目標" });
    // Working sets only (the 40 kg warm-up is not a target), in their order.
    await expect(targets.getByRole("listitem")).toHaveCount(2);
    await expect(targets.getByRole("listitem").nth(0)).toContainText("60 kg × 8 回");
    await expect(targets.getByRole("listitem").nth(1)).toContainText("62.5 kg × 6 回");
    // Results start empty.
    await expect(bench.getByRole("list", { name: "Barbell Bench Pressの実績" })).toHaveCount(0);
    // No history: an empty target, not zeros.
    const curl = exerciseCard(page, "Dumbbell Biceps Curl");
    await expect(curl.getByText("前回の記録なし")).toBeVisible();
    await expect(curl.getByRole("button", { name: /を実績へコピー$/ })).toHaveCount(0);

    // Speed criterion (B-014): a set with a previous result is recorded with exactly one tap.
    await targets.getByRole("button", { name: "Barbell Bench Pressの目標1を実績へコピー" }).click();
    await expect
      .poll(async () => (await readSession(page, id)).exercises[0]!.sets.map(({ kind, weightKg, reps }) => ({ kind, weightKg, reps })))
      .toEqual([{ kind: "working", weightKg: 60, reps: 8 }]);
    const weight = page.getByLabel("Barbell Bench Press セット1の重量");
    await expect(weight).toHaveValue("60");

    // The result is its own record: changing it leaves the target as it was.
    await weight.fill("65");
    await weight.blur();
    await expect.poll(async () => (await readSession(page, id)).exercises[0]!.sets[0]!.weightKg).toBe(65);
    await expect(targets.getByRole("listitem").nth(0)).toContainText("60 kg × 8 回");

    // Copy all: every target becomes a set of its own.
    await targets.getByRole("button", { name: "Barbell Bench Pressの目標をすべて実績へコピー" }).click();
    await expect.poll(async () => (await readSession(page, id)).exercises[0]!.sets.map((set) => set.weightKg)).toEqual([65, 60, 62.5]);
    await expect(bench.getByRole("list", { name: "Barbell Bench Pressの実績" }).getByRole("listitem")).toHaveCount(3);
  });

  test("offline: a copy that could not be sent is kept with a retry, and tapping it again does not make a second set", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { template } = await templateWithHistory(page);
    const session = await post<Session>(page, API, { templateId: template.id });
    await page.goto(`/workouts/sessions/${session.id}`);
    const targets = page.getByRole("region", { name: "Barbell Bench Pressの目標" });
    const copy = targets.getByRole("button", { name: "Barbell Bench Pressの目標1を実績へコピー" });
    await expect(copy).toBeVisible();

    await context.setOffline(true);
    await copy.click();
    await expect(targets.locator('[data-state="networkError"]')).toHaveCount(1);
    await expect(targets.getByRole("button", { name: /を再試行$/ })).toBeVisible();
    await copy.click();
    await context.setOffline(false);

    await expect.poll(async () => (await readSession(page, session.id)).exercises[0]!.sets.map((set) => set.weightKg)).toEqual([60]);
    await page.reload();
    await expect(page.getByRole("list", { name: "Barbell Bench Pressの実績" }).getByRole("listitem")).toHaveCount(1);
  });

  test("with a session in progress, starting asks to resume or discard it; cancel, resume and discard each do what they say", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session: first } = await sessionWith(page, "Barbell Bench Press", [{ weightKg: 50, reps: 5 }], { name: "朝の部" });
    await page.reload();

    // The session in progress is resumable from the day screen (closing the screen loses nothing).
    await expect(page.getByText("進行中のセッション", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "セッションを再開" })).toHaveAttribute("href", `/workouts/sessions/${first.id}`);

    const start = page.getByRole("region", { name: "セッションを開始" }).getByRole("button", { name: "空のセッションを開始" });
    await start.click();
    const dialog = page.getByRole("dialog", { name: "進行中のセッションがあります" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("朝の部");
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    await expect(dialog).toHaveCount(0);
    expect(await sessionStatus(page, first.id)).toBe(200);

    await start.click();
    await dialog.getByRole("button", { name: "進行中のセッションを再開" }).click();
    await expect(page).toHaveURL(new RegExp(`/workouts/sessions/${first.id}$`));
    await expect(page.getByLabel("Barbell Bench Press セット1の重量")).toHaveValue("50");

    await page.goto("/workouts");
    await start.click();
    await dialog.getByRole("button", { name: "破棄して新しく開始" }).click();
    await expect(page).toHaveURL(/\/workouts\/sessions\/[0-9a-f-]{36}$/);
    expect(page.url()).not.toContain(first.id);
    expect(await sessionStatus(page, first.id)).toBe(404);
    await expect(page.getByRole("heading", { level: 1, name: "名称未設定のセッション" })).toBeVisible();
  });
});

test.describe("recording (spec 6.4)", () => {
  test("an empty session: add an exercise from the catalog, record sets, mark a warm-up, reorder, delete; name and note autosave; a reload keeps everything", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    await page.getByRole("button", { name: "空のセッションを開始" }).click();
    await expect(page).toHaveURL(/\/workouts\/sessions\/[0-9a-f-]{36}$/);
    const id = page.url().split("/").at(-1)!;
    await expect(page.getByRole("heading", { name: "種目はまだありません" })).toBeVisible();

    await actionBar(page).getByRole("button", { name: "種目を追加" }).click();
    const picker = page.getByRole("dialog", { name: "種目を追加" });
    await picker.getByLabel("種目を検索", { exact: true }).fill("bench");
    await picker.getByRole("button", { name: "Barbell Bench Press", exact: true }).click();
    await expect(picker).toHaveCount(0);
    const bench = exerciseCard(page, "Barbell Bench Press");
    await expect(bench).toBeVisible();

    await bench.getByRole("button", { name: "Barbell Bench Pressにセットを追加" }).click();
    const weight1 = page.getByLabel("Barbell Bench Press セット1の重量");
    await expect(weight1).toBeFocused();
    await weight1.fill("60");
    await page.getByLabel("Barbell Bench Press セット1の回数").fill("8");
    await page.getByLabel("Barbell Bench Press セット1の回数").blur();
    await expect.poll(async () => (await readSession(page, id)).exercises[0]!.sets.map(({ weightKg, reps }) => ({ weightKg, reps }))).toEqual([{ weightKg: 60, reps: 8 }]);

    await bench.getByRole("button", { name: "Barbell Bench Pressにセットを追加" }).click();
    await page.getByLabel("Barbell Bench Press セット2の重量").fill("40");
    await page.getByLabel("Barbell Bench Press セット2の重量").blur();
    const warmup = page.getByRole("button", { name: "Barbell Bench Press セット2をウォームアップにする" });
    // Reached by Tab from the set above, the toggle draws the outline focus ring.
    await page.getByLabel("Barbell Bench Press セット1の回数").focus();
    await page.keyboard.press("Tab");
    await expect(warmup).toBeFocused();
    expect(await warmup.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("solid");
    await warmup.click();
    await expect(warmup).toHaveAttribute("aria-pressed", "true");
    await expect.poll(async () => (await readSession(page, id)).exercises[0]!.sets.map((set) => set.kind)).toEqual(["working", "warmup"]);

    // Move the warm-up first.
    await page.getByRole("button", { name: "Barbell Bench Press セット2を上へ" }).click();
    await expect.poll(async () => (await readSession(page, id)).exercises[0]!.sets.map((set) => set.weightKg)).toEqual([40, 60]);
    await expect(page.getByLabel("Barbell Bench Press セット1の重量")).toHaveValue("40");

    // Delete shows the values first. The deleted row fades out (inert) for a moment after the server answers, and under
    // load the API can show [60] before the screen has even had that answer (FIX-31), so the test goes on only once the
    // screen has settled: the deleted row has left, its fade-out included. Until then it still answers to 「セット1」
    // beside the set that took its place.
    await page.getByRole("button", { name: "Barbell Bench Press セット1を削除" }).click();
    const confirm = page.getByRole("dialog", { name: "Barbell Bench Press セット1を削除しますか", exact: true });
    await expect(confirm).toContainText("ウォームアップ · 40 kg × —");
    await confirm.getByRole("button", { name: "削除する" }).click();
    await expect.poll(async () => (await readSession(page, id)).exercises[0]!.sets.map((set) => set.weightKg)).toEqual([60]);
    await expect(bench.locator(".wk-set")).toHaveCount(1);
    await expect(page.getByLabel("Barbell Bench Press セット1の重量")).toHaveValue("60");

    await page.getByLabel("名称").fill("胸の日");
    await page.getByLabel("メモ").fill("肩に違和感なし");
    await page.getByLabel("メモ").blur();
    await expect.poll(async () => {
      const session = await readSession(page, id);
      return [session.name, session.note];
    }).toEqual(["胸の日", "肩に違和感なし"]);

    // A field error sits next to its input and nothing is sent.
    await page.getByLabel("Barbell Bench Press セット1の回数").fill("8.5");
    await page.getByLabel("Barbell Bench Press セット1の回数").blur();
    await expect(page.getByText("整数で入力してください")).toBeVisible();
    await page.getByLabel("Barbell Bench Press セット1の回数").fill("10");
    await page.getByLabel("Barbell Bench Press セット1の回数").blur();
    await expect.poll(async () => (await readSession(page, id)).exercises[0]!.sets[0]!.reps).toBe(10);

    // One set's saved values share one "Saved", not one per value (QA-4).
    const set1 = page.getByRole("listitem", { name: "Barbell Bench Press セット1" });
    await set1.getByLabel("Barbell Bench Press セット1の重量").fill("62.5");
    await set1.getByLabel("Barbell Bench Press セット1の重量").blur();
    await set1.getByRole("button", { name: "Barbell Bench Press セット1をウォームアップにする" }).click();
    await expect.poll(async () => (await readSession(page, id)).exercises[0]!.sets[0]).toMatchObject({ weightKg: 62.5, reps: 10, kind: "warmup" });
    await expect(set1.getByText("保存しました")).toHaveCount(1);
    await expect(set1.getByText("保存しました")).toBeVisible();
    await set1.getByRole("button", { name: "Barbell Bench Press セット1をウォームアップにする" }).click();
    await set1.getByLabel("Barbell Bench Press セット1の重量").fill("60");
    await set1.getByLabel("Barbell Bench Press セット1の重量").blur();
    await expect.poll(async () => (await readSession(page, id)).exercises[0]!.sets[0]).toMatchObject({ weightKg: 60, kind: "working" });

    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "胸の日" })).toBeVisible();
    await expect(page.getByLabel("Barbell Bench Press セット1の重量")).toHaveValue("60");
    await expect(page.getByLabel("Barbell Bench Press セット1の回数")).toHaveValue("10");
  });

  test("a deleted set leaves as soon as the server deletes it, before the session is read again: its row is inert, nothing more is sent for it, and a reload keeps it deleted", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session } = await sessionWith(page, "Barbell Bench Press", [
      { weightKg: 60, reps: 8 },
      { weightKg: 40, reps: 5 },
    ]);
    const doomedId = session.exercises[0]!.sets[0]!.id;
    await page.goto(`/workouts/sessions/${session.id}`);
    const bench = exerciseCard(page, "Barbell Bench Press");
    await expect(bench.locator(".wk-set")).toHaveCount(2);
    const doomed = await page.getByRole("listitem", { name: "Barbell Bench Press セット1" }).elementHandle();

    // The re-read after the delete does not come back until the end (a slow network, or a busy machine: FIX-31).
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const sessionRead = `**${API}/${session.id}`;
    await page.route(sessionRead, async (route) => {
      if (route.request().method() === "GET") await held;
      await route.fallback();
    });
    // It fades out (DESIGN.md Motion) rather than vanishing: the list still marks it as the user's removal.
    await doomed!.evaluate((el) => {
      new MutationObserver(() => {
        if (el.hasAttribute("data-leaving")) (window as unknown as { __faded?: boolean }).__faded = true;
      }).observe(el, { attributes: true, attributeFilter: ["data-leaving"] });
    });
    const sentForDoomed: string[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith(`/sets/${doomedId}`)) sentForDoomed.push(request.method());
    });

    await page.getByRole("button", { name: "Barbell Bench Press セット1を削除" }).click();
    const deleted = page.waitForResponse((response) => response.url().endsWith(`/sets/${doomedId}`) && response.request().method() === "DELETE");
    await page.getByRole("dialog", { name: "Barbell Bench Press セット1を削除しますか", exact: true }).getByRole("button", { name: "削除する" }).click();
    expect((await deleted).status()).toBe(204);

    // While the re-read is still held: the deleted row cannot be typed into (inert while it fades, then gone), and the set left takes its place.
    await expect.poll(() => doomed!.evaluate((el) => !el.isConnected || el.closest("[inert]") !== null)).toBe(true);
    await expect(bench.locator(".wk-set")).toHaveCount(1);
    expect(await page.evaluate(() => (window as unknown as { __faded?: boolean }).__faded)).toBe(true);
    const weight1 = page.getByLabel("Barbell Bench Press セット1の重量");
    await expect(weight1).toHaveValue("40");
    await weight1.fill("42.5");
    await weight1.blur();
    await expect.poll(async () => (await readSession(page, session.id)).exercises[0]!.sets.map(({ weightKg }) => weightKg)).toEqual([42.5]);
    expect(sentForDoomed).toEqual(["DELETE"]);

    release();
    await page.unroute(sessionRead);
    await page.reload();
    await expect(bench.locator(".wk-set")).toHaveCount(1);
    await expect(page.getByLabel("Barbell Bench Press セット1の重量")).toHaveValue("42.5");
    expect((await readSession(page, session.id)).exercises[0]!.sets.map(({ id }) => id)).not.toContain(doomedId);
  });

  test("bodyweight: added and assisted weight cannot be entered together; switching saves one and clears the other", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session } = await sessionWith(page, "Pull-Up", [{ reps: 8 }]);
    await page.goto(`/workouts/sessions/${session.id}`);
    const load = page.getByRole("radiogroup", { name: "Pull-Up セット1の負荷", exact: true });
    await expect(page.getByLabel("Pull-Up セット1の重量")).toHaveCount(0);
    await expect(load.getByRole("radio", { name: "なし" })).toHaveAttribute("aria-checked", "true");

    await load.getByRole("radio", { name: "加重" }).click();
    await page.getByLabel("Pull-Up セット1の加重").fill("5");
    await page.getByLabel("Pull-Up セット1の加重").blur();
    await expect.poll(async () => (await readSession(page, session.id)).exercises[0]!.sets[0]).toMatchObject({ addedWeightKg: 5, assistanceWeightKg: null });

    await load.getByRole("radio", { name: "補助" }).click();
    // One weight input at a time, and the added weight is not carried over as assistance (QA-4).
    await expect(page.getByLabel("Pull-Up セット1の加重")).toHaveCount(0);
    await expect(page.getByLabel("Pull-Up セット1の補助")).toHaveValue("");
    await page.getByLabel("Pull-Up セット1の補助").fill("15");
    await page.getByLabel("Pull-Up セット1の補助").blur();
    await expect.poll(async () => (await readSession(page, session.id)).exercises[0]!.sets[0]).toMatchObject({ addedWeightKg: null, assistanceWeightKg: 15 });

    await load.getByRole("radio", { name: "なし" }).click();
    await expect.poll(async () => (await readSession(page, session.id)).exercises[0]!.sets[0]).toMatchObject({ addedWeightKg: null, assistanceWeightKg: null, reps: 8 });
  });

  test("offline: weight and reps of one set edited offline are both saved after reconnecting; finishing is refused until then", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session } = await sessionWith(page, "Barbell Bench Press", [{ weightKg: 60, reps: 8 }]);
    await page.goto(`/workouts/sessions/${session.id}`);
    const weight = page.getByLabel("Barbell Bench Press セット1の重量");
    const reps = page.getByLabel("Barbell Bench Press セット1の回数");
    await expect(weight).toHaveValue("60");

    await context.setOffline(true);
    await weight.fill("70");
    await weight.blur();
    await reps.fill("5");
    await reps.blur();
    const row = page.getByRole("listitem", { name: "Barbell Bench Press セット1" });
    await expect(row.locator('[data-state="networkError"]')).toHaveCount(2);

    await actionBar(page).getByRole("button", { name: "完了する" }).click();
    const blocked = page.getByRole("alert").filter({ hasText: "未送信の変更が 2 件あります" });
    await expect(blocked).toBeVisible();
    await expect(blocked.getByRole("button", { name: "未送信の変更を再試行" })).toBeVisible();
    await expect(actionBar(page)).toContainText("未送信 2 件");
    expect((await readSession(page, session.id)).status).toBe("active");

    await context.setOffline(false);
    await expect.poll(async () => (await readSession(page, session.id)).exercises[0]!.sets[0]).toMatchObject({ weightKg: 70, reps: 5, version: 3 });
    await expect(blocked).toHaveCount(0);
    await expect(weight).toHaveValue("70");

    await actionBar(page).getByRole("button", { name: "完了する" }).click();
    await expect(page).toHaveURL(/\/workouts\/\d{4}-\d{2}-\d{2}$/);
    expect((await readSession(page, session.id)).status).toBe("completed");
  });

  test("offline: a set edited and then deleted while offline is both saved and deleted after reconnecting (the DELETE carries the edit's version)", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session } = await sessionWith(page, "Barbell Bench Press", [{ weightKg: 60, reps: 8 }, { weightKg: 50, reps: 10 }]);
    await page.goto(`/workouts/sessions/${session.id}`);
    await expect(page.getByLabel("Barbell Bench Press セット2の重量")).toHaveValue("50");

    await context.setOffline(true);
    await page.getByLabel("Barbell Bench Press セット2の重量").fill("55");
    await page.getByLabel("Barbell Bench Press セット2の重量").blur();
    await page.getByRole("button", { name: "Barbell Bench Press セット2を削除" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "削除する" }).click();
    await context.setOffline(false);

    await expect.poll(async () => (await readSession(page, session.id)).exercises[0]!.sets.map((set) => set.weightKg)).toEqual([60]);
    await expect(page.getByRole("listitem", { name: "Barbell Bench Press セット2" })).toHaveCount(0);
    await expect(page.getByRole("alert").filter({ hasText: "保存できませんでした" })).toHaveCount(0);
    await expect(page.getByRole("group", { name: /ほかの操作で更新されました$/ })).toHaveCount(0);
  });

  test("deleting a set changed elsewhere is a conflict: using the latest keeps it, overwriting deletes it", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session, entry } = await sessionWith(page, "Barbell Bench Press", [{ weightKg: 60, reps: 8 }]);
    const setId = (await readSession(page, session.id)).exercises[0]!.sets[0]!.id;
    const setUrl = `${API}/${session.id}/exercises/${entry.id}/sets/${setId}`;
    await page.goto(`/workouts/sessions/${session.id}`);
    await expect(page.getByLabel("Barbell Bench Press セット1の重量")).toHaveValue("60");
    await patch(page, setUrl, { version: 1, reps: 9 });

    const remove = page.getByRole("button", { name: "Barbell Bench Press セット1を削除" });
    const conflict = page.getByRole("group", { name: "Barbell Bench Press セット1の削除はほかの操作で更新されました" });
    await remove.click();
    await page.getByRole("dialog").getByRole("button", { name: "削除する" }).click();
    await expect(conflict).toContainText("ほかの操作でこのセットが変更されています");
    await conflict.getByRole("button", { name: "最新の値を使う" }).click();
    await expect(conflict).toHaveCount(0);
    await expect(page.getByLabel("Barbell Bench Press セット1の回数")).toHaveValue("9");
    expect((await readSession(page, session.id)).exercises[0]!.sets).toHaveLength(1);

    await patch(page, setUrl, { version: 2, reps: 10 });
    await remove.click();
    await page.getByRole("dialog").getByRole("button", { name: "削除する" }).click();
    await conflict.getByRole("button", { name: "自分の入力で上書き" }).click();
    await expect.poll(async () => (await readSession(page, session.id)).exercises[0]!.sets).toHaveLength(0);
    await expect(conflict).toHaveCount(0);
  });

  test("a name changed elsewhere is a conflict with both values; keeping mine overwrites it", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session } = await sessionWith(page, "Barbell Bench Press", [], { name: "元の名前" });
    await page.goto(`/workouts/sessions/${session.id}`);
    await expect(page.getByLabel("名称")).toHaveValue("元の名前");
    await patch(page, `${API}/${session.id}`, { version: session.version, name: "別端末の名前" });

    await page.getByLabel("名称").fill("自分の名前");
    await page.getByLabel("名称").blur();
    const conflict = page.getByRole("group", { name: "名称はほかの操作で更新されました" });
    await expect(conflict).toContainText("別端末の名前");
    await expect(conflict).toContainText("自分の名前");
    await conflict.getByRole("button", { name: "自分の入力で上書き" }).click();
    await expect.poll(async () => (await readSession(page, session.id)).name).toBe("自分の名前");
    await expect(conflict).toHaveCount(0);
  });
});

test.describe("finishing, history and corrections (spec 6.6)", () => {
  test("no recorded working set: finishing asks, keeps nothing and deletes the session", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session } = await sessionWith(page, "Barbell Bench Press", [{ kind: "warmup", weightKg: 40, reps: 10 }, { weightKg: 60 }]);
    await page.goto(`/workouts/sessions/${session.id}`);
    await actionBar(page).getByRole("button", { name: "完了する" }).click();
    const ask = page.getByRole("dialog", { name: "記録された本番セットがありません" });
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "キャンセル" }).click();
    expect((await readSession(page, session.id)).status).toBe("active");

    await actionBar(page).getByRole("button", { name: "完了する" }).click();
    await ask.getByRole("button", { name: "セッションを削除" }).click();
    await expect(page).toHaveURL(/\/workouts\/\d{4}-\d{2}-\d{2}$/);
    expect(await sessionStatus(page, session.id)).toBe(404);
  });

  test("a finished session is listed on its day, opens for correction, and deleting its last result leads to deleting it", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session } = await sessionWith(page, "Barbell Bench Press", [{ weightKg: 80, reps: 5 }], { name: "脚の日" });
    await page.goto(`/workouts/sessions/${session.id}`);
    await actionBar(page).getByRole("button", { name: "完了する" }).click();
    await expect(page).toHaveURL(/\/workouts\/\d{4}-\d{2}-\d{2}$/);
    const day = page.getByRole("list", { name: "この日のセッション" });
    await expect(day.getByRole("link")).toHaveCount(1);
    await expect(day.getByRole("link")).toContainText("脚の日");
    await expect(day.getByRole("link")).toContainText("完了");
    await expect(day.getByRole("link")).toContainText("400 kg");

    await day.getByRole("link").click();
    await expect(page.getByText("完了", { exact: true }).first()).toBeVisible();
    const weight = page.getByLabel("Barbell Bench Press セット1の重量");
    await weight.fill("82.5");
    await weight.blur();
    await expect.poll(async () => (await readSession(page, session.id)).exercises[0]!.sets[0]!.weightKg).toBe(82.5);

    // While it has a recorded working set, the session is history.
    const historyIds = async () => ((await (await page.request.get("/api/v1/workout-history")).json()) as { items: { id: string }[] }).items.map((item) => item.id);
    expect(await historyIds()).toEqual([session.id]);

    await page.getByRole("button", { name: "Barbell Bench Press セット1を削除" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "削除する" }).click();
    const notice = page.locator(".ui-notice").filter({ hasText: "記録された本番セットがありません" });
    await expect(notice).toBeVisible();
    // Without one it is no longer listed as history (spec 6.6, QA-4), as the notice says.
    await expect.poll(historyIds).toEqual([]);

    // Deleting does not read the deleted session again (no 404 in the console, QA-4).
    const rereads: string[] = [];
    page.on("response", (response) => {
      if (response.request().method() === "GET" && response.status() === 404 && new URL(response.url()).pathname.startsWith(`${API}/${session.id}`)) rereads.push(`${response.status()} ${response.url()}`);
    });
    await notice.getByRole("button", { name: "セッションを削除" }).click();
    const confirm = page.getByRole("dialog", { name: "このセッションを削除しますか", exact: true });
    await expect(confirm).toContainText("本番セット 0 件");
    await confirm.getByRole("button", { name: "削除する" }).click();
    await expect(page).toHaveURL(/\/workouts\/\d{4}-\d{2}-\d{2}$/);
    await expect(page.getByRole("heading", { name: "この日の記録はありません" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(rereads).toEqual([]);
    expect(await sessionStatus(page, session.id)).toBe(404);
  });

  test("a past day lists the sessions started on it and links to them; a non-date is not found", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session } = await sessionWith(page, "Barbell Bench Press", [{ weightKg: 70, reps: 3 }], { name: "過去の記録" });
    const done = await patch<Session>(page, `${API}/${session.id}`, { version: session.version, status: "completed" });
    // 12:00 in Tokyo on 2026-01-05 (the profile's default zone).
    await patch(page, `${API}/${session.id}`, { version: done.version, startedAt: "2026-01-05T03:00:00Z", endedAt: "2026-01-05T04:00:00Z", durationSeconds: 3600 });

    await page.goto("/workouts/2026-01-05");
    await expect(page.getByRole("heading", { level: 1, name: "ワークアウト" })).toBeVisible();
    await expect(page.getByText("2026/01/05(月)")).toBeVisible();
    // A past day logs a session dated that day (WK-6), not today's empty start.
    await expect(page.getByRole("button", { name: "空のセッションを開始" })).toHaveCount(0);
    const logDay = page.getByRole("button", { name: "この日のセッションを記録" });
    const link = page.getByRole("list", { name: "この日のセッション" }).getByRole("link");
    await expect(link).toContainText("過去の記録");
    // The day navigation, then "Go to today", then the day's primary and its start card (as on today, WK-6),
    // then the day's sessions (UX-11).
    await page.getByRole("link", { name: "今日へ", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(logDay).toBeFocused();
    for (let stop = 0; stop < 10 && !(await link.evaluate((el) => el === document.activeElement)); stop++) {
      await page.keyboard.press("Tab");
      const inCard = await page.evaluate(() => document.activeElement?.closest(".wk-day__start") !== null || document.activeElement?.closest(".wk-day__list") !== null);
      expect(inCard, "a stop between the primary and the sessions is in the day's start card").toBe(true);
    }
    await expect(link).toBeFocused();
    expect(await link.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("solid");
    await expect(link).toContainText("1 時間 0 分");
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/workouts/sessions/${session.id}$`));
    await expect(page.getByRole("link", { name: "この日のセッション一覧" })).toHaveAttribute("href", "/workouts/2026-01-05");

    await page.goto("/workouts/2026-01-06");
    await expect(page.getByRole("heading", { name: "この日の記録はありません" })).toBeVisible();
    await page.getByRole("link", { name: "前の日" }).click();
    await expect(page).toHaveURL(/\/workouts\/2026-01-05$/);
    await expect(page.getByRole("list", { name: "この日のセッション" }).getByRole("link")).toHaveCount(1);

    expect((await page.goto("/workouts/2026-02-30"))?.status()).toBe(404);
  });

  test("an unknown session is not found, and a failed read offers a retry that loads it", async ({ page, context }) => {
    await signIn(context);
    await page.goto(`/workouts/sessions/${randomUUID()}`);
    await expect(page.getByRole("heading", { name: "セッションが見つかりません" })).toBeVisible();

    const { session } = await sessionWith(page, "Barbell Bench Press", []);
    await page.route(`**${API}/${session.id}`, (route) => route.abort("internetdisconnected"));
    await page.goto(`/workouts/sessions/${session.id}`);
    const unavailable = page.getByRole("alert").filter({ hasText: "通信できなかったため、内容を表示できませんでした。" });
    await expect(unavailable).toBeVisible();
    await page.unrouteAll();
    await unavailable.getByRole("button", { name: "再試行" }).click();
    await expect(exerciseCard(page, "Barbell Bench Press")).toBeVisible();
  });
});

test.describe("the completion gate is decided right before sending (spec 6.6)", () => {
  test("an earlier change refused with a conflict keeps the completion from being sent", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session, entry } = await sessionWith(page, "Barbell Bench Press", [{ weightKg: 60, reps: 8 }]);
    const set = (await readSession(page, session.id)).exercises[0]!.sets[0]!;
    await page.goto(`/workouts/sessions/${session.id}`);
    await expect(page.getByLabel("Barbell Bench Press セット1の重量")).toHaveValue("60");
    // Changed elsewhere: the screen's version of the set is now stale.
    await patch(page, `${API}/${session.id}/exercises/${entry.id}/sets/${set.id}`, { version: set.version, reps: 9 });

    // Typed and finished at once, without leaving the field first.
    await page.getByLabel("Barbell Bench Press セット1の重量").fill("70");
    await actionBar(page).getByRole("button", { name: "完了する" }).click();
    await expect(page.getByRole("group", { name: "Barbell Bench Press セット1の重量はほかの操作で更新されました" })).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: "未送信の変更が 1 件あります" })).toBeVisible();
    const server = await readSession(page, session.id);
    expect(server.status).toBe("active");
    expect(server.exercises[0]!.sets[0]).toMatchObject({ weightKg: 60, reps: 9 });
    await expect(page).toHaveURL(new RegExp(`/workouts/sessions/${session.id}$`));
  });

  test("an input with a field error blocks completing; typing still waiting for its autosave is saved before completing", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session } = await sessionWith(page, "Barbell Bench Press", [{ weightKg: 60, reps: 8 }]);
    await page.goto(`/workouts/sessions/${session.id}`);
    const reps = page.getByLabel("Barbell Bench Press セット1の回数");
    await reps.fill("8.5");
    await reps.blur();
    await expect(page.getByText("整数で入力してください")).toBeVisible();
    await actionBar(page).getByRole("button", { name: "完了する" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "未送信の変更が 1 件あります" })).toBeVisible();
    expect((await readSession(page, session.id)).status).toBe("active");

    await reps.fill("10");
    await page.getByLabel("Barbell Bench Press セット1の重量").fill("72.5");
    await actionBar(page).getByRole("button", { name: "完了する" }).click();
    await expect(page).toHaveURL(/\/workouts\/\d{4}-\d{2}-\d{2}$/);
    const done = await readSession(page, session.id);
    expect(done.status).toBe("completed");
    expect(done.exercises[0]!.sets[0]).toMatchObject({ weightKg: 72.5, reps: 10 });
  });

  test("typing into another input while completing waits for earlier changes: the completion is not sent past it, and the input is saved first", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session, entry } = await sessionWith(page, "Barbell Bench Press", [{ weightKg: 60, reps: 8 }]);
    const set = session.exercises[0]!.sets[0]!;
    // The set's change is held on its way, so the completion has to wait for it.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(`**${API}/${session.id}/exercises/${entry.id}/sets/${set.id}`, async (route) => {
      if (route.request().method() === "PATCH") await held;
      await route.continue();
    });
    // Every PATCH of the session itself (note, completion), in the order they were answered.
    const answered: Record<string, unknown>[] = [];
    page.on("response", (response) => {
      if (response.url().endsWith(`${API}/${session.id}`) && response.request().method() === "PATCH" && response.ok()) answered.push(response.request().postDataJSON());
    });
    await page.goto(`/workouts/sessions/${session.id}`);
    await page.getByLabel("Barbell Bench Press セット1の重量").fill("70");
    await actionBar(page).getByRole("button", { name: "完了する" }).click();
    await expect(actionBar(page)).toContainText("保存の完了を待っています");

    // While it waits, the note is typed into, key by key (the first key used to be sent alone).
    await page.getByLabel("メモ").pressSequentially("脚が重い", { delay: 50 });
    release();

    await expect(page).toHaveURL(/\/workouts\/\d{4}-\d{2}-\d{2}$/);
    const done = await readSession(page, session.id);
    expect(done.status).toBe("completed");
    expect(done.note).toBe("脚が重い");
    expect(done.exercises[0]!.sets[0]).toMatchObject({ weightKg: 70 });
    // The note as typed reached the server before the completion was sent, and nothing was sent after it.
    const completion = answered.findIndex((body) => body.status === "completed");
    expect(completion).toBe(answered.length - 1);
    expect(answered.slice(0, completion).map((body) => body.note)).toContain("脚が重い");
  });

  test("typing that goes on after the earlier changes are confirmed is not cut short: the completion follows the note's last save", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session, entry } = await sessionWith(page, "Barbell Bench Press", [{ weightKg: 60, reps: 8 }]);
    const set = session.exercises[0]!.sets[0]!;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const setAnswered = page.waitForResponse((response) => response.url().endsWith(`/sets/${set.id}`) && response.request().method() === "PATCH");
    await page.route(`**${API}/${session.id}/exercises/${entry.id}/sets/${set.id}`, async (route) => {
      if (route.request().method() === "PATCH") await held;
      await route.continue();
    });
    // Every PATCH of the session itself (note, completion), in the order they were sent.
    const sent: Record<string, unknown>[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith(`${API}/${session.id}`) && request.method() === "PATCH") sent.push(request.postDataJSON());
    });
    await page.goto(`/workouts/sessions/${session.id}`);
    await page.getByLabel("Barbell Bench Press セット1の重量").fill("70");
    await actionBar(page).getByRole("button", { name: "完了する" }).click();
    await expect(actionBar(page)).toContainText("保存の完了を待っています");

    await page.getByLabel("メモ").pressSequentially("脚が", { delay: 50 });
    release();
    await setAnswered;
    // Still typing once the set's change is confirmed (keyboard: the screen may move on if completing is sent too early).
    await page.keyboard.type("重い", { delay: 150 });

    await expect(page).toHaveURL(/\/workouts\/\d{4}-\d{2}-\d{2}$/);
    const done = await readSession(page, session.id);
    expect(done.status).toBe("completed");
    expect(done.note).toBe("脚が重い");
    // The completion is the last PATCH, sent after the note as typed in full.
    const completion = sent.findIndex((body) => body.status === "completed");
    expect(completion).toBe(sent.length - 1);
    expect(sent[completion - 1]?.note).toBe("脚が重い");
  });

  test("when the server finds no recorded working set (422), the screen asks; cancel keeps the session, delete removes it", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session, entry } = await sessionWith(page, "Barbell Bench Press", [{ weightKg: 60, reps: 8 }]);
    const set = (await readSession(page, session.id)).exercises[0]!.sets[0]!;
    await page.goto(`/workouts/sessions/${session.id}`);
    await expect(page.getByLabel("Barbell Bench Press セット1の回数")).toHaveValue("8");
    // Cleared elsewhere: the screen still counts one recorded set.
    await patch(page, `${API}/${session.id}/exercises/${entry.id}/sets/${set.id}`, { version: set.version, reps: null });

    const completion = page.waitForResponse((response) => response.url().endsWith(`${API}/${session.id}`) && response.request().method() === "PATCH");
    await actionBar(page).getByRole("button", { name: "完了する" }).click();
    expect((await completion).status()).toBe(422);
    const ask = page.getByRole("dialog", { name: "記録された本番セットがありません" });
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "キャンセル" }).click();
    await expect(ask).toHaveCount(0);
    expect((await readSession(page, session.id)).status).toBe("active");
    await expect(page.getByLabel("Barbell Bench Press セット1の回数")).toHaveValue("");

    await actionBar(page).getByRole("button", { name: "完了する" }).click();
    await ask.getByRole("button", { name: "セッションを削除" }).click();
    await expect(page).toHaveURL(/\/workouts\/\d{4}-\d{2}-\d{2}$/);
    expect(await sessionStatus(page, session.id)).toBe(404);
  });
});

test.describe("exercises of a session (spec 6.4)", () => {
  test("moving an exercise saves the order and re-reads the targets, which stay with their exercise", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { template } = await templateWithHistory(page);
    const session = await post<Session>(page, API, { templateId: template.id });
    await page.goto(`/workouts/sessions/${session.id}`);
    const entries = page.getByRole("list", { name: "種目", exact: true }).getByRole("heading", { level: 3 });
    await expect(entries).toHaveText(["Barbell Bench Press", "Dumbbell Biceps Curl"]);

    const targetsRead = page.waitForRequest((request) => request.url().endsWith(`${API}/${session.id}/targets`));
    await page.getByRole("button", { name: "Dumbbell Biceps Curlを上へ" }).click();
    await expect(entries).toHaveText(["Dumbbell Biceps Curl", "Barbell Bench Press"]);
    await targetsRead;
    await expect.poll(async () => (await readSession(page, session.id)).exercises.map((e) => e.name)).toEqual(["Dumbbell Biceps Curl", "Barbell Bench Press"]);
    await expect(exerciseCard(page, "Barbell Bench Press").getByRole("region", { name: "Barbell Bench Pressの目標" }).getByRole("listitem").first()).toContainText("60 kg × 8 回");
    await expect(exerciseCard(page, "Dumbbell Biceps Curl").getByText("前回の記録なし")).toBeVisible();
    await expect(page.getByRole("button", { name: "Dumbbell Biceps Curlを上へ" })).toBeDisabled();
  });

  test("deleting an exercise asks with its set count and carries its version: changed elsewhere it is a conflict, overwriting deletes it", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session, entry } = await sessionWith(page, "Barbell Bench Press", [{ weightKg: 60, reps: 8 }, { weightKg: 50, reps: 10 }]);
    await post<Entry>(page, `${API}/${session.id}/exercises`, { exerciseId: await exerciseId(page, "Dumbbell Biceps Curl") });
    await page.goto(`/workouts/sessions/${session.id}`);
    await expect(exerciseCard(page, "Dumbbell Biceps Curl")).toBeVisible();

    await page.getByRole("button", { name: "Dumbbell Biceps Curlを削除" }).click();
    const confirm = page.getByRole("dialog", { name: "Dumbbell Biceps Curlを削除しますか", exact: true });
    await expect(confirm).toContainText("記録したセット 0 件");
    await confirm.getByRole("button", { name: "削除する" }).click();
    await expect(exerciseCard(page, "Dumbbell Biceps Curl")).toHaveCount(0);
    await expect.poll(async () => (await readSession(page, session.id)).exercises.map((e) => e.id)).toEqual([entry.id]);

    // Its sets reordered elsewhere: the exercise's version moved on.
    const sets = (await readSession(page, session.id)).exercises[0]!.sets;
    await patch(page, `${API}/${session.id}/exercises/${entry.id}`, { version: entry.version, setOrder: [sets[1]!.id, sets[0]!.id] });
    await page.getByRole("button", { name: "Barbell Bench Pressを削除" }).click();
    await page.getByRole("dialog", { name: "Barbell Bench Pressを削除しますか", exact: true }).getByRole("button", { name: "削除する" }).click();
    const conflict = page.getByRole("group", { name: "Barbell Bench Pressの削除はほかの操作で更新されました" });
    await expect(conflict).toBeVisible();
    expect((await readSession(page, session.id)).exercises).toHaveLength(1);
    await conflict.getByRole("button", { name: "自分の入力で上書き" }).click();
    await expect.poll(async () => (await readSession(page, session.id)).exercises).toHaveLength(0);
    await expect(page.getByRole("heading", { name: "種目はまだありません" })).toBeVisible();
  });
});

test.describe("the day follows the clock (lessons: 日付またぎ)", () => {
  test("/workouts left open past midnight moves to the new day, but not while a start is unsent", async ({ page, context }) => {
    // 23:59:30 on 2026-11-20 in Tokyo (the profile's default zone); not the day the tests run.
    await page.clock.install({ time: new Date("2026-11-20T14:59:30Z") });
    await signIn(context);
    await page.goto("/workouts");
    await expect(page.getByText("2026/11/20(金)")).toBeVisible();
    await page.clock.fastForward("01:00");
    await expect(page.getByText("2026/11/21(土)")).toBeVisible();
    await expect(page.getByRole("button", { name: "空のセッションを開始" })).toBeVisible();

    await page.clock.fastForward("23:58:00");
    await expect(page.getByText("2026/11/21(土)")).toBeVisible();
    await page.route(`**${API}`, (route) => (route.request().method() === "POST" ? route.abort("internetdisconnected") : route.continue()));
    await page.getByRole("button", { name: "空のセッションを開始" }).click();
    await expect(page.getByRole("region", { name: "セッションを開始" }).locator('[data-state="networkError"]')).toBeVisible();
    await page.clock.fastForward("02:00");
    // Held on its day with the retry while the start is unsent.
    await expect(page.getByText("2026/11/21(土)")).toBeVisible();
    await expect(page.getByRole("region", { name: "セッションを開始" }).getByRole("button", { name: /を再試行$/ })).toBeVisible();
  });
});

test.describe("the day follows the clock while a choice is open (lessons: 日付またぎ)", () => {
  test("the resume-or-discard dialog of a refused start keeps /workouts on its day past midnight; cancelling it lets the day move on", async ({ page, context }) => {
    // 23:59:30 on 2026-11-23 in Tokyo; not the day the tests run.
    await page.clock.install({ time: new Date("2026-11-23T14:59:30Z") });
    await signIn(context);
    await page.goto("/workouts");
    await post(page, API, { name: "夜の部" });
    await page.reload();
    await expect(page.getByText("2026/11/23(月)")).toBeVisible();

    await page.getByRole("region", { name: "セッションを開始" }).getByRole("button", { name: "空のセッションを開始" }).click();
    const dialog = page.getByRole("dialog", { name: "進行中のセッションがあります" });
    await expect(dialog).toContainText("夜の部");
    await page.clock.fastForward("02:00");
    // Past midnight with the choice still open: neither the day nor the dialog moves.
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("夜の部");
    await expect(page.getByText("2026/11/23(月)")).toBeVisible();

    await dialog.getByRole("button", { name: "キャンセル" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText("2026/11/24(火)")).toBeVisible();
    await expect(page.getByRole("region", { name: "セッションを開始" })).toBeVisible();
  });

  test("/workouts/<date> keeps its date, and becomes today (start offered) when the clock reaches it, then a past day again", async ({ page, context }) => {
    // 23:59:30 on 2026-11-23 in Tokyo, looking at 2026-11-24.
    await page.clock.install({ time: new Date("2026-11-23T14:59:30Z") });
    await signIn(context);
    await page.goto("/workouts/2026-11-24");
    const dayNav = page.getByRole("navigation", { name: "日付の移動" });
    const todayBadge = dayNav.getByText("今日", { exact: true });
    await expect(dayNav.locator("time")).toHaveAttribute("datetime", "2026-11-24");
    await expect(dayNav.locator("time")).toBeVisible();
    await expect(todayBadge).toHaveCount(0);
    await expect(page.getByRole("link", { name: "今日へ", exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "セッションを開始" })).toHaveCount(0);

    await page.clock.fastForward("01:00");
    await expect(todayBadge).toBeVisible();
    await expect(dayNav.getByRole("button", { name: "次の日" })).toBeDisabled();
    await expect(page.getByRole("region", { name: "セッションを開始" })).toBeVisible();
    await expect(page.getByRole("button", { name: "空のセッションを開始" })).toBeVisible();
    await expect(page.getByRole("link", { name: "今日へ", exact: true })).toHaveCount(0);
    await expect(page).toHaveURL(/\/workouts\/2026-11-24$/);

    await page.clock.fastForward("24:00:00");
    await expect(dayNav.getByRole("link", { name: /^次の日/ })).toHaveAttribute("href", "/workouts/2026-11-25");
    await expect(todayBadge).toHaveCount(0);
    await expect(page.getByRole("region", { name: "セッションを開始" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "今日へ", exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/workouts\/2026-11-24$/);
  });
});

test.describe("mobile (390px)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("start and finish sit within thumb reach above the bottom navigation, without horizontal scroll", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const start = page.getByRole("button", { name: "空のセッションを開始" });
    const box = (await start.boundingBox())!;
    expect(box.y + box.height).toBeGreaterThan(844 - 160);
    expect(box.y + box.height).toBeLessThanOrEqual(844);
    expect(box.height).toBeGreaterThanOrEqual(44);

    const { session } = await sessionWith(page, "Barbell Bench Press", [{ weightKg: 60, reps: 8 }, { weightKg: 60, reps: 8 }, { weightKg: 60, reps: 8 }]);
    await page.goto(`/workouts/sessions/${session.id}`);
    const finish = actionBar(page).getByRole("button", { name: "完了する" });
    await expect(finish).toBeVisible();
    const bar = (await actionBar(page).boundingBox())!;
    expect(bar.y + bar.height).toBeGreaterThan(844 - 160);
    expect(bar.y + bar.height).toBeLessThanOrEqual(844 - 64);
    expect(bar.height).toBeLessThanOrEqual(80);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    // The sets come first on the phone: the first set is on the first screen, the name and note below the exercises.
    const firstSet = (await page.getByLabel("Barbell Bench Press セット1の重量").boundingBox())!;
    expect(firstSet.y + firstSet.height).toBeLessThan(844 - 64);
    const name = (await page.getByLabel("名称").boundingBox())!;
    expect(name.y).toBeGreaterThan(firstSet.y);

    // A set input reached by Tab is scrolled clear of the bar.
    const last = page.getByLabel("Barbell Bench Press セット3の回数");
    await last.focus();
    const input = (await last.boundingBox())!;
    expect(input.y + input.height).toBeLessThanOrEqual((await actionBar(page).boundingBox())!.y);
  });
});

test.describe("the refused start's question (QA-6)", () => {
  const unsent = (page: Page) => page.getByRole("region", { name: /未送信の変更が \d+ 件あります/ });

  test("cancel and Escape close 「進行中のセッションがあります」 back to the start button pressed, and the question is not counted as an unsent change", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    await post(page, API, { name: "朝の部" });
    await page.reload();
    const start = page.getByRole("region", { name: "セッションを開始" }).getByRole("button", { name: "空のセッションを開始" });
    const dialog = page.getByRole("dialog", { name: "進行中のセッションがあります" });

    await start.click();
    await expect(dialog).toContainText("朝の部");
    // The refused start waits for this answer; it is not the "unsent changes" banner above the screen.
    await expect(unsent(page)).toHaveCount(0);
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(start).toBeFocused();

    await start.focus();
    await page.keyboard.press("Enter");
    await expect(dialog).toContainText("朝の部");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(start).toBeFocused();
    await expect(unsent(page)).toHaveCount(0);
  });

  test("a start from a template returns to that template's button", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    await post(page, "/api/v1/workout-templates", { name: "胸の日", exerciseIds: [await exerciseId(page, "Barbell Bench Press")] });
    await post(page, API, { name: "朝の部" });
    await page.reload();
    const fromTemplate = page.getByRole("button", { name: "テンプレート「胸の日」で開始" });
    await fromTemplate.click();
    const dialog = page.getByRole("dialog", { name: "進行中のセッションがあります" });
    await expect(dialog).toContainText("朝の部");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(fromTemplate).toBeFocused();
  });

  test("a session started elsewhere after the screen was read: the pressed primary start is replaced by 「セッションを再開」, and focus goes to the start button that remains", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const primary = page.locator(".wk-day-actions").getByRole("button", { name: "空のセッションを開始" });
    await expect(primary).toBeVisible();
    await post(page, API, { name: "別の端末" });
    await primary.click();
    const dialog = page.getByRole("dialog", { name: "進行中のセッションがあります" });
    await expect(dialog).toContainText("別の端末");
    await expect(page.locator(".wk-day-actions").getByRole("link", { name: "セッションを再開" })).toHaveCount(1);
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("region", { name: "セッションを開始" }).getByRole("button", { name: "空のセッションを開始" })).toBeFocused();
  });

  test("on the Today screen too: a session started elsewhere replaces the pressed start, and Escape returns focus to 「セッションを再開」", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/today");
    const actions = page.getByRole("group", { name: "今日の操作" });
    const start = actions.getByRole("button", { name: "空のセッションを開始" });
    await expect(start).toBeVisible();
    await post(page, API, { name: "朝の部" });
    await start.click();
    const dialog = page.getByRole("dialog", { name: "進行中のセッションがあります" });
    await expect(dialog).toContainText("朝の部");
    await expect(unsent(page)).toHaveCount(0);
    const resume = actions.getByRole("link", { name: "セッションを再開" });
    await expect(resume).toHaveCount(1);
    // While a session is in progress the workout card offers no start of its own (FIX-28).
    await expect(page.getByTestId("today-workout").getByRole("button")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(resume).toBeFocused();
  });
});

test.describe("narrow phones (320px, QA-6)", () => {
  test.use({ viewport: { width: 320, height: 700 } });

  test("the summary of a completed session with bodyweight reps wraps within the screen in English", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const profile = (await (await page.request.get("/api/v1/profile")).json()) as { version: number };
    await patch(page, "/api/v1/profile", { version: profile.version, locale: "en" });
    const { session } = await sessionWith(page, "Barbell Bench Press", [{ kind: "working", weightKg: 105, reps: 2 }], { name: "QA 胸と背中" });
    const pullUp = await post<Entry>(page, `${API}/${session.id}/exercises`, { exerciseId: await exerciseId(page, "Pull-Up") });
    await post(page, `${API}/${session.id}/exercises/${pullUp.id}/sets`, { kind: "working", reps: 8, addedWeightKg: 10 });
    await patch(page, `${API}/${session.id}`, { version: (await readSession(page, session.id)).version, status: "completed" });

    await page.goto(`/workouts/sessions/${session.id}`);
    const summary = page.locator(".wk-summary");
    await expect(summary).toBeVisible();
    await expect(summary).toContainText("Bodyweight reps");
    const widths = await summary.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth, right: el.getBoundingClientRect().right }));
    expect(widths.scroll).toBeLessThanOrEqual(widths.client);
    expect(widths.right).toBeLessThanOrEqual(320);
    for (const item of await summary.locator(":scope > div").all()) {
      expect(await item.evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(320);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });
});
