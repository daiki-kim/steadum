import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";
import { addDays, headers, insertTargetSet, insertWeight, ownerToday, setProfile, summary, total } from "./support";

/**
 * The nutrition targets screen (B-022, spec 7.6, 17.2; DESIGN-7: kcal and a
 * P/F/C split in whole percents, grams derived) and the target shown on the
 * meals day screen, against the production build.
 */

const form = (page: Page) => page.getByRole("form", { name: "栄養目標" });
const history = (page: Page) => page.getByRole("list", { name: "栄養目標の履歴" });
const grams = (page: Page, key: "proteinG" | "fatG" | "carbG") => form(page).getByTestId(`grams-${key}`);
const totalLine = (page: Page) => form(page).getByTestId("pfc-total");
const totalError = (page: Page) => form(page).getByTestId("pfc-total-error");
/** The save state (the grams are `<output>`s, which are status regions too). */
const saveStatus = (page: Page) => form(page).locator('[role="status"][data-state]').first();
const save = (page: Page) => form(page).getByRole("button", { name: "目標を保存" });

async function fillSplit(page: Page, values: { calories?: string; protein?: string; fat?: string; carb?: string }) {
  if (values.calories !== undefined) await form(page).getByLabel("カロリー").fill(values.calories);
  if (values.protein !== undefined) await form(page).getByLabel("たんぱく質").fill(values.protein);
  if (values.fat !== undefined) await form(page).getByLabel("脂質").fill(values.fat);
  if (values.carb !== undefined) await form(page).getByLabel("炭水化物").fill(values.carb);
}

/** Counts the target saves the page sends (a refused split must send none). */
function countPosts(page: Page) {
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/nutrition-targets") posts.push(request.postData() ?? "");
  });
  return posts;
}

/** The owner's today minus `years` (02-29 → 02-28, so the birthday is still reached today). */
const yearsBefore = (today: string, years: number) => {
  const [y, m, d] = today.split("-");
  return `${Number(y) - years}-${m}-${m === "02" && d === "29" ? "28" : d}`;
};

