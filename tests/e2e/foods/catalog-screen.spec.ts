import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * The food catalog screens (B-020U, spec 7.1–7.3) against the production
 * build, a real session and this run's database: search, common foods
 * read-only with missing values as "No data", create / edit / archive /
 * restore of own foods and their conversion candidates through the save
 * queue, the save and read states, and both languages. Each test signs in as
 * its own user, so its foods are its own.
 */

type Serving = { id: string; kind: string; label: string; quantity: number };
type Food = {
  id: string;
  name: string;
  baseUnit: string;
  version: number;
  archived: boolean;
  calories: number | null;
  sugarG: number | null;
  fiberG: number | null;
  saltG: number | null;
  servings: Serving[];
};

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

async function createFood(page: Page, data: Record<string, unknown> = {}): Promise<Food> {
  const response = await page.request.post("/api/v1/foods", {
    headers: headers(),
    data: { name: "自家製グラノーラ", baseUnit: "g", calories: 450, proteinG: 10, fatG: 18, carbG: 62, ...data },
  });
  expect(response.status()).toBe(201);
  return response.json();
}

async function readFood(page: Page, id: string): Promise<Food> {
  const response = await page.request.get(`/api/v1/foods/${id}`);
  expect(response.status()).toBe(200);
  return response.json();
}

const list = (page: Page) => page.getByRole("list", { name: "食品一覧" });
const rows = (page: Page) => list(page).getByRole("listitem");
const search = (page: Page) => page.getByLabel("食品を検索", { exact: true });
/** The own-food edit form (its name follows the saved name). */
const editForm = (page: Page) => page.getByRole("form", { name: /^食品「/ });
const statusOf = (form: Locator) => form.getByRole("status").first();
const mainNav = (page: Page) => page.getByRole("navigation", { name: "メインナビゲーション" });
/** The text shown for nutrient `name` in a nutrient list. */
const nutrient = (scope: Locator, name: string) => scope.locator(".fd-nutrients__item").filter({ has: scope.page().getByRole("term").filter({ hasText: new RegExp(`^${name}$`) }) }).getByRole("definition");

async function expectTapTarget(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box, "rendered").not.toBeNull();
  expect(box!.height).toBeGreaterThanOrEqual(44);
}

test.describe("food catalog list", () => {
  test("is reached from Meals, stays in the Meals area, and searches both names with the text kept in the URL", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    await page.getByRole("navigation", { name: "食事のセクション" }).getByRole("link", { name: "食品" }).click();
    await expect(page).toHaveURL(/\/meals\/foods$/);
    await expect(page.getByRole("heading", { level: 1, name: "食品カタログ" })).toBeVisible();
    await expect(mainNav(page).getByRole("link", { name: "食事" })).toHaveAttribute("aria-current", "page");
    await expect(rows(page).first()).toBeVisible();

    // English name, any case: the exact name first, then the ones it starts (upland rice, FOOD-13).
    await search(page).fill("COOKED WHITE RICE");
    await expect(rows(page).nth(1)).toContainText("ごはん(陸稲・精白米)");
    const found = await rows(page).count();
    expect(found).toBeLessThan(10);
    await expect(rows(page).first()).toContainText("ごはん(精白米)");
    await expect(rows(page).first()).toContainText("100g あたり 156 kcal");
    // Only what sets a food apart is marked (FIX-32): a common food carries no 「共通」 badge.
    await expect(rows(page).first().locator(".ui-badge").first()).toBeVisible();
    await expect(rows(page).first().locator(".ui-badge").filter({ hasText: "共通" })).toHaveCount(0);
    await expect(page).toHaveURL(/\?q=COOKED\+WHITE\+RICE$/);

    await page.reload();
    await expect(search(page)).toHaveValue("COOKED WHITE RICE");
    await expect(rows(page)).toHaveCount(found);
    await expect(rows(page).first()).toContainText("ごはん(精白米)");

    // Nothing matches: the empty state says what to do next.
    await search(page).fill("存在しない食品xyz");
    await expect(page.getByRole("heading", { name: "条件に合う食品はありません" })).toBeVisible();
    // One next step (FIX-27): create the searched name, not a second 「食品を作成」 or a clear button.
    const empty = page.locator("#main .ui-empty");
    await expect(empty.getByRole("link", { name: "「存在しない食品xyz」を作成" })).toBeVisible();
    await expect(empty.getByRole("button")).toHaveCount(0);
    await search(page).fill("");
    await expect(search(page)).toHaveValue("");
    await expect(rows(page).first()).toBeVisible();

    await expectTapTarget(search(page));
    await expectTapTarget(page.getByLabel("アーカイブ済みも表示").locator(".."));
    await expectTapTarget(rows(page).first().getByRole("link"));

    // Keyboard focus on a row draws the outline ring.
    await page.getByLabel("アーカイブ済みも表示").focus();
    await page.keyboard.press("Tab");
    const firstRow = rows(page).first().getByRole("link");
    await expect(firstRow).toBeFocused();
    expect(await firstRow.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("solid");
  });

  test("shows loading, then unavailable with a retry that loads the list", async ({ page, context }) => {
    await signIn(context);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/v1/foods", async (route) => {
      await held;
      await route.abort("internetdisconnected");
    });
    await page.goto("/meals/foods");
    await expect(page.getByRole("status").filter({ hasText: "読み込み中" })).toBeVisible();
    release();
    const unavailable = page.getByRole("alert").filter({ hasText: "通信できなかったため、内容を表示できませんでした。" });
    await expect(unavailable).toBeVisible();

    await page.unrouteAll();
    await unavailable.getByRole("button", { name: "再試行" }).click();
    await expect(rows(page).first()).toBeVisible();
    await expect(unavailable).toHaveCount(0);
  });
});

