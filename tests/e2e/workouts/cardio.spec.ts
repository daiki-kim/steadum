import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * Cardio in the workout screens (WK-4, spec 6.2 有酸素, 6.4–6.6) against the
 * production build and this run's database: a cardio exercise in a session
 * (time in minutes and seconds, optional km, autosave states, pace), in a
 * template with last time's entries as targets, and in history with its
 * correction. Each test signs in as its own user.
 */

const API = "/api/v1/workout-sessions";

type CardioSet = { id: string; kind: string; durationSeconds: number | null; distanceM: number | null; version: number };
type Entry = { id: string; exerciseId: string; name: string; sets: CardioSet[]; version: number };
type Session = { id: string; status: string; templateId: string | null; exercises: Entry[]; version: number };

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

async function exerciseId(page: Page, name: string): Promise<string> {
  const { items } = (await (await page.request.get("/api/v1/exercises")).json()) as { items: { id: string; name: string }[] };
  const found = items.find((item) => item.name === name);
  expect(found, name).toBeDefined();
  return found!.id;
}

async function send<T>(page: Page, method: "post" | "patch", path: string, data: unknown): Promise<T> {
  const response = await page.request[method](path, { headers: headers(), data });
  expect(response.ok(), `${method} ${path} ${await response.text()}`).toBe(true);
  return response.json();
}

async function readSession(page: Page, id: string): Promise<Session> {
  return (await page.request.get(`${API}/${id}`)).json();
}

/** An active session with Running and these entries. */
async function runningSession(page: Page, entries: Record<string, unknown>[] = []): Promise<{ session: Session; entry: Entry }> {
  const session = await send<Session>(page, "post", API, {});
  const entry = await send<Entry>(page, "post", `${API}/${session.id}/exercises`, { exerciseId: await exerciseId(page, "Running") });
  for (const values of entries) await send(page, "post", `${API}/${session.id}/exercises/${entry.id}/sets`, values);
  return { session: await readSession(page, session.id), entry };
}

async function useEnglish(page: Page) {
  const profile = (await (await page.request.get("/api/v1/profile")).json()) as { version: number };
  await send(page, "patch", "/api/v1/profile", { version: profile.version, locale: "en" });
}

const actionBar = (page: Page) => page.locator(".ui-action-bar");
const card = (page: Page, name: string) => page.getByRole("article", { name });

