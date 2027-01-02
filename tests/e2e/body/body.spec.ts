import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * Body composition (B-030, spec 8.1/8.2, 17.3) against the production build with a real
 * session. Every test signs in as its own user, so records are scoped to it.
 */

const API = "/api/v1/body-records";
const origin = () => ({ Origin: process.env.E2E_BASE_URL! });

type Record = { date: string; weightKg: number; bodyFatPercent: number | null; version: number };

async function listOf(page: Page): Promise<{ today: string; items: Record[] }> {
  const res = await page.request.get(API);
  expect(res.status()).toBe(200);
  return res.json();
}

async function putRecord(page: Page, date: string, body: { weightKg: number; bodyFatPercent: number | null; version: number | null }) {
  return page.request.put(`${API}/${date}`, { data: body, headers: { "Idempotency-Key": randomUUID(), ...origin() } });
}

/** `date` shifted by `n` days (both `YYYY-MM-DD`). */
function shift(date: string, n: number): string {
  const ms = Date.parse(`${date}T00:00:00Z`) + n * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

const form = (page: Page) => page.getByTestId("body-record-form");
const formStatus = (page: Page) => form(page).getByRole("status");
const row = (page: Page, date: string) => page.getByTestId(`body-record-${date}`);
/** The correction dialog a row's 「訂正」 opens (the meal correction's pattern, UI-6). */
const editDialog = (page: Page) => page.getByRole("dialog", { name: /の記録を訂正$/ });

test.describe("body records API (production build, real session)", () => {
  test("PUT creates, an unconfirmed re-entry is 409, the confirmed one updates; trend, delete and 401", async ({ page, baseURL, playwright }) => {
    await signIn(page.context());
    const { today, items } = await listOf(page);
    expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(items).toEqual([]);

    const created = await putRecord(page, today, { weightKg: 70.5, bodyFatPercent: 18, version: null });
    expect(created.status()).toBe(201);
    const again = await putRecord(page, today, { weightKg: 70, bodyFatPercent: null, version: null });
    expect(again.status()).toBe(409);
    expect(await again.json()).toMatchObject({ error: { code: "version_conflict", current: { weightKg: 70.5, version: 1 } } });
    const updated = await putRecord(page, today, { weightKg: 70, bodyFatPercent: null, version: 1 });
    expect(updated.status()).toBe(200);
    expect(await updated.json()).toEqual({ date: today, weightKg: 70, bodyFatPercent: null, version: 2, firstOfKind: false });

    const future = await putRecord(page, shift(today, 1), { weightKg: 70, bodyFatPercent: null, version: null });
    expect(future.status()).toBe(422);

    expect((await putRecord(page, shift(today, -2), { weightKg: 71.2, bodyFatPercent: 20.5, version: null })).status()).toBe(201);
    const trend = await page.request.get(`${API}/trend?from=${shift(today, -6)}&to=${today}`);
    expect(await trend.json()).toMatchObject({
      points: [{ date: shift(today, -2) }, { date: today }],
      weight: { start: { value: 71.2 }, latest: { value: 70 }, change: -1.2 },
      bodyFat: { start: { value: 20.5 }, latest: { value: 20.5 }, change: 0 },
    });

    const del = (version: number) => page.request.delete(`${API}/${today}`, { data: { version }, headers: { "Idempotency-Key": randomUUID(), ...origin() } });
    const stale = await del(1);
    expect(stale.status()).toBe(409);
    expect(await stale.json()).toMatchObject({ error: { code: "version_conflict", current: { version: 2 } } });
    const deleted = await del(2);
    expect(deleted.status()).toBe(204);
    expect((await page.request.get(`${API}/${today}`)).status()).toBe(404);

    const anonymous = await playwright.request.newContext({ baseURL });
    expect((await anonymous.get(API)).status()).toBe(401);
    await anonymous.dispose();
  });
});

test.describe("/progress/body", () => {
  test("records today's weight, then asks before overwriting the same day and updates the one record", async ({ page }) => {
    await signIn(page.context());
    await page.goto("/progress/body");
    await expect(page.getByRole("heading", { level: 1, name: "体組成" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "体組成の記録はまだありません" })).toBeVisible();
    // The area is still Progress (derived from the URL).
    await expect(page.getByRole("navigation", { name: "メインナビゲーション" }).first().getByRole("link", { name: "進捗" })).toHaveAttribute("aria-current", "page");

    const { today } = await listOf(page);
    await expect(form(page).getByLabel("日付")).toHaveValue(today);
    await form(page).getByLabel("体重").fill("70.5");
    await form(page).getByLabel("体脂肪率(任意)").fill("18");
    await form(page).getByRole("button", { name: "記録する" }).click();
    await expect(formStatus(page)).toContainText("保存しました");
    await expect(row(page, today)).toContainText("70.5");
    await expect(form(page).getByLabel("体重")).toHaveValue("");
    await expect(form(page)).toContainText("記録済み(上書き前に確認します)");

    // Re-entry: a confirmation first; cancelling sends nothing.
    await form(page).getByLabel("体重").fill("69.8");
    await form(page).getByRole("button", { name: "記録する" }).click();
    const dialog = page.getByRole("dialog", { name: /の記録を上書きしますか/ });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("体重 70.5 kg・体脂肪率 18 %");
    await expect(dialog).toContainText("体重 69.8 kg・体脂肪率 未入力");
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    await expect(dialog).toBeHidden();
    expect((await listOf(page)).items).toMatchObject([{ date: today, weightKg: 70.5, version: 1 }]);

    await form(page).getByRole("button", { name: "記録する" }).click();
    await dialog.getByRole("button", { name: "上書きする" }).click();
    await expect(formStatus(page)).toContainText("保存しました");
    await expect(row(page, today)).toContainText("69.8");
    expect((await listOf(page)).items).toEqual([{ date: today, weightKg: 69.8, bodyFatPercent: null, version: 2 }]);
  });

  test("a record changed in another tab after the screen loaded is a conflict, not a silent overwrite", async ({ page }) => {
    await signIn(page.context());
    const { today } = await listOf(page);
    await page.goto("/progress/body");
    await expect(page.getByRole("heading", { name: "体組成の記録はまだありません" })).toBeVisible();
    await expect(form(page).getByRole("button", { name: "記録する" })).toBeEnabled();
    // Another tab records the same day after this screen read it as empty.
    expect((await putRecord(page, today, { weightKg: 80, bodyFatPercent: null, version: null })).status()).toBe(201);

    await form(page).getByLabel("体重").fill("70");
    await form(page).getByRole("button", { name: "記録する" }).click();
    const conflict = form(page).getByRole("group", { name: /ほかの操作で更新されました/ });
    await expect(conflict).toContainText("体重 80 kg");
    await expect(conflict).toContainText("体重 70 kg");
    expect((await listOf(page)).items).toMatchObject([{ weightKg: 80, version: 1 }]);

    await conflict.getByRole("button", { name: "自分の入力で上書き" }).click();
    await expect(formStatus(page)).toContainText("保存しました");
    expect((await listOf(page)).items).toMatchObject([{ weightKg: 70, version: 2 }]);
  });

  test("corrects and deletes a past record from the list (delete asks first)", async ({ page }) => {
    await signIn(page.context());
    const { today } = await listOf(page);
    const past = shift(today, -3);
    const older = shift(today, -10);
    await putRecord(page, past, { weightKg: 72, bodyFatPercent: 21.5, version: null });
    await putRecord(page, older, { weightKg: 73, bodyFatPercent: null, version: null });
    await page.goto("/progress/body");

    // Newest first.
    await expect(page.locator("[data-testid^=body-record-2]")).toHaveCount(2);
    const ids = await page.locator("[data-testid^=body-record-2]").evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")));
    expect(ids).toEqual([`body-record-${past}`, `body-record-${older}`]);
    await expect(row(page, older)).toContainText("体脂肪率 未入力");

    const correct = row(page, past).getByRole("button", { name: /の記録を訂正$/ });
    await correct.click();
    const edit = editDialog(page);
    await expect(edit).toBeVisible();
    // Not an inline form in the row any more.
    await expect(row(page, past).locator(".ui-list-row__editor")).toHaveCount(0);
    await expect(edit.getByLabel("体重")).toHaveValue("72");
    await expect(edit.getByLabel("体脂肪率(任意)")).toHaveValue("21.5");
    await edit.getByLabel("体重").fill("71.4");
    await edit.getByLabel("体脂肪率(任意)").fill("");
    await edit.getByRole("button", { name: "訂正を保存" }).click();
    await expect(edit).toBeHidden();
    await expect(correct).toBeFocused();
    await expect(row(page, past)).toContainText("71.4");
    expect((await listOf(page)).items[0]).toEqual({ date: past, weightKg: 71.4, bodyFatPercent: null, version: 2 });

    await row(page, older).getByRole("button", { name: /の記録を削除$/ }).click();
    const dialog = page.getByRole("dialog", { name: /の記録を削除しますか/ });
    await expect(dialog).toContainText("体重 73 kg・体脂肪率 未入力 を削除します");
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    expect((await listOf(page)).items).toHaveLength(2);

    await row(page, older).getByRole("button", { name: /の記録を削除$/ }).click();
    await dialog.getByRole("button", { name: "削除する" }).click();
    await expect(row(page, older)).toHaveCount(0);
    expect((await listOf(page)).items.map((item) => item.date)).toEqual([past]);
  });

  test("a delete confirmed for a record corrected in another tab keeps it and asks again with the current values", async ({ page }) => {
    await signIn(page.context());
    const { today } = await listOf(page);
    const past = shift(today, -2);
    await putRecord(page, past, { weightKg: 72, bodyFatPercent: null, version: null });
    await page.goto("/progress/body");
    await row(page, past).getByRole("button", { name: /の記録を削除$/ }).click();
    const dialog = page.getByRole("dialog", { name: /の記録を削除しますか/ });
    await expect(dialog).toContainText("体重 72 kg");
    // Another tab corrects the record while the dialog is open.
    expect((await putRecord(page, past, { weightKg: 65, bodyFatPercent: 12, version: 1 })).status()).toBe(200);
    await dialog.getByRole("button", { name: "削除する" }).click();

    const conflict = row(page, past).getByRole("group", { name: /変更されたため削除していません/ });
    await expect(conflict).toContainText("体重 65 kg・体脂肪率 12 %");
    expect((await listOf(page)).items).toMatchObject([{ date: past, weightKg: 65, version: 2 }]);

    await conflict.getByRole("button", { name: "現在の記録を削除" }).click();
    await expect(dialog).toContainText("体重 65 kg・体脂肪率 12 %");
    await dialog.getByRole("button", { name: "削除する" }).click();
    await expect(row(page, past)).toHaveCount(0);
    expect((await listOf(page)).items).toEqual([]);
  });

  test("an unsent entry can be discarded while still offline, which frees the date", async ({ page }) => {
    await signIn(page.context());
    const { today } = await listOf(page);
    await page.goto("/progress/body");
    await expect(form(page).getByRole("button", { name: "記録する" })).toBeEnabled();
    await page.route(`**${API}/**`, (route) => (route.request().method() === "PUT" ? route.abort("internetdisconnected") : route.continue()));
    await form(page).getByLabel("体重").fill("68.4");
    await form(page).getByRole("button", { name: "記録する" }).click();
    await expect(formStatus(page)).toContainText("通信できず保存できませんでした");
    await expect(form(page).getByLabel("日付")).toBeDisabled();

    await form(page).getByRole("button", { name: "この入力を破棄" }).click();
    await expect(form(page).getByLabel("日付")).toBeEnabled();
    await expect(form(page).getByRole("button", { name: "この入力を破棄" })).toHaveCount(0);
    await form(page).getByLabel("日付").fill(shift(today, -1));
    await expect(form(page).getByLabel("日付")).toHaveValue(shift(today, -1));
    await expect(page.getByRole("region", { name: /未送信の変更が \d+ 件あります/ })).toHaveCount(0);
    expect((await listOf(page)).items).toEqual([]);
  });

  test("deleting right after a correction names the corrected version, even before the list is read again", async ({ page }) => {
    await signIn(page.context());
    const { today } = await listOf(page);
    const past = shift(today, -2);
    await putRecord(page, past, { weightKg: 72, bodyFatPercent: null, version: null });
    await page.goto("/progress/body");
    await row(page, past).getByRole("button", { name: /の記録を訂正$/ }).click();
    // From here the list cannot be read again: only the save's own answer can carry the new version.
    await page.route(`**${API}?*`, (route) => route.abort("internetdisconnected"));
    await page.route(`**${API}`, (route) => (route.request().method() === "GET" ? route.abort("internetdisconnected") : route.continue()));
    const edit = editDialog(page);
    await edit.getByLabel("体重").fill("71");
    await edit.getByRole("button", { name: "訂正を保存" }).click();
    await expect(edit).toBeHidden();
    await expect(row(page, past)).toContainText("71");

    await row(page, past).getByRole("button", { name: /の記録を削除$/ }).click();
    const dialog = page.getByRole("dialog", { name: /の記録を削除しますか/ });
    await expect(dialog).toContainText("体重 71 kg");
    await dialog.getByRole("button", { name: "削除する" }).click();
    // The delete's own state: the row's second status (the first is the correction's, UI-6).
    const statuses = row(page, past).getByRole("status");
    await expect(statuses).toHaveCount(2);
    await expect(statuses.nth(1)).toHaveAttribute("data-state", "saved");
    await expect(row(page, past).getByRole("group", { name: /変更されたため/ })).toHaveCount(0);
    await page.unrouteAll();
    expect((await listOf(page)).items).toEqual([]);
  });

  test("a correction and a delete made offline are both sent once back online, with no conflict with each other", async ({ page }) => {
    await signIn(page.context());
    const { today } = await listOf(page);
    const past = shift(today, -2);
    await putRecord(page, past, { weightKg: 72, bodyFatPercent: null, version: null });
    await page.goto("/progress/body");
    await expect(row(page, past)).toBeVisible();

    const sent: string[] = [];
    let offline = true;
    await page.route(`**${API}/${past}`, (route) => {
      const method = route.request().method();
      if (method === "GET") return route.continue();
      sent.push(`${method} ${route.request().postData()}`);
      return offline ? route.abort("internetdisconnected") : route.continue();
    });
    // Correct (version 1 → would be 2), then delete the record the dialog shows (version 1), both offline.
    await row(page, past).getByRole("button", { name: /の記録を訂正$/ }).click();
    const edit = editDialog(page);
    await edit.getByLabel("体重").fill("71");
    await edit.getByRole("button", { name: "訂正を保存" }).click();
    await expect(edit.getByRole("status").last()).toContainText("通信できず保存できませんでした");
    await edit.getByRole("button", { name: "閉じる" }).click();
    await expect(edit).toBeHidden();
    await row(page, past).getByRole("button", { name: /の記録を削除$/ }).click();
    await page.getByRole("dialog", { name: /の記録を削除しますか/ }).getByRole("button", { name: "削除する" }).click();
    const unsent = page.getByRole("region", { name: /未送信の変更が 2 件あります/ });
    await expect(unsent).toBeVisible();
    // The delete waits behind the unsent correction of the same record: it never goes out ahead of it (FIX-5).
    expect(sent.filter((line) => line.startsWith("DELETE"))).toEqual([]);

    offline = false;
    await unsent.getByRole("button", { name: "すべて再試行" }).click();
    await expect(page.getByRole("region", { name: /未送信の変更が \d+ 件あります/ })).toHaveCount(0);
    await expect(row(page, past)).toHaveCount(0);
    await expect(page.getByRole("group", { name: /変更されたため/ })).toHaveCount(0);
    // The correction first, then the delete on the version it returned (in the JSON body).
    expect(sent.map((line) => line.split(" ")[0])).toEqual(["PUT", "PUT", "DELETE"]);
    expect(sent.at(-1)).toMatch(/^DELETE .*"version":2/);
    expect((await listOf(page)).items).toEqual([]);
  });

  test("a correction over a change made elsewhere is a conflict shown in the row: keeping mine saves it", async ({ page }) => {
    await signIn(page.context());
    const { today } = await listOf(page);
    const past = shift(today, -2);
    await putRecord(page, past, { weightKg: 72, bodyFatPercent: null, version: null });
    await page.goto("/progress/body");
    await expect(row(page, past)).toBeVisible();
    // Another tab corrects the record after this screen read it.
    expect((await putRecord(page, past, { weightKg: 65, bodyFatPercent: 12, version: 1 })).status()).toBe(200);

    await row(page, past).getByRole("button", { name: /の記録を訂正$/ }).click();
    const edit = editDialog(page);
    await edit.getByLabel("体重").fill("71");
    await edit.getByRole("button", { name: "訂正を保存" }).click();
    await expect(edit.getByRole("status").last()).toHaveAttribute("data-state", "conflict");
    await page.keyboard.press("Escape");
    await expect(edit).toBeHidden();
    const conflict = row(page, past).getByRole("group", { name: /ほかの操作で更新されました/ });
    await expect(conflict).toContainText("体重 65 kg・体脂肪率 12 %");
    await expect(conflict).toContainText("体重 71 kg・体脂肪率 未入力");
    expect((await listOf(page)).items).toMatchObject([{ date: past, weightKg: 65, version: 2 }]);
    await conflict.getByRole("button", { name: "自分の入力で上書き" }).click();
    await expect(conflict).toHaveCount(0);
    await expect(row(page, past)).toContainText("71");
    // The row shows the overwrite as soon as it is queued; the server has it once the send lands (polled, not raced).
    await expect.poll(async () => (await listOf(page)).items).toEqual([{ date: past, weightKg: 71, bodyFatPercent: null, version: 3 }]);
  });

  test("a record changed elsewhere and read again while the correction dialog is open is a conflict, never an overwrite; saving the same input again closes the dialog", async ({ page }) => {
    await signIn(page.context());
    const { today } = await listOf(page);
    const past = shift(today, -2);
    await putRecord(page, past, { weightKg: 72, bodyFatPercent: null, version: null });
    await page.goto("/progress/body");
    await row(page, past).getByRole("button", { name: /の記録を訂正$/ }).click();
    const edit = editDialog(page);
    await edit.getByLabel("体重").fill("71");

    // Another device corrects the record; this screen then reads the list again (reconnect) behind the dialog.
    expect((await putRecord(page, past, { weightKg: 65, bodyFatPercent: 12, version: 1 })).status()).toBe(200);
    const reread = page.waitForResponse((response) => new URL(response.url()).pathname === API && response.request().method() === "GET" && response.ok());
    await page.context().setOffline(true);
    await page.context().setOffline(false);
    await reread;
    await expect(row(page, past).locator(".body-values")).toContainText("65");
    await expect(edit.getByLabel("体重")).toHaveValue("71");

    await edit.getByRole("button", { name: "訂正を保存" }).click();
    await expect(edit.getByRole("status").last()).toHaveAttribute("data-state", "conflict");
    expect((await listOf(page)).items).toEqual([{ date: past, weightKg: 65, bodyFatPercent: 12, version: 2 }]);
    // Nothing new to send: the same input again closes the dialog, and the row keeps the choice.
    await edit.getByRole("button", { name: "訂正を保存" }).click();
    await expect(edit).toBeHidden();
    const conflict = row(page, past).getByRole("group", { name: /ほかの操作で更新されました/ });
    await expect(conflict).toContainText("体重 65 kg・体脂肪率 12 %");
    await expect(conflict).toContainText("体重 71 kg・体脂肪率 未入力");
    expect((await listOf(page)).items).toEqual([{ date: past, weightKg: 65, bodyFatPercent: 12, version: 2 }]);
  });

  test("a correction that cannot reach the server keeps its input in the dialog and in the row, and its retry saves it once", async ({ page }) => {
    await signIn(page.context());
    const { today } = await listOf(page);
    const past = shift(today, -2);
    await putRecord(page, past, { weightKg: 72, bodyFatPercent: null, version: null });
    await page.goto("/progress/body");
    await expect(row(page, past)).toBeVisible();
    await page.route(`**${API}/${past}`, (route) => (route.request().method() === "PUT" ? route.abort("internetdisconnected") : route.continue()));

    // Checked before sending: an empty weight is refused next to the input.
    await row(page, past).getByRole("button", { name: /の記録を訂正$/ }).click();
    const edit = editDialog(page);
    await edit.getByLabel("体重").fill("");
    await edit.getByRole("button", { name: "訂正を保存" }).click();
    await expect(edit.getByText("体重を入力してください。")).toBeVisible();
    await expect(edit.getByLabel("体重")).toHaveAttribute("aria-invalid", "true");

    await edit.getByLabel("体重").fill("70.2");
    await edit.getByRole("button", { name: "訂正を保存" }).click();
    await expect(edit.getByRole("status").last()).toContainText("通信できず保存できませんでした");
    await expect(edit.getByLabel("体重")).toHaveValue("70.2");
    await edit.getByRole("button", { name: "閉じる" }).click();
    await expect(edit).toBeHidden();
    // The row says what is waiting, with its retry.
    await expect(row(page, past)).toContainText("体重 70.2 kg・体脂肪率 未入力");
    const status = row(page, past).getByRole("status").filter({ hasText: "通信できず保存できませんでした" });
    await expect(status).toBeVisible();
    // Opened again, the dialog shows the unsent input.
    await row(page, past).getByRole("button", { name: /の記録を訂正$/ }).click();
    await expect(edit.getByLabel("体重")).toHaveValue("70.2");
    await page.keyboard.press("Escape");
    await expect(edit).toBeHidden();

    await page.unroute(`**${API}/${past}`);
    await status.getByRole("button", { name: /再試行/ }).click();
    await expect.poll(async () => (await listOf(page)).items).toEqual([{ date: past, weightKg: 70.2, bodyFatPercent: null, version: 2 }]);
    await expect(row(page, past)).toContainText("70.2");
  });

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1280, height: 900 },
  ]) {
    test(`the correction dialog is the shared dialog: a bottom sheet on a phone, centered on a PC (${viewport.width}px)`, async ({ page }) => {
      await signIn(page.context());
      const { today } = await listOf(page);
      const past = shift(today, -2);
      await putRecord(page, past, { weightKg: 72, bodyFatPercent: null, version: null });
      await page.setViewportSize(viewport);
      await page.goto("/progress/body");
      await row(page, past).getByRole("button", { name: /の記録を訂正$/ }).click();
      const edit = editDialog(page);
      await expect(edit).toBeVisible();
      // Focus moves into the dialog (the page behind is inert).
      expect(await edit.evaluate((el) => el.contains(document.activeElement))).toBe(true);
      await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== "running"));
      const box = (await edit.boundingBox())!;
      if (viewport.width < 1024) {
        expect(Math.round(box.y + box.height)).toBe(viewport.height);
        expect(Math.round(box.x)).toBe(0);
        expect(Math.round(box.width)).toBe(viewport.width);
      } else {
        expect(Math.abs(box.x - (viewport.width - box.x - box.width))).toBeLessThanOrEqual(2);
        expect(box.y).toBeGreaterThan(0);
        expect(box.y + box.height).toBeLessThan(viewport.height);
      }
      const save = edit.getByRole("button", { name: "訂正を保存" });
      expect((await save.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    });
  }

  test("shows field errors next to the inputs and refuses a future date", async ({ page }) => {
    await signIn(page.context());
    const { today } = await listOf(page);
    await page.goto("/progress/body");
    await form(page).getByRole("button", { name: "記録する" }).click();
    await expect(form(page).getByText("体重を入力してください。")).toBeVisible();
    await expect(form(page).getByLabel("体重")).toHaveAttribute("aria-invalid", "true");

    await form(page).getByLabel("体重").fill("70.123");
    await form(page).getByLabel("体脂肪率(任意)").fill("90");
    await expect(form(page).getByText("小数は 2 桁までです。")).toBeVisible();
    await expect(form(page).getByText("体脂肪率は 1〜80 % の範囲で入力してください。")).toBeVisible();

    await form(page).getByLabel("体重").fill("70");
    await form(page).getByLabel("体脂肪率(任意)").fill("");
    await form(page).getByLabel("日付").fill(shift(today, 1));
    await form(page).getByRole("button", { name: "記録する" }).click();
    await expect(form(page).getByText("未来の日付には記録できません。")).toBeVisible();
    expect((await listOf(page)).items).toEqual([]);

    // Fixed input: the error goes away and the save goes through.
    await form(page).getByLabel("日付").fill(shift(today, -1));
    await expect(form(page).getByText("未来の日付には記録できません。")).toHaveCount(0);
    await form(page).getByRole("button", { name: "記録する" }).click();
    await expect(formStatus(page)).toContainText("保存しました");
    expect((await listOf(page)).items).toMatchObject([{ date: shift(today, -1), weightKg: 70 }]);
  });

  test("keeps the input when the save cannot reach the server, and resends it without a duplicate", async ({ page }) => {
    await signIn(page.context());
    const { today } = await listOf(page);
    await page.goto("/progress/body");
    await expect(form(page).getByRole("button", { name: "記録する" })).toBeEnabled();
    await page.route(`**${API}/${today}`, (route) => (route.request().method() === "PUT" ? route.abort("internetdisconnected") : route.continue()));
    await form(page).getByLabel("体重").fill("68.4");
    await form(page).getByRole("button", { name: "記録する" }).click();
    await expect(formStatus(page)).toContainText("通信できず保存できませんでした");
    await expect(form(page).getByLabel("体重")).toHaveValue("68.4");
    // The unsent record belongs to this date: the date stays until it is sent or discarded.
    await expect(form(page).getByLabel("日付")).toBeDisabled();
    await expect(form(page)).toContainText("未送信の記録があるため日付を変えられません");

    await page.unroute(`**${API}/${today}`);
    await formStatus(page).getByRole("button", { name: /再試行/ }).click();
    await expect(formStatus(page)).toContainText("保存しました");
    expect((await listOf(page)).items).toEqual([{ date: today, weightKg: 68.4, bodyFatPercent: null, version: 1 }]);
    await expect(form(page).getByLabel("日付")).toBeEnabled();
  });

  test("is translated into English", async ({ page, context }) => {
    await signIn(context);
    // The language is the profile's (B-007).
    const profile = (await (await page.request.get("/api/v1/profile")).json()) as { version: number };
    const switched = await page.request.patch("/api/v1/profile", {
      data: { version: profile.version, locale: "en" },
      headers: { "Idempotency-Key": randomUUID(), ...origin() },
    });
    expect(switched.status()).toBe(200);
    await page.goto("/progress/body");
    await expect(page.getByRole("heading", { level: 1, name: "Body composition" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "No body composition records yet" })).toBeVisible();
    await form(page).getByLabel("Weight").fill("70");
    await form(page).getByRole("button", { name: "Record" }).click();
    await expect(formStatus(page)).toBeVisible();
    await page.getByRole("button", { name: /^Correct the record of / }).click();
    const edit = page.getByRole("dialog", { name: /^Correct the record of / });
    await expect(edit.getByLabel("Weight")).toHaveValue("70");
    await edit.getByLabel("Weight").fill("69.5");
    await edit.getByRole("button", { name: "Save correction" }).click();
    await expect(edit).toBeHidden();
    await expect(page.getByTestId(/^body-record-\d/)).toContainText("69.5");
  });

  test("is reached from 進捗, has 44px controls with a focus outline, and no sideways scroll on a phone", async ({ page }) => {
    await signIn(page.context());
    const { today } = await listOf(page);
    await putRecord(page, today, { weightKg: 70, bodyFatPercent: null, version: null });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/progress");
    await page.getByRole("link", { name: "体組成を記録" }).click();
    await expect(page).toHaveURL(/\/progress\/body$/);
    await expect(row(page, today)).toBeVisible();

    const controls = [
      page.getByRole("link", { name: "進捗へ戻る" }),
      form(page).getByLabel("日付"),
      form(page).getByLabel("体重"),
      form(page).getByLabel("体脂肪率(任意)"),
      form(page).getByRole("button", { name: "記録する" }),
      row(page, today).getByRole("button", { name: /の記録を訂正$/ }),
      row(page, today).getByRole("button", { name: /の記録を削除$/ }),
    ];
    for (const control of controls) {
      const box = await control.boundingBox();
      expect(box!.height, await control.evaluate((el) => el.outerHTML.slice(0, 80))).toBeGreaterThanOrEqual(44);
      await control.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await expect(control).toBeFocused();
      const outline = await control.evaluate((el) => `${getComputedStyle(el).outlineStyle} ${getComputedStyle(el).outlineWidth}`);
      expect(outline).not.toMatch(/^none|\b0px$/);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