test.describe("food details", () => {
  test("a common food is read-only and shows missing nutrients as データなし, not 0; an unknown id is not found", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/foods?q=サラダチキン");
    await rows(page).first().getByRole("link").click();
    await expect(page.getByRole("heading", { level: 1, name: "サラダチキン(プレーン)" })).toBeVisible();
    await expect(page.getByText("共通の食品は、自作にコピーすると編集できます。")).toBeVisible();
    await expect(page.getByText("Ready-to-eat chicken breast, plain")).toBeVisible();
    const main = page.getByRole("main");
    await expect(nutrient(main, "カロリー")).toHaveText("105 kcal");
    await expect(nutrient(main, "糖質")).toHaveText("データなし");
    await expect(nutrient(main, "食物繊維")).toHaveText("データなし");
    await expect(nutrient(main, "塩分")).toHaveText("1.2 g");
    await expect(page.getByRole("list", { name: "換算候補" })).toContainText("1袋");
    await expect(page.getByRole("textbox")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "アーカイブ", exact: true })).toHaveCount(0);

    await page.goto(`/meals/foods/${randomUUID()}`);
    await expect(page.getByRole("heading", { name: "食品が見つかりません" })).toBeVisible();
  });

  test("another user's food is the same not found", async ({ page, context, browser }) => {
    await signIn(context);
    await page.goto("/meals");
    const mine = await createFood(page);
    const other = await browser.newContext();
    await signIn(other);
    const otherPage = await other.newPage();
    await otherPage.goto(`/meals/foods/${mine.id}`);
    await expect(otherPage.getByRole("heading", { name: "食品が見つかりません" })).toBeVisible();
    await other.close();
  });
});

/** UI-2: only the optional nutrients carry a mark, the 「(任意)」 / " (optional)" label suffix. */
async function expectNutrientLabels(form: Locator, required: string[], optional: string[], suffix: (name: string) => string) {
  for (const name of required) {
    await expect(form.getByLabel(name, { exact: true })).toBeVisible();
    await expect(form.getByLabel(suffix(name), { exact: true })).toHaveCount(0);
  }
  for (const name of optional) {
    await expect(form.getByLabel(suffix(name), { exact: true })).toBeVisible();
    await expect(form.getByLabel(name, { exact: true })).toHaveCount(0);
  }
}