test.describe("cardio in a session (spec 6.2, 6.4)", () => {
  test("add Running from the picker, enter time and km with their save states; the pace shows once a distance is set; field errors sit by their input", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    await page.getByRole("button", { name: "空のセッションを開始" }).click();
    await expect(page).toHaveURL(/\/workouts\/sessions\/[0-9a-f-]{36}$/);
    const id = page.url().split("/").at(-1)!;

    await actionBar(page).getByRole("button", { name: "種目を追加" }).click();
    const picker = page.getByRole("dialog", { name: "種目を追加" });
    await picker.getByLabel("種目を検索", { exact: true }).fill("run");
    await picker.getByRole("button", { name: "Running", exact: true }).click();
    const running = card(page, "Running");
    await expect(running.locator(".ui-badge")).toHaveText(["有酸素"]);
    await expect(running.getByText("記録はまだありません")).toBeVisible();

    await running.getByRole("button", { name: "Runningに記録を追加" }).click();
    const entry = page.getByRole("listitem", { name: "Running 記録1" });
    const minutes = page.getByLabel("Running 記録1の時間(分)");
    const seconds = page.getByLabel("Running 記録1の時間(秒)");
    const distance = page.getByLabel("Running 記録1の距離(km)");
    await expect(minutes).toBeFocused();
    // A cardio entry is always a working set: no warm-up toggle.
    await expect(entry.getByRole("button", { name: /ウォームアップ/ })).toHaveCount(0);
    await expect(entry.getByRole("group", { name: "Running 記録1の時間" })).toBeVisible();

    await minutes.fill("30");
    await seconds.fill("15");
    await expect(entry.getByText("未保存の変更があります")).toBeVisible();
    await seconds.blur();
    await expect(entry.getByText("保存しました")).toBeVisible();
    await expect.poll(async () => (await readSession(page, id)).exercises[0]!.sets.map(({ kind, durationSeconds, distanceM }) => ({ kind, durationSeconds, distanceM }))).toEqual([
      { kind: "working", durationSeconds: 1815, distanceM: null },
    ]);
    // No distance, no pace.
    await expect(entry.getByText(/ペース/)).toHaveCount(0);

    await distance.fill("5.25");
    await distance.blur();
    await expect.poll(async () => (await readSession(page, id)).exercises[0]!.sets[0]!.distanceM).toBe(5250);
    await expect(entry.getByText("ペース 5:46\u00a0/km", { exact: true })).toBeVisible();
    await expect(entry.getByText("保存しました")).toHaveCount(1);

    // Field errors next to their input; nothing is sent.
    await seconds.fill("75");
    await seconds.blur();
    await expect(entry.locator(".ui-field").filter({ has: seconds }).getByText("秒は 0〜59 で入力してください")).toBeVisible();
    await distance.fill("5.255");
    await distance.blur();
    await expect(entry.locator(".ui-field").filter({ has: distance }).getByText("小数は 2 桁までです。")).toBeVisible();
    // Both refused: one 「入力内容を確認」 line for the entry, not one per value.
    await expect(entry.getByText("入力内容を確認してください")).toHaveCount(1);
    // A minutes problem sits under the minutes, a seconds problem under the seconds, at once.
    await minutes.fill("abc");
    await minutes.blur();
    await expect(entry.locator(".ui-field").filter({ has: minutes }).locator(".ui-field__error")).toHaveCount(1);
    await expect(entry.locator(".ui-field").filter({ has: seconds }).getByText("秒は 0〜59 で入力してください")).toBeVisible();
    await expect(entry.locator(".ui-field").filter({ has: seconds }).locator(".ui-field__error")).toHaveCount(1);
    // The two time boxes stay on one line whatever their errors say.
    expect((await minutes.boundingBox())!.y).toBe((await seconds.boundingBox())!.y);
    await minutes.fill("30");
    expect((await readSession(page, id)).exercises[0]!.sets[0]).toMatchObject({ durationSeconds: 1815, distanceM: 5250 });
    await seconds.fill("05");
    await seconds.blur();
    await distance.fill("10");
    await distance.blur();
    await expect.poll(async () => (await readSession(page, id)).exercises[0]!.sets[0]).toMatchObject({ durationSeconds: 1805, distanceM: 10_000 });
    await expect(entry.getByText("ペース 3:01\u00a0/km", { exact: true })).toBeVisible();

    // Clearing the distance clears it on the server and hides the pace.
    await distance.fill("");
    await distance.blur();
    await expect.poll(async () => (await readSession(page, id)).exercises[0]!.sets[0]!.distanceM).toBeNull();
    await expect(entry.getByText(/ペース/)).toHaveCount(0);

    // Delete shows the values first.
    await page.getByRole("button", { name: "Running 記録1を削除" }).click();
    const confirm = page.getByRole("dialog", { name: "Running 記録1を削除しますか", exact: true });
    await expect(confirm).toContainText("削除する記録: 30:05(元に戻せません)");
    await confirm.getByRole("button", { name: "キャンセル" }).click();

    await page.reload();
    await expect(page.getByLabel("Running 記録1の時間(分)")).toHaveValue("30");
    await expect(page.getByLabel("Running 記録1の時間(秒)")).toHaveValue("05");
    await expect(page.getByLabel("Running 記録1の距離(km)")).toHaveValue("");
    // The summary counts the entry and its time; a session of cardio alone shows no volume.
    await expect(page.locator(".wk-summary")).toContainText("有酸素の時間30:05");
    await expect(page.locator(".wk-summary")).not.toContainText("ボリューム");
  });

  test("moving from minutes to seconds does not save half a time: one save once focus leaves the pair", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session, entry } = await runningSession(page, [{}]);
    const set = session.exercises[0]!.sets[0]!;
    const sent: unknown[] = [];
    page.on("request", (request) => {
      if (request.method() === "PATCH" && request.url().endsWith(`/exercises/${entry.id}/sets/${set.id}`)) sent.push(request.postDataJSON());
    });
    // Timers stand still, so only blur can save (no autosave between the keystrokes, whatever the load).
    await page.clock.install();
    await page.goto(`/workouts/sessions/${session.id}`);
    const minutes = page.getByLabel("Running 記録1の時間(分)");
    await minutes.fill("42");
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Running 記録1の時間(秒)")).toBeFocused();
    await page.keyboard.type("30");
    // Tab order: minutes, seconds, then the distance.
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Running 記録1の距離(km)")).toBeFocused();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent).toEqual([{ version: set.version, durationSeconds: 2550 }]);
    await expect.poll(async () => (await readSession(page, session.id)).exercises[0]!.sets[0]!.durationSeconds).toBe(2550);
  });

  test("a distance changed elsewhere while the time is edited is no conflict: both values are kept (FIX-9)", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session, entry } = await runningSession(page, [{ durationSeconds: 1815, distanceM: 5250 }]);
    const set = session.exercises[0]!.sets[0]!;
    await page.goto(`/workouts/sessions/${session.id}`);
    const minutes = page.getByLabel("Running 記録1の時間(分)");
    await expect(minutes).toHaveValue("30");
    // Another device changes the distance; this screen has not read it.
    await send(page, "patch", `${API}/${session.id}/exercises/${entry.id}/sets/${set.id}`, { version: set.version, distanceM: 6000 });
    const statuses: number[] = [];
    page.on("response", (response) => {
      if (response.request().method() === "PATCH" && response.url().endsWith(`/sets/${set.id}`)) statuses.push(response.status());
    });

    await minutes.fill("31");
    await minutes.blur();
    await expect.poll(async () => (await readSession(page, session.id)).exercises[0]!.sets[0]).toMatchObject({ durationSeconds: 1875, distanceM: 6000 });
    await expect(page.getByRole("group", { name: /ほかの操作で更新されました$/ })).toHaveCount(0);
    await expect(page.getByLabel("Running 記録1の距離(km)")).toHaveValue("6");
    await expect(page.getByLabel("Running 記録1の時間(秒)")).toHaveValue("15");
    // The first send was refused (the entry moved on) and resent on the latest version.
    expect(statuses).toEqual([409, 200]);
  });

  test("a time changed elsewhere while the time is edited is a conflict with both times; each choice resolves it (FIX-9)", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session, entry } = await runningSession(page, [{ durationSeconds: 1815, distanceM: 5250 }]);
    const set = session.exercises[0]!.sets[0]!;
    const setUrl = `${API}/${session.id}/exercises/${entry.id}/sets/${set.id}`;
    await page.goto(`/workouts/sessions/${session.id}`);
    const minutes = page.getByLabel("Running 記録1の時間(分)");
    const seconds = page.getByLabel("Running 記録1の時間(秒)");
    await expect(minutes).toHaveValue("30");
    await send(page, "patch", setUrl, { version: set.version, durationSeconds: 2000 });

    const conflict = page.getByRole("group", { name: "Running 記録1の時間はほかの操作で更新されました" });
    await minutes.fill("31");
    await minutes.blur();
    await expect(conflict).toContainText("33:20");
    await expect(conflict).toContainText("31:15");
    await conflict.getByRole("button", { name: "最新の値を使う" }).click();
    await expect(conflict).toHaveCount(0);
    await expect(minutes).toHaveValue("33");
    await expect(seconds).toHaveValue("20");
    expect((await readSession(page, session.id)).exercises[0]!.sets[0]).toMatchObject({ durationSeconds: 2000, distanceM: 5250 });

    const latest = (await readSession(page, session.id)).exercises[0]!.sets[0]!;
    await send(page, "patch", setUrl, { version: latest.version, durationSeconds: 2100 });
    await minutes.fill("40");
    await minutes.blur();
    await expect(conflict).toContainText("35:00");
    await expect(conflict).toContainText("40:20");
    await conflict.getByRole("button", { name: "自分の入力で上書き" }).click();
    await expect.poll(async () => (await readSession(page, session.id)).exercises[0]!.sets[0]).toMatchObject({ durationSeconds: 2420, distanceM: 5250 });
    await expect(conflict).toHaveCount(0);
  });

  test("a time changed elsewhere while the distance is edited is no conflict: both values are kept (FIX-9)", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session, entry } = await runningSession(page, [{ durationSeconds: 1815, distanceM: 5250 }]);
    const set = session.exercises[0]!.sets[0]!;
    await page.goto(`/workouts/sessions/${session.id}`);
    const distance = page.getByLabel("Running 記録1の距離(km)");
    await expect(distance).toHaveValue("5.25");
    await send(page, "patch", `${API}/${session.id}/exercises/${entry.id}/sets/${set.id}`, { version: set.version, durationSeconds: 2000 });
    const statuses: number[] = [];
    page.on("response", (response) => {
      if (response.request().method() === "PATCH" && response.url().endsWith(`/sets/${set.id}`)) statuses.push(response.status());
    });

    await distance.fill("6");
    await distance.blur();
    await expect.poll(async () => (await readSession(page, session.id)).exercises[0]!.sets[0]).toMatchObject({ durationSeconds: 2000, distanceM: 6000 });
    await expect(page.getByRole("group", { name: /ほかの操作で更新されました$/ })).toHaveCount(0);
    await expect(page.getByLabel("Running 記録1の時間(分)")).toHaveValue("33");
    await expect(page.getByLabel("Running 記録1の時間(秒)")).toHaveValue("20");
    expect(statuses).toEqual([409, 200]);
  });

  test("a distance changed elsewhere while the distance is edited is a conflict with both distances; each choice resolves it (FIX-9)", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session, entry } = await runningSession(page, [{ durationSeconds: 1815, distanceM: 5250 }]);
    const set = session.exercises[0]!.sets[0]!;
    const setUrl = `${API}/${session.id}/exercises/${entry.id}/sets/${set.id}`;
    await page.goto(`/workouts/sessions/${session.id}`);
    const distance = page.getByLabel("Running 記録1の距離(km)");
    await expect(distance).toHaveValue("5.25");
    await send(page, "patch", setUrl, { version: set.version, distanceM: 7000 });

    const conflict = page.getByRole("group", { name: "Running 記録1の距離(km)はほかの操作で更新されました" });
    await distance.fill("6");
    await distance.blur();
    await expect(conflict).toContainText("7\u00a0km");
    await expect(conflict).toContainText("6\u00a0km");
    await conflict.getByRole("button", { name: "最新の値を使う" }).click();
    await expect(conflict).toHaveCount(0);
    await expect(distance).toHaveValue("7");
    expect((await readSession(page, session.id)).exercises[0]!.sets[0]).toMatchObject({ durationSeconds: 1815, distanceM: 7000 });

    const latest = (await readSession(page, session.id)).exercises[0]!.sets[0]!;
    await send(page, "patch", setUrl, { version: latest.version, distanceM: 8000 });
    await distance.fill("9.5");
    await distance.blur();
    await expect(conflict).toContainText("8\u00a0km");
    await expect(conflict).toContainText("9.5\u00a0km");
    await conflict.getByRole("button", { name: "自分の入力で上書き" }).click();
    await expect.poll(async () => (await readSession(page, session.id)).exercises[0]!.sets[0]).toMatchObject({ durationSeconds: 1815, distanceM: 9500 });
    await expect(conflict).toHaveCount(0);
  });

  test("offline: time and distance of one entry edited offline are both saved after reconnecting", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session } = await runningSession(page, [{ durationSeconds: 1200 }]);
    await page.goto(`/workouts/sessions/${session.id}`);
    const minutes = page.getByLabel("Running 記録1の時間(分)");
    const distance = page.getByLabel("Running 記録1の距離(km)");
    await expect(minutes).toHaveValue("20");

    await context.setOffline(true);
    await minutes.fill("25");
    await minutes.blur();
    await distance.fill("4.2");
    await distance.blur();
    const row = page.getByRole("listitem", { name: "Running 記録1" });
    await expect(row.locator('[data-state="networkError"]')).toHaveCount(2);

    await context.setOffline(false);
    await expect.poll(async () => (await readSession(page, session.id)).exercises[0]!.sets[0]).toMatchObject({ durationSeconds: 1500, distanceM: 4200, version: 3 });
    await expect(row.getByText("ペース 5:57 /km", { exact: true })).toBeVisible();
  });
});

