import { expect, test } from "./fixtures";
import { settledBox } from "./support/layout";

const mobile = { width: 390, height: 844 };

test("/ui-fixtures is not served without UI_FIXTURES", async ({ playwright }) => {
  const ctx = await playwright.request.newContext({ baseURL: process.env.E2E_DB_DOWN_BASE_URL });
  try {
    const res = await ctx.get("/ui-fixtures");
    expect(res.status()).toBe(404);
  } finally {
    await ctx.dispose();
  }
});

test.describe("Dialog in a real browser", () => {
  test("Escape closes it through the parent and focus returns to the opener", async ({ page }) => {
    await page.goto("/ui-fixtures");
    const opener = page.getByRole("button", { name: "ダイアログを開く" });
    await opener.focus();
    await page.keyboard.press("Enter");

    const dialog = page.getByRole("dialog", { name: "食品を追加" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAccessibleDescription("量を入力してください");
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await expect(page.getByTestId("plain-state")).toHaveText("開いている");

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("plain-state")).toHaveText("閉じている");
    await expect(opener).toBeFocused();
  });

  test("the close button closes it and focus returns to the opener", async ({ page }) => {
    await page.goto("/ui-fixtures");
    const opener = page.getByRole("button", { name: "ダイアログを開く" });
    await opener.click();
    await page.getByRole("dialog").getByRole("button", { name: "閉じる" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(opener).toBeFocused();
  });

  test("on close, focus lands on returnFocusTo, not the opener the browser would restore, and stays there after the exit", async ({ page }) => {
    await page.goto("/ui-fixtures");
    const opener = page.getByRole("button", { name: "戻り先つきで開く" });
    const target = page.getByTestId("return-target");
    await opener.click();
    const dialog = page.getByRole("dialog", { name: "戻り先を指定" });
    await expect(dialog).toBeVisible();
    await expect(page.locator("dialog")).toHaveCount(1);

    await dialog.getByRole("button", { name: "閉じる" }).click();
    // The exit has ended once the closed dialog has left the page.
    await expect(page.locator("dialog")).toHaveCount(0);
    await expect(target).toBeFocused();
    await expect(opener).not.toBeFocused();
  });

  test("a parent that keeps it open stays in sync through repeated Escape", async ({ page }) => {
    await page.goto("/ui-fixtures");
    const opener = page.getByRole("button", { name: "閉じない確認を開く" });
    await opener.click();
    const dialog = page.getByRole("dialog", { name: "未保存の変更があります" });
    await expect(dialog).toBeVisible();
    const memo = dialog.getByLabel("メモ");
    await memo.focus();

    // Chrome force-closes on the second Escape without user activation between.
    for (let i = 1; i <= 3; i++) {
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("close-requests")).toHaveText(String(i));
      await expect(dialog).toBeVisible();
      await expect(page.getByTestId("guarded-state")).toHaveText("開いている");
      expect(await dialog.evaluate((el) => (el as HTMLDialogElement).open)).toBe(true);
      // Reopening after a forced close puts focus back where it was in the dialog.
      await expect(memo).toBeFocused();
    }

    await dialog.getByRole("button", { name: "破棄して閉じる" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("guarded-state")).toHaveText("閉じている");
    await expect(opener).toBeFocused();
  });
});

test("every interactive part of the kit is at least a 44px tap target", async ({ page }) => {
  await page.setViewportSize(mobile);
  await page.goto("/ui-fixtures");
  await page.getByRole("button", { name: "トーストを出す" }).click();
  await expect(page.getByRole("region", { name: "通知" })).toContainText("保存しました");

  const measure = async () => {
    const targets = await page.locator("button:visible, input:visible, a:visible, [role=radio]:visible").all();
    expect(targets.length).toBeGreaterThan(10);
    for (const target of targets) {
      // A checkbox is tapped through its whole label (Checkbox, UI-3).
      const isCheckbox = (await target.getAttribute("type")) === "checkbox";
      const box = await (isCheckbox ? target.locator("xpath=ancestor::label[1]") : target).boundingBox();
      const label = (await target.getAttribute("aria-label")) ?? (await target.textContent()) ?? "";
      expect(box!.height, `${label} height`).toBeGreaterThanOrEqual(44);
      expect(box!.width, `${label} width`).toBeGreaterThanOrEqual(44);
    }
  };
  await measure();

  await page.getByRole("button", { name: "ダイアログを開く" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  const close = page.getByRole("dialog").getByRole("button", { name: "閉じる" });
  const box = await close.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect(box!.width).toBeGreaterThanOrEqual(44);
  const input = await page.getByRole("dialog").getByLabel("量").boundingBox();
  expect(input!.height).toBeGreaterThanOrEqual(44);
});

test("the sheet sits at the bottom on mobile and the dialog is centered on desktop", async ({ page }) => {
  await page.setViewportSize(mobile);
  await page.goto("/ui-fixtures");
  await page.getByRole("button", { name: "ダイアログを開く" }).click();
  // Measured once the sheet has slid in (DESIGN.md Motion).
  const sheet = await settledBox(page.getByRole("dialog"));
  expect(sheet!.y + sheet!.height).toBeCloseTo(mobile.height, 0);
  expect(sheet!.width).toBeCloseTo(mobile.width, 0);
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("button", { name: "ダイアログを開く" }).click();
  const dialog = await settledBox(page.getByRole("dialog"));
  expect(dialog!.width).toBeLessThanOrEqual(560);
  expect(Math.abs(dialog!.x + dialog!.width / 2 - 640)).toBeLessThan(2);
});

/** Tabs through the page and returns, for each focused control, whether a focus outline is drawn. */
async function tabAndCollectOutlines(page: import("@playwright/test").Page, steps: number) {
  const seen: Array<{ label: string; outline: string }> = [];
  for (let i = 0; i < steps; i++) {
    await page.keyboard.press("Tab");
    const info = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const style = getComputedStyle(el);
      const type = el.tagName === "INPUT" ? `[type=${el.getAttribute("type")}]` : "";
      const label = `${el.tagName.toLowerCase()}${type}${el.getAttribute("role") ? `[${el.getAttribute("role")}]` : ""} ${el.getAttribute("aria-label") ?? el.textContent?.trim() ?? ""}`;
      return { label, outline: `${style.outlineStyle} ${style.outlineWidth}` };
    });
    if (info) seen.push(info);
  }
  return seen;
}

test("every kind of control shows a focus outline when reached with Tab", async ({ page }) => {
  await page.goto("/ui-fixtures");
  const seen = await tabAndCollectOutlines(page, 38);
  // UI-3's parts too: the back link, the checkbox and the floating create action; UI-5's list rows (a link, a button, a row action).
  const kinds = ["主ボタン", "副ボタン", "ゴースト", "削除", "input", "button[radio]", "a ←一覧へ戻る", "input[type=checkbox]", "a 作成する", "a 行のリンク", "button 行のボタン", "button 行の操作", "a エリアの記録", "a エリアの項目", "button +チップ"];
  // DESIGN-4: the chip and the checkbox chip (its input; the ring is drawn on the whole chip).
  expect(seen.filter((s) => s.label.startsWith("input[type=checkbox]"))).toHaveLength(2);
  for (const kind of kinds) expect(seen.some((s) => s.label.includes(kind)), `reached ${kind}`).toBe(true);
  // FIX-13: the shared select, plain and with an error (the disabled one is skipped by Tab).
  expect(seen.filter((s) => s.label.startsWith("select")).map((s) => s.label)).toEqual(["select グラムミリリットル", "select 選択してください朝食"]);
  for (const { label, outline } of seen) {
    expect(outline, label).not.toMatch(/^none|\b0px$/);
  }

  // Inside the dialog: its fields and buttons, including the close button.
  await page.getByRole("button", { name: "閉じない確認を開く" }).click();
  const inDialog = await tabAndCollectOutlines(page, 4);
  expect(inDialog.some((s) => s.label.includes("閉じる"))).toBe(true);
  expect(inDialog.some((s) => s.label.includes("破棄して閉じる"))).toBe(true);
  for (const { label, outline } of inDialog) {
    expect(outline, label).not.toMatch(/^none|\b0px$/);
  }
});