test.describe("own foods", () => {
  test("create: field errors, then a ml food with optional values left as no data and two candidates in the chosen order", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/foods");
    await page.getByRole("link", { name: "食品を作成" }).first().click();
    await expect(page).toHaveURL(/\/meals\/foods\/new$/);
    const form = page.getByRole("form", { name: "新しい食品" });
    await expectNutrientLabels(form, ["カロリー", "たんぱく質", "脂質", "炭水化物"], ["糖質", "食物繊維", "塩分"], (name) => `${name}(任意)`);

    // Nothing filled in: field errors next to each required input, nothing sent.
    await form.getByRole("button", { name: "作成する" }).click();
    await expect(statusOf(form)).toHaveAttribute("data-state", "validationError");
    await expect(form.getByText("名称を入力してください。")).toBeVisible();
    await expect(form.getByText("値を入力してください。")).toHaveCount(4);
    await expect(form.getByLabel("カロリー")).toHaveAttribute("aria-invalid", "true");
    // Focus moves to the first input with an error.
    await expect(form.getByLabel("名称")).toBeFocused();
    await expect(form.getByLabel("糖質")).not.toHaveAttribute("aria-invalid", "true");

    await form.getByLabel("名称").fill("自家製スムージー");
    await expect(statusOf(form)).toHaveAttribute("data-state", "editing");
    await form.getByRole("radio", { name: "ミリリットル(ml)" }).click();
    await form.getByLabel("カロリー").fill("62");
    await form.getByLabel("たんぱく質").fill("1.5");
    await form.getByLabel("脂質").fill("150");
    await form.getByLabel("炭水化物").fill("12.5");
    await form.getByLabel("塩分").fill("0.05");

    await form.getByRole("button", { name: "候補を追加" }).click();
    await form.getByRole("button", { name: "候補を追加" }).click();
    const servingRows = form.locator(".fd-draft-serving");
    await servingRows.nth(0).getByLabel("表示名").fill("コップ1杯");
    await servingRows.nth(0).getByLabel("量").fill("200");
    await servingRows.nth(1).getByLabel("種類").selectOption({ label: "内容量" });
    await servingRows.nth(1).getByLabel("表示名").fill("1本");
    await servingRows.nth(1).getByLabel("量").fill("500");
    await form.getByRole("button", { name: "「1本」を上へ" }).click();
    await expect(servingRows.nth(0).getByLabel("表示名")).toHaveValue("1本");

    // Hold the request to observe the saving state.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/v1/foods", async (route) => {
      if (route.request().method() === "POST") await held;
      await route.continue();
    });
    await form.getByRole("button", { name: "作成する" }).click();
    await expect(statusOf(form)).toHaveAttribute("data-state", "saving");
    release();

    await expect(page).toHaveURL(/\/meals\/foods\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { level: 1, name: "自家製スムージー" })).toBeVisible();
    await expect(page.getByRole("region", { name: "通知" })).toContainText("「自家製スムージー」を作成しました");
    const id = page.url().split("/").at(-1)!;
    const created = await readFood(page, id);
    expect(created).toMatchObject({ name: "自家製スムージー", baseUnit: "ml", calories: 62, sugarG: null, fiberG: null, saltG: 0.05 });
    expect(created.servings.map((serving) => [serving.kind, serving.label, serving.quantity])).toEqual([
      ["package", "1本", 500],
      ["serving", "コップ1杯", 200],
    ]);
    // The edit form shows the base unit as fixed and the empty optional values as no data.
    const edit = editForm(page);
    await expect(edit).toHaveAccessibleName("食品「自家製スムージー」");
    await expect(edit.getByText("ミリリットル(ml)")).toBeVisible();
    // Fixed, said once to screen readers rather than as a line on screen (UX-3).
    await expect(edit.locator(".fd-fixed-value")).toHaveAccessibleDescription("基準単位は作成後に変更できません。");
    await expect(edit.getByRole("radio")).toHaveCount(0);
    await expect(edit.getByLabel("糖質")).toHaveValue("");
    await expect(edit.getByLabel("糖質")).toHaveAttribute("placeholder", "データなし");

    await page.getByRole("link", { name: "食品カタログへ戻る" }).click();
    await search(page).fill("スムージー");
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toContainText("自作");
    await expect(rows(page).first()).toContainText("100ml あたり 62 kcal");
  });

  test("create: each candidate row is a group named by its number, and an unnamed row's buttons say which candidate they move (QA-3)", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/foods/new");
    const form = page.getByRole("form", { name: "新しい食品" });
    await form.getByRole("button", { name: "候補を追加" }).click();
    await form.getByRole("button", { name: "候補を追加" }).click();
    await expect(form.getByRole("group", { name: "換算候補 1", exact: true })).toBeVisible();
    const second = form.getByRole("group", { name: "換算候補 2", exact: true });
    await expect(second).toBeVisible();
    await expect(form.getByRole("group", { name: /候補を追加/ })).toHaveCount(0);
    // No label yet: the candidate's number.
    await expect(second.getByRole("button", { name: "候補 2 を上へ", exact: true })).toBeEnabled();
    await expect(second.getByRole("button", { name: "候補 2 を下へ", exact: true })).toBeDisabled();
    await expect(second.getByRole("button", { name: "候補 2 を削除", exact: true })).toBeVisible();
    await expect(form.getByRole("button", { name: /^「\d+」/ })).toHaveCount(0);
    // A label typed: the buttons use it, as on the edit screen.
    await second.getByLabel("表示名").fill("1本");
    await expect(second.getByRole("button", { name: "「1本」を上へ", exact: true })).toBeVisible();
    await second.getByRole("button", { name: "「1本」を上へ" }).click();
    await expect(form.getByRole("group", { name: "換算候補 1", exact: true }).getByLabel("表示名")).toHaveValue("1本");
    await expect(form.getByRole("group", { name: "換算候補 2", exact: true }).getByRole("button", { name: "候補 2 を上へ", exact: true })).toBeEnabled();
  });

  test("edit: a network failure keeps the input, the retry saves it once, and emptying an optional value clears it", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const mine = await createFood(page, { sugarG: 20 });
    await page.goto(`/meals/foods/${mine.id}`);
    const form = editForm(page);
    await expect(form.getByLabel("糖質")).toHaveValue("20");
    await expect(statusOf(form)).toHaveAttribute("data-state", "idle");
    await form.getByLabel("名称").fill("自家製グラノーラ(改)");
    await form.getByLabel("糖質").fill("");

    await page.route(`**/api/v1/foods/${mine.id}`, (route) => (route.request().method() === "PATCH" ? route.abort("internetdisconnected") : route.continue()));
    await form.getByRole("button", { name: "変更を保存" }).click();
    await expect(statusOf(form)).toHaveAttribute("data-state", "networkError");
    await expect(form.getByLabel("名称")).toHaveValue("自家製グラノーラ(改)");
    await expect(page.getByRole("region", { name: /未送信の変更が 1 件あります/ })).toBeVisible();
    expect((await readFood(page, mine.id)).version).toBe(1);

    await page.unrouteAll();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(`**/api/v1/foods/${mine.id}`, async (route) => {
      if (route.request().method() === "PATCH") await held;
      await route.continue();
    });
    await statusOf(form).getByRole("button", { name: /を再試行$/ }).click();
    await expect(statusOf(form)).toHaveAttribute("data-state", "retrying");
    release();
    await expect(statusOf(form)).toHaveAttribute("data-state", "saved");
    expect(await readFood(page, mine.id)).toMatchObject({ name: "自家製グラノーラ(改)", sugarG: null, version: 2 });
    await expect(page.getByRole("heading", { level: 1, name: "自家製グラノーラ(改)" })).toBeVisible();
  });

  test("edit: a value above the bound is refused next to its input; a change made elsewhere is a conflict, and keeping mine saves it", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const mine = await createFood(page);
    await page.goto(`/meals/foods/${mine.id}`);
    const form = editForm(page);
    await form.getByLabel("脂質").fill("101");
    await form.getByRole("button", { name: "変更を保存" }).click();
    await expect(form.getByText("100 以下で入力してください。")).toBeVisible();
    await expect(statusOf(form)).toHaveAttribute("data-state", "validationError");
    await form.getByLabel("脂質").fill("18");

    const other = await page.request.patch(`/api/v1/foods/${mine.id}`, { headers: headers(), data: { version: 1, name: "別端末の名前" } });
    expect(other.status()).toBe(200);
    await form.getByLabel("名称").fill("自分の名前");
    await form.getByRole("button", { name: "変更を保存" }).click();
    await expect(statusOf(form)).toHaveAttribute("data-state", "conflict");
    const conflict = form.getByRole("group", { name: /ほかの操作で更新されました/ });
    await expect(conflict).toContainText("別端末の名前");
    await expect(conflict).toContainText("自分の名前");
    await conflict.getByRole("button", { name: "自分の入力で上書き" }).click();
    await expect(statusOf(form)).toHaveAttribute("data-state", "saved");
    expect(await readFood(page, mine.id)).toMatchObject({ name: "自分の名前", version: 3 });
  });

  test("candidates: add with validation, move, delete after confirming (Escape cancels)", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const mine = await createFood(page, { servings: [{ kind: "serving", label: "1食分", quantity: 40 }] });
    await page.goto(`/meals/foods/${mine.id}`);
    const add = page.getByRole("form", { name: "換算候補の追加" });
    const candidates = page.getByRole("list", { name: "換算候補" });
    await expect(candidates.getByRole("listitem")).toHaveCount(1);

    await add.getByRole("button", { name: "換算候補を追加" }).click();
    await expect(add.getByText("表示名を入力してください。")).toBeVisible();
    await expect(add.getByText("値を入力してください。")).toBeVisible();
    await add.getByLabel("種類").selectOption({ label: "内容量" });
    await add.getByLabel("表示名").fill("1袋");
    await add.getByLabel("量").fill("300");
    await add.getByRole("button", { name: "換算候補を追加" }).click();
    await expect(candidates.getByRole("listitem")).toHaveCount(2);
    await expect(add.getByLabel("表示名")).toHaveValue("");
    await expect(candidates.getByRole("listitem").nth(1)).toContainText("300 g · 内容量");

    await page.getByRole("button", { name: "「1袋」を上へ" }).click();
    await expect(candidates.getByRole("listitem").first()).toContainText("1袋");
    expect((await readFood(page, mine.id)).servings.map((serving) => serving.label)).toEqual(["1袋", "1食分"]);
    await expect(page.getByRole("button", { name: "「1袋」を上へ" })).toBeDisabled();
    await expectTapTarget(page.getByRole("button", { name: "「1袋」を下へ" }));

    const remove = page.getByRole("button", { name: "「1食分」を削除" });
    await remove.click();
    const dialog = page.getByRole("dialog", { name: "「1食分」を削除しますか" });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(remove).toBeFocused();
    expect((await readFood(page, mine.id)).servings).toHaveLength(2);
    await remove.click();
    await dialog.getByRole("button", { name: "削除する" }).click();
    await expect(candidates.getByRole("listitem")).toHaveCount(1);
    expect((await readFood(page, mine.id)).servings.map((serving) => serving.label)).toEqual(["1袋"]);
  });

  test("candidates: a reorder over candidates changed elsewhere says so and shows the latest list", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const mine = await createFood(page, {
      servings: [
        { kind: "serving", label: "小", quantity: 20 },
        { kind: "serving", label: "大", quantity: 60 },
      ],
    });
    await page.goto(`/meals/foods/${mine.id}`);
    const candidates = page.getByRole("list", { name: "換算候補" });
    await expect(candidates.getByRole("listitem")).toHaveCount(2);
    const added = await page.request.post(`/api/v1/foods/${mine.id}/servings`, { headers: headers(), data: { kind: "package", label: "別端末", quantity: 100 } });
    expect(added.status()).toBe(201);

    await page.getByRole("button", { name: "「大」を上へ" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "並べ替えを保存できませんでした(最新の並びを読み込みました)。" })).toBeVisible();
    await expect(candidates.getByRole("listitem")).toHaveCount(3);
    expect((await readFood(page, mine.id)).servings.map((serving) => serving.label)).toEqual(["小", "大", "別端末"]);
  });

  test("archive asks first, hides it from the list, and restore brings it back", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const mine = await createFood(page, { name: "アーカイブ用シリアル" });
    await page.goto(`/meals/foods/${mine.id}`);
    const archiveButton = page.getByRole("button", { name: "アーカイブ", exact: true });
    await archiveButton.click();
    const dialog = page.getByRole("dialog", { name: "「アーカイブ用シリアル」をアーカイブしますか" });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(archiveButton).toBeFocused();
    expect((await readFood(page, mine.id)).archived).toBe(false);

    await archiveButton.click();
    await dialog.getByRole("button", { name: "アーカイブする" }).click();
    // The state is the badge under the name, the restore button and one short note (UI-4).
    await expect(page.locator(".ui-page__meta .ui-badge--archived")).toHaveText("アーカイブ済み");
    await expect(page.getByRole("button", { name: "アーカイブを解除" })).toBeVisible();
    expect((await readFood(page, mine.id)).archived).toBe(true);

    await page.goto("/meals/foods?q=アーカイブ用");
    await expect(page.getByRole("heading", { name: "条件に合う食品はありません" })).toBeVisible();
    await page.getByLabel("アーカイブ済みも表示").check();
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toContainText("アーカイブ済み");
    await expect(page).toHaveURL(/archived=1/);
    await rows(page).first().getByRole("link").click();

    await page.getByRole("button", { name: "アーカイブを解除" }).click();
    await expect(page.getByRole("button", { name: "アーカイブ", exact: true })).toBeVisible();
    expect((await readFood(page, mine.id)).archived).toBe(false);
  });
});

