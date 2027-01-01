import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { ownerToday, readDay } from "../meals/support";
import { signIn } from "../support/login";

/**
 * Spec 3.1-3 / 14-3 on a PC (1280px): the main forms are completed with the
 * keyboard alone — Tab / Shift+Tab to move, typing, Enter / Space to act, no
 * pointer and no programmatic fill. Each form's result is read back from the
 * API, so a step that only looked done fails.
 */

test.use({ viewport: { width: 1280, height: 900 } });

const MAX_TABS = 80;

/** Presses Tab (or Shift+Tab) until `target` has focus; fails when it is not reached. */
async function tabTo(page: Page, target: Locator, options: { backwards?: boolean } = {}) {
  for (let i = 0; i < MAX_TABS; i++) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
    await page.keyboard.press(options.backwards ? "Shift+Tab" : "Tab");
  }
  await expect(target, `not reached with ${MAX_TABS} ${options.backwards ? "Shift+Tab" : "Tab"} presses`).toBeFocused();
}

/** Starts keyboard travel from the top of the page (the skip link is the first stop). */
async function fromTop(page: Page) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Tab");
}

test("食事の記録: open the add dialog, search, choose a food, set the amount and record it — keyboard only", async ({ page }) => {
  await signIn(page.context());
  await page.goto("/meals");
  const today = await ownerToday(page);
  await expect(page.locator('.ml-meal[data-meal="lunch"]')).toBeVisible();

  await fromTop(page);
  const open = page.getByRole("button", { name: "昼食に追加" });
  await tabTo(page, open);
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "食品を追加" });
  await expect(dialog).toBeVisible();
  // Focus moved into the dialog; the search is reached from there.
  const search = dialog.getByLabel("食品を検索");
  await tabTo(page, search);
  await page.keyboard.type("ごはん");
  const candidate = dialog.getByRole("button", {
    name: "ごはん(精白米)を選ぶ",
  });
  await expect(candidate).toBeVisible();
  await tabTo(page, candidate);
  await page.keyboard.press("Enter");
  const amount = dialog.getByLabel("摂取量");
  await tabTo(page, amount);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("180");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);

  await expect(page.locator('.ml-meal[data-meal="lunch"] .ui-list-row')).toContainText("180 g");
  const day = await readDay(page, today);
  expect(day.meals.find((m) => m.meal === "lunch")!.entries.map((e) => e.quantity)).toEqual([180]);
});

test("セットの入力: start a session, add an exercise, record weight and reps — keyboard only", async ({ page }) => {
  await signIn(page.context());
  await page.goto("/workouts");
  await fromTop(page);
  await tabTo(page, page.getByRole("button", { name: "空のセッションを開始" }));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/workouts\/sessions\/[0-9a-f-]{36}$/);
  const id = page.url().split("/").at(-1)!;
  await expect(page.getByRole("heading", { name: "種目はまだありません" })).toBeVisible();

  await fromTop(page);
  await tabTo(page, page.locator(".ui-action-bar").getByRole("button", { name: "種目を追加" }));
  await page.keyboard.press("Enter");
  const picker = page.getByRole("dialog", { name: "種目を追加" });
  await expect(picker).toBeVisible();
  await tabTo(page, picker.getByLabel("種目を検索", { exact: true }));
  await page.keyboard.type("bench");
  const bench = picker.getByRole("button", {
    name: "Barbell Bench Press",
    exact: true,
  });
  await expect(bench).toBeVisible();
  await tabTo(page, bench);
  await page.keyboard.press("Enter");
  await expect(picker).toHaveCount(0);

  const card = page.getByRole("article", { name: "Barbell Bench Press" });
  await expect(card).toBeVisible();
  await tabTo(page, card.getByRole("button", { name: "Barbell Bench Pressにセットを追加" }));
  await page.keyboard.press("Enter");
  const weight = page.getByLabel("Barbell Bench Press セット1の重量");
  await tabTo(page, weight);
  await page.keyboard.type("62.5");
  await tabTo(page, page.getByLabel("Barbell Bench Press セット1の回数"));
  await page.keyboard.type("8");
  // Leaving the field (Tab) saves it.
  await page.keyboard.press("Tab");

  await expect
    .poll(async () => {
      const session = await (await page.request.get(`/api/v1/workout-sessions/${id}`)).json();
      return session.exercises.map((e: { sets: { weightKg: number | null; reps: number | null }[] }) => e.sets.map(({ weightKg, reps }) => ({ weightKg, reps })));
    })
    .toEqual([[{ weightKg: 62.5, reps: 8 }]]);

  // A second set with Space on the button, then the warm-up toggle.
  await tabTo(page, card.getByRole("button", { name: "Barbell Bench Pressにセットを追加" }), { backwards: true });
  await page.keyboard.press("Space");
  await tabTo(page, page.getByLabel("Barbell Bench Press セット2の重量"));
  await page.keyboard.type("40");
  await tabTo(
    page,
    page.getByRole("button", {
      name: "Barbell Bench Press セット2をウォームアップにする",
    }),
  );
  await page.keyboard.press("Space");
  await expect
    .poll(async () => {
      const session = await (await page.request.get(`/api/v1/workout-sessions/${id}`)).json();
      return session.exercises[0].sets.map((s: { kind: string; weightKg: number | null }) => [s.kind, s.weightKg]);
    })
    .toEqual([
      ["working", 62.5],
      ["warmup", 40],
    ]);
});