test.describe("nutrition targets", () => {
  test("a new target: empty kcal, P 20 / F 25 / C 55, grams derived on every key; a save starts today and shows kcal and grams as stored", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    await page.getByRole("navigation", { name: "食事のセクション" }).getByRole("link", { name: "目標" }).click();
    await expect(page).toHaveURL(/\/meals\/targets$/);
    await expect(page.getByRole("heading", { level: 1, name: "栄養目標" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "設定した目標はまだありません" })).toBeVisible();
    await expect(form(page).getByTestId("current-target")).toHaveText("現在の目標: 未設定");
    const today = await ownerToday(page);
    await expect(form(page)).toContainText("今日(");

    // No gram input anywhere: the kcal and three percents are the only inputs; the grams are outputs.
    await expect(form(page).locator("input")).toHaveCount(4);
    await expect(form(page).locator("output")).toHaveCount(3);
    await expect(form(page).getByRole("group", { name: "PFC の割合(カロリー比)" })).toBeVisible();
    await expect(form(page).getByLabel("カロリー")).toHaveValue("");
    await expect(form(page).getByLabel("たんぱく質")).toHaveValue("20");
    await expect(form(page).getByLabel("脂質")).toHaveValue("25");
    await expect(form(page).getByLabel("炭水化物")).toHaveValue("55");
    for (const key of ["proteinG", "fatG", "carbG"] as const) await expect(grams(page, key)).toHaveText("— g");
    await expect(totalLine(page)).toHaveText("✓ 合計 100 %");
    await expect(totalLine(page)).toBeVisible();

    // The grams follow each key (no save, no blur).
    await form(page).getByLabel("カロリー").pressSequentially("2000");
    await expect(grams(page, "proteinG")).toHaveText("100 g");
    await expect(grams(page, "fatG")).toHaveText("56 g");
    await expect(grams(page, "carbG")).toHaveText("275 g");
    // 1,800 kcal × 27 % ÷ 4 = 121.5 → 122 (half up), the same rule the server stores.
    await fillSplit(page, { calories: "1800", protein: "27", carb: "48" });
    await expect(grams(page, "proteinG")).toHaveText("122 g");
    await expect(grams(page, "fatG")).toHaveText("50 g");
    await expect(grams(page, "carbG")).toHaveText("216 g");
    await expect(grams(page, "proteinG")).toBeVisible();

    await fillSplit(page, { calories: "2000", protein: "20", carb: "55" });
    await save(page).click();
    await expect(saveStatus(page)).toHaveAttribute("data-state", "saved");
    const first = history(page).getByRole("listitem").first();
    await expect(first).toContainText("現在有効");
    await expect(first).toContainText("2,000 kcal・P 100 g・F 56 g・C 275 g");
    await expect(first.getByTestId("target-split")).toHaveText("P 20 %・F 25 %・C 55 %");
    await expect(first.locator("time")).toHaveAttribute("datetime", today);
    const current = form(page).getByTestId("current-target");
    await expect(current).toHaveText("現在の目標: 2,000 kcal・P 100 g・F 56 g・C 275 g");
    await expect(form(page).getByTestId("target-split")).toHaveText("P 20 %・F 25 %・C 55 %");
    await page.reload();
    await expect(current).toHaveText("現在の目標: 2,000 kcal・P 100 g・F 56 g・C 275 g");
    await expect(form(page).getByLabel("カロリー")).toHaveValue("2000");
    await expect(form(page).getByLabel("脂質")).toHaveValue("25");

    // Saved again the same day: today's set is replaced (one current set), using the version just returned.
    await form(page).getByLabel("カロリー").fill("2100");
    await save(page).click();
    await expect(history(page).getByRole("listitem")).toHaveCount(1);
    await expect(history(page).getByRole("listitem").first()).toContainText("2,100 kcal・P 105 g・F 58 g・C 289 g");
    await expect(current).toHaveText("現在の目標: 2,100 kcal・P 105 g・F 58 g・C 289 g");

    await page.goto("/meals");
    await expect(total(page, "calories")).toContainText("目標 2,100 kcal");
    await expect(total(page, "proteinG")).toContainText("目標 105 g");
    await expect(total(page, "fatG")).toContainText("目標 58 g");
  });

  test("a total other than 100 is neutral while typing and refused on save before anything is sent (99 and 101)", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/targets");
    const posts = countPosts(page);
    await fillSplit(page, { calories: "2000", carb: "50" });
    await expect(totalLine(page)).toHaveText("合計 95 %あと 5 %");
    await expect(totalLine(page)).toBeVisible();
    await expect(totalError(page)).toBeEmpty();
    // Typing an unfinished sum is not an error yet.
    for (const label of ["たんぱく質", "脂質", "炭水化物"]) await expect(form(page).getByLabel(label)).not.toHaveAttribute("aria-invalid", "true");
    await expect(form(page).getByLabel("たんぱく質")).toHaveAttribute("aria-describedby", /\S/);

    for (const [carb, sum, diff] of [["54", "99", "あと 1 %"], ["56", "101", "1 % 多い"]] as const) {
      await fillSplit(page, { carb });
      await expect(totalLine(page)).toHaveText(`合計 ${sum} %${diff}`);
      await expect(save(page)).toBeEnabled();
      await save(page).click();
      await expect(totalError(page)).toHaveText(`! 合計を 100 % にしてください(いま ${sum} %)`);
      await expect(totalError(page)).toHaveAttribute("role", "alert");
      await expect(totalError(page)).toBeVisible();
      await expect(totalLine(page)).toBeHidden();
      for (const label of ["たんぱく質", "脂質", "炭水化物"]) await expect(form(page).getByLabel(label)).toHaveAttribute("aria-invalid", "true");
      await expect(form(page).getByLabel("カロリー")).not.toHaveAttribute("aria-invalid", "true");
      await expect(form(page).getByLabel("たんぱく質")).toBeFocused();
      await expect(saveStatus(page)).toContainText("入力内容を確認してください");
      // Only the error describes the inputs while the total is refused (the neutral line is hidden).
      const describedBy = (await form(page).getByLabel("たんぱく質").getAttribute("aria-describedby"))!.split(" ");
      expect(describedBy).toContain((await totalError(page).getAttribute("id"))!);
      expect(describedBy).not.toContain((await totalLine(page).getAttribute("id"))!);
      await expect(save(page)).toBeEnabled();
      // The draft is kept.
      await expect(form(page).getByLabel("炭水化物")).toHaveValue(carb);
    }
    expect(posts).toEqual([]);

    // Correcting a share clears the refusal at once; 100 saves.
    await fillSplit(page, { carb: "55" });
    await expect(totalError(page)).toBeEmpty();
    await expect(totalLine(page)).toHaveText("✓ 合計 100 %");
    await save(page).click();
    await expect(history(page).getByRole("listitem")).toHaveCount(1);
    expect(posts.map((body) => JSON.parse(body))).toEqual([{ calories: 2000, proteinPct: 20, fatPct: 25, carbPct: 55, version: null }]);
  });

  test("a share that is not a whole percent 0–100 is a field error next to it and is not sent", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/targets");
    const posts = countPosts(page);
    await save(page).click();
    await expect(form(page).getByText("値を入力してください。")).toHaveCount(1);
    await expect(form(page).getByLabel("カロリー")).toBeFocused();

    await fillSplit(page, { calories: "2000", protein: "20.5", fat: "101" });
    await expect(grams(page, "proteinG")).toHaveText("— g");
    // Before the save the invalid shares count as 0 and the line is neutral.
    await expect(totalLine(page)).toHaveText("合計 55 %あと 45 %");
    await save(page).click();
    await expect(form(page).getByText("0〜100 の整数で入力してください。")).toHaveCount(2);
    // With a row error shown, the difference is dropped (it would count the invalid shares as 0); the row errors stay.
    await expect(totalLine(page)).toHaveText("合計 55 %");
    await expect(form(page).getByTestId("pfc-total-diff")).toHaveCount(0);
    await expect(form(page).getByLabel("たんぱく質")).toBeFocused();
    // The total is not also refused while a share itself is invalid.
    await expect(totalError(page)).toBeEmpty();
    expect(posts).toEqual([]);
  });

  test("§17.2: after changing the target, a past day still shows the target in force then", async ({ page, context }) => {
    const { userId } = await signIn(context);
    await page.goto("/meals/targets");
    const today = await ownerToday(page);
    // A set saved before percentages existed (grams only).
    await insertTargetSet(userId, addDays(today, -10), { calories: 1800, proteinG: 120, fatG: 50, carbG: 210 });
    await page.reload();
    const old = history(page).getByRole("listitem").first();
    await expect(old).toContainText("1,800 kcal・P 120 g・F 50 g・C 210 g");
    await expect(old.getByTestId("target-split")).toHaveCount(0);
    await expect(form(page).getByTestId("current-target")).toHaveText("現在の目標: 1,800 kcal・P 120 g・F 50 g・C 210 g");
    // The editor starts from the energy shares of its grams (largest remainder): 27 / 25 / 48.
    await expect(form(page).getByLabel("カロリー")).toHaveValue("1800");
    await expect(form(page).getByLabel("たんぱく質")).toHaveValue("27");
    await expect(form(page).getByLabel("脂質")).toHaveValue("25");
    await expect(form(page).getByLabel("炭水化物")).toHaveValue("48");
    await expect(totalLine(page)).toHaveText("✓ 合計 100 %");

    await fillSplit(page, { calories: "2400", protein: "20", fat: "25", carb: "55" });
    await save(page).click();
    await expect(history(page).getByRole("listitem")).toHaveCount(2);
    await expect(history(page).getByRole("listitem").first()).toContainText("2,400 kcal・P 120 g・F 67 g・C 330 g");
    await expect(history(page).getByRole("listitem").first()).toContainText("現在有効");
    const older = history(page).getByRole("listitem").nth(1);
    await expect(older).not.toContainText("現在有効");
    await expect(older).toContainText("1,800 kcal・P 120 g・F 50 g・C 210 g");
    await expect(older.getByTestId("target-split")).toHaveCount(0);

    await page.goto(`/meals/${addDays(today, -3)}`);
    await expect(total(page, "calories")).toContainText("目標 1,800 kcal");
    await expect(total(page, "carbG")).toContainText("目標 210 g");
    await page.goto(`/meals/${today}`);
    await expect(total(page, "calories")).toContainText("目標 2,400 kcal");
    await expect(total(page, "carbG")).toContainText("目標 330 g");
    // Before any set: no target, and the way to set one.
    await page.goto(`/meals/${addDays(today, -20)}`);
    await expect(summary(page).getByRole("heading", { name: "この日の栄養目標はありません" })).toBeVisible();
    await expect(total(page, "calories").locator(".ml-macro__target")).toHaveCount(0);
  });

  test("the source line names the DRIs 2025 band for the age on the owner's today, and never marks a value", async ({ page, context }) => {
    const { userId } = await signIn(context);
    await page.goto("/meals/targets");
    const today = await ownerToday(page);
    const source = form(page).getByTestId("pfc-source");
    await expect(source).toHaveText("参考: 食事摂取基準(2025年版)49 歳以下 P 13〜20・F 20〜30・C 50〜65 %");
    await expect(source).toBeVisible();
    for (const [birthDate, text] of [
      [addDays(yearsBefore(today, 50), 1), "49 歳以下 P 13〜20"],
      [yearsBefore(today, 50), "50〜64 歳 P 14〜20"],
      [addDays(yearsBefore(today, 65), 1), "50〜64 歳 P 14〜20"],
      [yearsBefore(today, 65), "65 歳以上 P 15〜20"],
    ] as const) {
      await setProfile(userId, { birthDate });
      await page.reload();
      await expect(source).toContainText(text);
    }
    // A share outside every band (P 40) changes nothing but the grams: no mark, no color, no message.
    const before = await source.evaluate((el) => [el.textContent, getComputedStyle(el).color]);
    await fillSplit(page, { calories: "2000", protein: "40", carb: "35" });
    await expect(totalLine(page)).toHaveText("✓ 合計 100 %");
    expect(await source.evaluate((el) => [el.textContent, getComputedStyle(el).color])).toEqual(before);
    for (const label of ["たんぱく質", "脂質", "炭水化物"]) await expect(form(page).getByLabel(label)).not.toHaveAttribute("aria-invalid", "true");
  });

  test("§10: a new user whose BMR and TDEE are computed still starts at an empty kcal (TDEE is never the default)", async ({ page, context }) => {
    const { userId } = await signIn(context);
    await page.goto("/meals/targets");
    const today = await ownerToday(page);
    await setProfile(userId, { birthDate: yearsBefore(today, 30), heightCm: 170, bmrSex: "male", activityFactor: 1.55 });
    await insertWeight(userId, today, 70);
    // The settings screen shows a TDEE for this profile …
    await page.goto("/settings/metabolism");
    await expect(page.getByText(/TDEE/).first()).toBeVisible();
    await expect(page.getByText(/2,?5\d\d\s*kcal/).first()).toBeVisible();
    // … and the editor does not take it.
    await page.goto("/meals/targets");
    await expect(form(page).getByLabel("カロリー")).toHaveValue("");
    await expect(form(page)).not.toContainText("TDEE");
    for (const key of ["proteinG", "fatG", "carbG"] as const) await expect(grams(page, key)).toHaveText("— g");
  });

  test("a save conflicting with one made elsewhere today offers both; keeping mine saves it", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/targets");
    await fillSplit(page, { calories: "2000" });
    await save(page).click();
    await expect(history(page).getByRole("listitem")).toHaveCount(1);

    const elsewhere = await page.request.post("/api/v1/nutrition-targets", { headers: headers(), data: { calories: 2500, proteinPct: 20, fatPct: 25, carbPct: 55, version: 1 } });
    expect(elsewhere.status()).toBe(200);

    await fillSplit(page, { calories: "1900", protein: "30", carb: "45" });
    await save(page).click();
    const conflict = form(page).getByRole("group", { name: /栄養目標はほかの操作で更新されました/ });
    await expect(conflict).toContainText("2,500 kcal・P 125 g・F 69 g・C 344 g");
    await expect(conflict).toContainText("1,900 kcal・P 143 g・F 53 g・C 214 g");
    await conflict.getByRole("button", { name: "自分の入力で上書き" }).click();
    await expect(conflict).toHaveCount(0);
    await expect(history(page).getByRole("listitem").first()).toContainText("1,900 kcal・P 143 g・F 53 g・C 214 g");
    await expect(history(page).getByRole("listitem").first().getByTestId("target-split")).toHaveText("P 30 %・F 25 %・C 45 %");
  });

  test("a failed save keeps the input and the retry saves it once", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/targets");
    await page.route("**/api/v1/nutrition-targets", (route) => (route.request().method() === "POST" ? route.abort("internetdisconnected") : route.continue()));
    await fillSplit(page, { calories: "2000", protein: "25", carb: "50" });
    await save(page).click();
    const status = saveStatus(page);
    await expect(status).toHaveAttribute("data-state", "networkError");
    await expect(form(page).getByLabel("カロリー")).toHaveValue("2000");
    await expect(form(page).getByLabel("たんぱく質")).toHaveValue("25");
    await page.unrouteAll();
    await status.getByRole("button", { name: "栄養目標を再試行" }).click();
    await expect(history(page).getByRole("listitem")).toHaveCount(1);
    await expect(history(page).getByRole("listitem").first()).toContainText("2,000 kcal・P 125 g・F 56 g・C 250 g");
  });
});