test.describe("refusals and offline changes", () => {
  test("archive after a change elsewhere is a conflict; using the latest clears it with nothing unsent, and archiving again works", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const mine = await createFood(page, { name: "競合シリアル" });
    await page.goto(`/meals/foods/${mine.id}`);
    await expect(page.getByRole("heading", { level: 1, name: "競合シリアル" })).toBeVisible();
    const renamed = await page.request.patch(`/api/v1/foods/${mine.id}`, { headers: headers(), data: { version: 1, name: "別端末で改名" } });
    expect(renamed.status()).toBe(200);

    await page.getByRole("button", { name: "アーカイブ", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "アーカイブする" }).click();
    const conflict = page.getByRole("group", { name: /食品のアーカイブはほかの操作で更新されました/ });
    await expect(conflict).toBeVisible();
    await expect(conflict).toContainText("アーカイブされていない");
    await expect(page.getByRole("region", { name: /未送信の変更が 1 件あります/ })).toBeVisible();
    await conflict.getByRole("button", { name: "最新の値を使う" }).click();
    await expect(conflict).toHaveCount(0);
    await expect(page.getByRole("region", { name: /未送信の変更/ })).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1, name: "別端末で改名" })).toBeVisible();
    expect((await readFood(page, mine.id)).archived).toBe(false);

    await page.getByRole("button", { name: "アーカイブ", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "アーカイブする" }).click();
    // The state is the badge under the name, the restore button and one short note (UI-4).
    await expect(page.locator(".ui-page__meta .ui-badge--archived")).toHaveText("アーカイブ済み");
    await expect(page.getByRole("button", { name: "アーカイブを解除" })).toBeVisible();
    expect(await readFood(page, mine.id)).toMatchObject({ archived: true, version: 3 });
  });

  test("deleting a candidate already deleted elsewhere is reported once at the top and the list is re-read", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const mine = await createFood(page, {
      servings: [
        { kind: "serving", label: "小", quantity: 20 },
        { kind: "serving", label: "大", quantity: 60 },
      ],
    });
    await page.goto(`/meals/foods/${mine.id}`);
    const candidates = page.getByRole("list", { name: "換算候補" });
    await expect(candidates.getByRole("listitem")).toHaveCount(2);
    const gone = mine.servings.find((serving) => serving.label === "小")!;
    const deleted = await page.request.delete(`/api/v1/foods/${mine.id}/servings/${gone.id}`, { headers: headers() });
    expect(deleted.status()).toBe(200);

    await page.getByRole("button", { name: "「小」を削除" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "削除する" }).click();
    const alert = page.getByRole("alert").filter({ hasText: "対象の記録が見つかりません" });
    await expect(alert).toHaveCount(1);
    await expect(candidates.getByRole("listitem")).toHaveCount(1);
    await expect(candidates).not.toContainText("小");
    await expect(page.getByRole("status").filter({ hasText: "通信できず" })).toHaveCount(0);
    await alert.getByRole("button", { name: "破棄" }).click();
    await expect(alert).toHaveCount(0);
  });

  test("offline: a candidate added while offline holds the move buttons until it is saved; after reconnecting both the add and the move are saved", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const mine = await createFood(page, {
      servings: [
        { kind: "serving", label: "小", quantity: 20 },
        { kind: "serving", label: "大", quantity: 60 },
      ],
    });
    await page.goto(`/meals/foods/${mine.id}`);
    const candidates = page.getByRole("list", { name: "換算候補" });
    await expect(candidates.getByRole("listitem")).toHaveCount(2);
    const add = page.getByRole("form", { name: "換算候補の追加" });

    await context.setOffline(true);
    await add.getByLabel("表示名").fill("1袋");
    await add.getByLabel("量").fill("300");
    await add.getByRole("button", { name: "換算候補を追加" }).click();
    await expect(statusOf(add)).toHaveAttribute("data-state", "networkError");
    await expect(page.getByText("換算候補の追加・削除の保存が終わるまで、並べ替えはできません。")).toBeVisible();
    await expect(page.getByRole("button", { name: "「大」を上へ" })).toBeDisabled();

    await context.setOffline(false);
    await expect(candidates.getByRole("listitem")).toHaveCount(3);
    await expect(page.getByRole("button", { name: "「1袋」を上へ" })).toBeEnabled();
    await page.getByRole("button", { name: "「1袋」を上へ" }).click();
    await expect(candidates.getByRole("listitem").nth(1)).toContainText("1袋");
    await expect.poll(async () => (await readFood(page, mine.id)).servings.map((serving) => serving.label)).toEqual(["小", "1袋", "大"]);
    await expect(page.getByRole("alert").filter({ hasText: "保存できませんでした" })).toHaveCount(0);
  });
});