test.describe("cardio in a template, its targets and history (spec 6.3, 6.5, 6.6)", () => {
  test("a template with Running starts with last time's entries as targets; one tap copies time and distance; completing lists it in history, and a correction updates it", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts/templates/new");
    const form = page.getByRole("form", { name: "新しいテンプレート" });
    await form.getByLabel("名称", { exact: true }).fill("朝ラン");
    await form.getByRole("button", { name: "種目を追加" }).click();
    const picker = page.getByRole("dialog", { name: "テンプレートに種目を追加" });
    await picker.getByLabel("種目を検索", { exact: true }).fill("running");
    await picker.getByRole("button", { name: "Running", exact: true }).click();
    await form.getByRole("button", { name: "作成する" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "朝ラン" })).toBeVisible();
    const templateId = page.url().split("/").at(-1)!;

    // Last time: two entries (one without a distance), completed.
    const previous = await send<Session>(page, "post", API, { templateId });
    const prevEntry = previous.exercises[0]!;
    await send(page, "post", `${API}/${previous.id}/exercises/${prevEntry.id}/sets`, { durationSeconds: 1815, distanceM: 5250 });
    await send(page, "post", `${API}/${previous.id}/exercises/${prevEntry.id}/sets`, { durationSeconds: 300 });
    await send(page, "patch", `${API}/${previous.id}`, { version: (await readSession(page, previous.id)).version, status: "completed" });

    await page.goto("/workouts");
    await page.getByRole("button", { name: "テンプレート「朝ラン」で開始" }).click();
    await expect(page).toHaveURL(/\/workouts\/sessions\/[0-9a-f-]{36}$/);
    const id = page.url().split("/").at(-1)!;
    const targets = page.getByRole("region", { name: "Runningの目標" });
    await expect(targets.getByRole("heading", { name: /目標\(前回の記録\)/ })).toBeVisible();
    await expect(targets.getByRole("listitem")).toHaveText([/30:15 · 5\.25\u00a0km/, /5:00/]);
    await expect(targets.getByRole("listitem").nth(1)).not.toContainText("km");
    // Results start empty.
    await expect(card(page, "Running").getByText("「コピー」で前回の値を入力できます")).toBeVisible();

    await targets.getByRole("button", { name: "Runningの目標1を実績へコピー" }).click();
    await expect.poll(async () => (await readSession(page, id)).exercises[0]!.sets.map(({ kind, durationSeconds, distanceM }) => ({ kind, durationSeconds, distanceM }))).toEqual([
      { kind: "working", durationSeconds: 1815, distanceM: 5250 },
    ]);
    await expect(page.getByLabel("Running 記録1の時間(分)")).toHaveValue("30");
    await expect(page.getByLabel("Running 記録1の時間(秒)")).toHaveValue("15");
    await expect(page.getByLabel("Running 記録1の距離(km)")).toHaveValue("5.25");

    await actionBar(page).getByRole("button", { name: "完了する" }).click();
    await expect(page).toHaveURL(/\/workouts\/\d{4}-\d{2}-\d{2}$/);

    await page.goto("/workouts/history");
    const line = page.locator(".wh-exercise").filter({ hasText: "Running" }).first();
    await expect(line).toContainText("記録 1 件 · 30:15 · 5.25\u00a0km");
    // The name opens its progress (WK-5).
    await expect(line.getByRole("link", { name: "Running のプログレス" })).toBeVisible();

    // Correction: the completed session opens with its entry, and the change reaches history.
    await page.goto(`/workouts/sessions/${id}`);
    await expect(page.getByText("完了済み・訂正できます")).toBeVisible();
    const minutes = page.getByLabel("Running 記録1の時間(分)");
    await minutes.fill("31");
    await minutes.blur();
    await expect.poll(async () => (await readSession(page, id)).exercises[0]!.sets[0]!.durationSeconds).toBe(1875);
    await page.goto("/workouts/history");
    await expect(page.locator(".wh-exercise").filter({ hasText: "Running" }).first()).toContainText("記録 1 件 · 31:15 · 5.25\u00a0km");
  });
});