test.describe("nutrition targets layout (DESIGN-7)", () => {
  for (const width of [320, 344, 360, 390, 1280] as const) {
    for (const locale of ["ja", "en"] as const) {
      test(`${locale} at ${width}px: no sideways scroll, 44px inputs, the grams at the row end`, async ({ page, context }) => {
        const { userId } = await signIn(context);
        await setProfile(userId, { locale });
        await page.setViewportSize({ width, height: 844 });
        await page.goto("/meals/targets");
        const targets = page.getByRole("form", { name: locale === "ja" ? "栄養目標" : "Nutrition targets" });
        await targets.getByLabel(locale === "ja" ? "カロリー" : "Calories").fill("2000");
        await targets.getByLabel(locale === "ja" ? "炭水化物" : "Carbohydrate").fill("60");
        await targets.getByRole("button", { name: locale === "ja" ? "目標を保存" : "Save targets" }).click();
        const error = targets.getByTestId("pfc-total-error");
        await expect(error).toHaveText(locale === "ja" ? "! 合計を 100 % にしてください(いま 105 %)" : "! Make the total 100 % (now 105 %)");
        await expect(error).toBeVisible();
        await expect(targets.getByTestId("grams-carbG")).toHaveText("300 g");

        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
        const card = targets.locator("xpath=ancestor::section[1]");
        expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        for (const input of await targets.locator("input").all()) {
          const box = (await input.boundingBox())!;
          expect(box.height).toBeGreaterThanOrEqual(44);
        }
        // The kcal control is at most 14rem (224px) with its unit; each percent input still holds "100" (7.5rem with its unit).
        const kcal = (await targets.locator(".ml-target-kcal .ui-field__control").boundingBox())!;
        expect(kcal.width).toBeLessThanOrEqual(224.5);
        for (const input of await targets.locator(".ml-pfc input").all()) {
          expect((await input.boundingBox())!.width).toBeGreaterThanOrEqual(64);
          expect(await input.evaluate((el: HTMLInputElement) => el.scrollWidth <= el.clientWidth)).toBe(true);
        }
        // Each row's grams end at the row's right edge, right of its input.
        for (const key of ["proteinG", "fatG", "carbG"] as const) {
          const output = targets.getByTestId(`grams-${key}`);
          const row = output.locator("xpath=..");
          const [o, r, i] = [(await output.boundingBox())!, (await row.boundingBox())!, (await row.locator("input").boundingBox())!];
          expect(Math.abs(o.x + o.width - (r.x + r.width))).toBeLessThanOrEqual(1);
          expect(o.x).toBeGreaterThanOrEqual(i.x + i.width);
        }      });
    }
  }
});