test.describe("mobile (390px)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("create is within thumb reach above the bottom navigation, and the last row clears it", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/foods");
    await expect(rows(page).first()).toBeVisible();
    const create = page.getByRole("link", { name: "食品を作成" }).first();
    const box = (await create.boundingBox())!;
    expect(box.y + box.height).toBeGreaterThan(844 - 160);
    expect(box.y + box.height).toBeLessThanOrEqual(844);
    await expectTapTarget(create);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const last = (await rows(page).last().boundingBox())!;
    const after = (await create.boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(after.y);
  });

  test("the save button stays on screen at the bottom of the edit form; after a failed save the bar stays one row and a focused input is not hidden", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const mine = await createFood(page);
    await page.goto(`/meals/foods/${mine.id}`);
    const form = editForm(page);
    const save = form.getByRole("button", { name: "変更を保存" });
    await expect(form.getByLabel("名称")).toBeVisible();
    await expect(save).toBeInViewport();
    const bar = (await save.boundingBox())!;
    expect(bar.y + bar.height).toBeGreaterThan(844 - 200);

    await form.getByLabel("名称").fill("自家製グラノーラ(改)");
    await page.route(`**/api/v1/foods/${mine.id}`, (route) => (route.request().method() === "PATCH" ? route.abort("internetdisconnected") : route.continue()));
    await save.click();
    await expect(statusOf(form)).toHaveAttribute("data-state", "networkError");
    const sticky = form.locator(".ui-submit-bar");
    expect((await sticky.boundingBox())!.height).toBeLessThanOrEqual(80);
    await expect(sticky).toContainText("通信できず保存できませんでした");

    // Tab onto the last nutrient input: it is scrolled clear of the sticky bar.
    await form.getByLabel("食物繊維").focus();
    await page.keyboard.press("Tab");
    const salt = form.getByLabel("塩分");
    await expect(salt).toBeFocused();
    const saltBox = (await salt.boundingBox())!;
    const stickyBox = (await sticky.boundingBox())!;
    expect(saltBox.y + saltBox.height).toBeLessThanOrEqual(stickyBox.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});

