import type { Page } from "@playwright/test";

import { expect, test } from "../../fixtures";
import { headers } from "../../meals/support";
import { signIn } from "../login";

/**
 * QA-1: in the development build (React StrictMode) dialogs that mount already
 * open closed right after opening. Each one must stay open past the queued
 * `close` event of StrictMode's effect remount, and still close on request.
 */

/** Waits past the task in which a stale `close` event would arrive, then checks the dialog is still shown. */
async function expectStaysOpen(page: Page, name: string) {
  const dialog = page.getByRole("dialog", { name });
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(500);
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((el) => (el as HTMLDialogElement).open)).toBe(true);
  return dialog;
}

test.describe("dialogs in the development build (StrictMode)", () => {
  test("「食品を追加」 on /meals stays open, and Escape closes it back to the button", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const open = page.getByRole("button", { name: "食品を追加", exact: true });
    await open.click();
    await expectStaysOpen(page, "食品を追加");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "食品を追加" })).toHaveCount(0);
    await expect(open).toBeFocused();
  });

  test("on a phone (390px), the bottom 「食品を追加」 (the copy after the day, QA-5) stays open, and Escape closes it back to the button", async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(context);
    await page.goto("/meals");
    const open = page.getByRole("button", { name: "食品を追加", exact: true });
    await expect(open).toBeVisible();
    expect(await open.evaluate((el) => el.closest(".ml-add-bar")!.classList.contains("ml-add-bar--end"))).toBe(true);
    await open.click();
    await expectStaysOpen(page, "食品を追加");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "食品を追加" })).toHaveCount(0);
    await expect(open).toBeFocused();
  });

  test("back from creating a food in 「食品を追加」 (UX-3), the reopened dialog stays open on the new food, once", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    await page.getByRole("button", { name: "夕食に追加" }).click();
    const dialog = page.getByRole("dialog", { name: "食品を追加" });
    await dialog.getByLabel("食品を検索").fill("開発ビルド確認食品");
    await dialog.getByRole("link", { name: "食品を作成" }).click();
    const form = page.getByRole("form", { name: "新しい食品" });
    await expect(form.getByLabel("名称")).toHaveValue("開発ビルド確認食品");
    for (const [label, value] of [["カロリー", "100"], ["たんぱく質", "1"], ["脂質", "1"], ["炭水化物", "20"]] as const) await form.getByLabel(label).fill(value);
    await form.getByRole("button", { name: "作成する" }).click();
    const reopened = await expectStaysOpen(page, "食品を追加");
    await expect(reopened.getByRole("group", { name: "選んだ食品" })).toContainText("開発ビルド確認食品");
    await expect(page).not.toHaveURL(/addFood=/);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "食品を追加" })).toHaveCount(0);
    await page.waitForTimeout(500);
    await expect(page.getByRole("dialog", { name: "食品を追加" })).toHaveCount(0);
  });

  test("「メニューから追加」 on /meals stays open, and the close button closes it", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    await page.getByRole("button", { name: "メニューから追加", exact: true }).click();
    const dialog = await expectStaysOpen(page, "メニューから追加");
    await dialog.getByRole("button", { name: "閉じる" }).click();
    await expect(page.getByRole("dialog", { name: "メニューから追加" })).toHaveCount(0);
  });

  test("「メニューから追加」 on /meals/menus stays open", async ({ page, context }) => {
    await signIn(context);
    // A menu to add: without one the list offers no 「メニューから追加」 (FIX-27).
    const foods = (await (await page.request.get(`/api/v1/foods?q=${encodeURIComponent("ごはん")}`)).json()) as { items: { id: string; name: string }[] };
    const rice = foods.items.find((food) => food.name === "ごはん(精白米)")!;
    const created = await page.request.post("/api/v1/custom-menus", { headers: headers(), data: { name: "朝の定番", items: [{ foodId: rice.id, quantity: 150 }] } });
    expect(created.status()).toBe(201);
    await page.goto("/meals/menus");
    await page.getByRole("button", { name: "メニューから追加", exact: true }).click();
    await expectStaysOpen(page, "メニューから追加");
  });

  test("starting with a session in progress shows 「進行中のセッションがあります」 and it stays open", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const response = await page.request.post("/api/v1/workout-sessions", { headers: headers(), data: { name: "朝の部" } });
    expect(response.status()).toBe(201);
    await page.reload();
    const start = page.getByRole("region", { name: "セッションを開始" }).getByRole("button", { name: "空のセッションを開始" });
    await start.click();
    const dialog = await expectStaysOpen(page, "進行中のセッションがあります");
    // QA-6: cancel and Escape give the focus back to the start button pressed, not to <body>.
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    await expect(page.getByRole("dialog", { name: "進行中のセッションがあります" })).toHaveCount(0);
    await expect(start).toBeFocused();
    await start.click();
    await expectStaysOpen(page, "進行中のセッションがあります");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "進行中のセッションがあります" })).toHaveCount(0);
    await expect(start).toBeFocused();
  });

  test("a body record's 「訂正」 dialog (UI-6) stays open, and Escape closes it back to the button", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/progress/body");
    const { today } = (await (await page.request.get("/api/v1/body-records")).json()) as { today: string };
    const past = new Date(Date.parse(`${today}T00:00:00Z`) - 2 * 86_400_000).toISOString().slice(0, 10);
    expect((await page.request.put(`/api/v1/body-records/${past}`, { headers: headers(), data: { weightKg: 72, bodyFatPercent: null, version: null } })).status()).toBe(201);
    await page.reload();
    const open = page.getByTestId(`body-record-${past}`).getByRole("button", { name: /の記録を訂正$/ });
    await open.click();
    const dialog = page.getByRole("dialog", { name: /の記録を訂正$/ });
    await expect(dialog).toBeVisible();
    await page.waitForTimeout(500);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel("体重")).toHaveValue("72");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(open).toBeFocused();
  });
});