test("体組成の入力: weight and body fat recorded with Tab, typing and Enter — keyboard only", async ({ page }) => {
  await signIn(page.context());
  await page.goto("/progress/body");
  const form = page.getByTestId("body-record-form");
  await expect(form).toBeVisible();
  const today = (await (await page.request.get("/api/v1/body-records")).json()).today as string;

  await fromTop(page);
  await tabTo(page, form.getByLabel("体重"));
  await page.keyboard.type("70.3");
  await tabTo(page, form.getByLabel("体脂肪率(任意)"));
  await page.keyboard.type("18.2");
  await page.keyboard.press("Enter");
  await expect(form.getByRole("status")).toContainText("保存しました");

  // Re-entry asks first; the confirmation is answered with the keyboard too.
  await tabTo(page, form.getByLabel("体重"), { backwards: true });
  await page.keyboard.type("69.9");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: /の記録を上書きしますか/ });
  await expect(dialog).toBeVisible();
  await tabTo(page, dialog.getByRole("button", { name: "上書きする" }));
  await page.keyboard.press("Enter");
  await expect(form.getByRole("status")).toContainText("保存しました");

  const record = await (await page.request.get(`/api/v1/body-records/${today}`)).json();
  expect(record).toMatchObject({ weightKg: 69.9, version: 2 });
});

test("栄養目標の設定: the kcal and the three percentages typed, then saved from the button with Enter — keyboard only", async ({ page }) => {
  await signIn(page.context());
  await page.goto("/meals/targets");
  const form = page.getByRole("form", { name: "栄養目標" });
  await expect(form).toBeVisible();

  await fromTop(page);
  for (const [label, value] of [
    ["カロリー", "2150"],
    ["たんぱく質", "25"],
    ["脂質", "25"],
    ["炭水化物", "50"],
  ] as const) {
    await tabTo(page, form.getByLabel(label));
    // The percent inputs start at P 20 / F 25 / C 55: replace, do not append.
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type(value);
  }
  await tabTo(page, form.getByRole("button", { name: "目標を保存" }));
  await page.keyboard.press("Enter");
  await expect(page.getByRole("list", { name: "栄養目標の履歴" }).getByRole("listitem").first()).toContainText("2,150 kcal・P 134 g・F 60 g・C 269 g");

  const response = await page.request.get("/api/v1/nutrition-targets");
  expect(await response.json()).toMatchObject({
    target: { calories: 2150, proteinG: 134, fatG: 60, carbG: 269, proteinPct: 25, fatPct: 25, carbPct: 50 },
  });
});