const LAYOUT_TEXT = {
  ja: { row: "Running 記録1", minutes: "Running 記録1の時間(分)", seconds: "Running 記録1の時間(秒)", distance: "Running 記録1の距離(km)", pace: "ペース 4:14\u00a0/km", add: "Runningに記録を追加", time: "有酸素の時間1:30:05", km: "有酸素の距離21.25\u00a0km", history: "記録 1 件 · 1:30:05 · 21.25\u00a0km" },
  en: { row: "Running entry 1", minutes: "Running entry 1 Min (time)", seconds: "Running entry 1 Sec (time)", distance: "Running entry 1 Distance (km)", pace: "Pace 4:14\u00a0/km", add: "Add entry to Running", time: "Cardio time1:30:05", km: "Cardio distance21.25\u00a0km", history: "1 entry · 1:30:05 · 21.25\u00a0km" },
} as const;

for (const locale of ["ja", "en"] as const) {
  for (const width of [320, 344, 359, 360, 390, 1280]) {
    test.describe(`cardio entry layout at ${width}px in ${locale}`, () => {
      test.use({ viewport: { width, height: 844 } });

      test("labels, pace and the three inputs fit the row without horizontal scroll; the summary and history read the time and distance", async ({ page, context }) => {
        const text = LAYOUT_TEXT[locale];
        await signIn(context);
        await page.goto("/workouts");
        if (locale === "en") await useEnglish(page);
        const { session } = await runningSession(page, [{ durationSeconds: 5405, distanceM: 21_250 }]);
        await page.goto(`/workouts/sessions/${session.id}`);
        const row = page.getByRole("listitem", { name: text.row });
        await expect(page.getByLabel(text.minutes)).toHaveValue("90");
        await expect(page.getByLabel(text.seconds)).toHaveValue("05");
        await expect(page.getByLabel(text.distance)).toHaveValue("21.25");
        await expect(row.getByText(text.pace, { exact: true })).toBeVisible();
        await expect(card(page, "Running").getByRole("button", { name: text.add })).toBeVisible();
        const rowBox = (await row.boundingBox())!;
        for (const input of await row.locator("input").all()) {
          const box = (await input.boundingBox())!;
          expect(box.x).toBeGreaterThanOrEqual(rowBox.x);
          expect(box.x + box.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 0.5);
          expect(box.height).toBeGreaterThanOrEqual(44);
        }
        for (const label of await row.locator(".ui-field__label").all()) {
          expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        }
        // Each value is shown whole in its input (no text scrolled out of sight).
        for (const input of await row.locator("input").all()) {
          expect(await input.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        }
        // Minutes, seconds and distance share one line from 360px; below it the distance takes the next line.
        const tops = await row.locator("input").evaluateAll((inputs) => inputs.map((input) => Math.round(input.getBoundingClientRect().top)));
        expect(new Set(tops).size).toBe(width >= 360 ? 1 : 2);
        expect(tops[0]).toBe(tops[1]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        await expect(page.locator(".wk-summary")).toContainText(text.time);
        await expect(page.locator(".wk-summary")).toContainText(text.km);

        await send(page, "patch", `${API}/${session.id}`, { version: (await readSession(page, session.id)).version, status: "completed" });
        await page.goto("/workouts/history");
        const line = page.locator(".wh-exercise").filter({ hasText: "Running" }).first();
        await expect(line).toContainText(text.history);
        await expect(line).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      });
    });
  }
}

test.describe("deleting a cardio record (FIX-31)", () => {
  test("a deleted record leaves as soon as the server deletes it, before the session is read again: its row is inert, nothing more is sent for it, and a reload keeps it deleted", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { session } = await runningSession(page, [
      { durationSeconds: 1805, distanceM: 5000 },
      { durationSeconds: 600, distanceM: 2000 },
    ]);
    const doomedId = session.exercises[0]!.sets[0]!.id;
    await page.goto(`/workouts/sessions/${session.id}`);
    const running = card(page, "Running");
    await expect(running.locator(".wk-set")).toHaveCount(2);
    const doomed = await page.getByRole("listitem", { name: "Running 記録1" }).elementHandle();
    await doomed!.evaluate((el) => {
      new MutationObserver(() => {
        if (el.hasAttribute("data-leaving")) (window as unknown as { __faded?: boolean }).__faded = true;
      }).observe(el, { attributes: true, attributeFilter: ["data-leaving"] });
    });

    // The re-read after the delete does not come back until the end (a slow network, or a busy machine).
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const sessionRead = `**${API}/${session.id}`;
    await page.route(sessionRead, async (route) => {
      if (route.request().method() === "GET") await held;
      await route.fallback();
    });
    const sentForDoomed: string[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith(`/sets/${doomedId}`)) sentForDoomed.push(request.method());
    });

    await page.getByRole("button", { name: "Running 記録1を削除" }).click();
    const deleted = page.waitForResponse((response) => response.url().endsWith(`/sets/${doomedId}`) && response.request().method() === "DELETE");
    await page.getByRole("dialog", { name: "Running 記録1を削除しますか", exact: true }).getByRole("button", { name: "削除する" }).click();
    expect((await deleted).status()).toBe(204);

    // While the re-read is still held: the deleted row cannot be typed into (inert while it fades, then gone), and the record left takes its place.
    await expect.poll(() => doomed!.evaluate((el) => !el.isConnected || el.closest("[inert]") !== null)).toBe(true);
    await expect(running.locator(".wk-set")).toHaveCount(1);
    expect(await page.evaluate(() => (window as unknown as { __faded?: boolean }).__faded)).toBe(true);
    const distance = page.getByLabel("Running 記録1の距離(km)");
    await expect(distance).toHaveValue("2");
    await distance.fill("3");
    await distance.blur();
    await expect.poll(async () => (await readSession(page, session.id)).exercises[0]!.sets.map(({ distanceM }) => distanceM)).toEqual([3000]);
    expect(sentForDoomed).toEqual(["DELETE"]);

    release();
    await page.unroute(sessionRead);
    await page.reload();
    await expect(running.locator(".wk-set")).toHaveCount(1);
    await expect(page.getByLabel("Running 記録1の距離(km)")).toHaveValue("3");
    expect((await readSession(page, session.id)).exercises[0]!.sets.map(({ id }) => id)).not.toContain(doomedId);
  });
});