test.describe("English", () => {
  test("the screens, names, units and no-data marks are translated", async ({ page, context }) => {
    await signIn(context);
    // The UI language comes from the profile.
    const english = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version: 1, locale: "en" } });
    expect(english.status()).toBe(200);
    await page.goto("/meals/foods");
    await expect(page.getByRole("heading", { level: 1, name: "Food catalog" })).toBeVisible();
    await page.getByLabel("Search foods", { exact: true }).fill("サラダチキン");
    const foods = page.getByRole("list", { name: "Foods" }).getByRole("listitem");
    await expect(foods).toHaveCount(1);
    await expect(foods.first()).toContainText("Ready-to-eat chicken breast, plain");
    await expect(foods.first()).toContainText("Per 100 g 105 kcal");
    await foods.first().getByRole("link").click();
    const main = page.getByRole("main");
    await expect(nutrient(main, "Sugar")).toHaveText("No data");
    await expect(page.getByRole("list", { name: "Conversions" })).toContainText("1 pack");

    await page.goto("/meals/foods/new");
    const form = page.getByRole("form", { name: "New food" });
    await expectNutrientLabels(form, ["Calories", "Protein", "Fat", "Carbohydrate"], ["Sugar", "Fiber", "Salt"], (name) => `${name} (optional)`);
    await form.getByRole("button", { name: "Create" }).click();
    await expect(form.getByText("Enter a name.")).toBeVisible();
    await expect(form.getByText("Enter a value.")).toHaveCount(4);
  });
});
