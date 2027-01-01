import { randomUUID } from "node:crypto";

import type { Locator, Page, Request } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * FOOD-17 (DESIGN-8 3.3): a new own food can be typed from a label printed per
 * serving. The form sends the values as printed with `basis`, the server
 * stores them per 100, and the basis becomes the first conversion candidate
 * unless removed. Production build, real session and database.
 */

type Food = { id: string; name: string; baseUnit: string; calories: number; proteinG: number; fatG: number; carbG: number; saltG: number | null; servings: { kind: string; label: string; quantity: number }[] };

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

const newForm = (page: Page) => page.getByRole("form", { name: "新しい食品" });
const basisCandidate = (form: Locator) => form.locator(".fd-draft-servings > .fd-draft-serving--basis");

async function readFood(page: Page, id: string): Promise<Food> {
  const response = await page.request.get(`/api/v1/foods/${id}`);
  expect(response.status()).toBe(200);
  return response.json();
}

/** Every POST /api/v1/foods the page sends, with its JSON body. */
function recordCreates(page: Page): Record<string, unknown>[] {
  const bodies: Record<string, unknown>[] = [];
  page.on("request", (request: Request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/foods") bodies.push(request.postDataJSON() as Record<string, unknown>);
  });
  return bodies;
}

/** The chip label of the DESIGN-8 mock, as printed per 1 bag of 60 g. */
async function fillChips(form: Locator) {
  await form.getByLabel("名称").fill("ポテトチップス うすしお");
  await form.getByLabel("カロリー", { exact: true }).fill("336");
  await form.getByLabel("たんぱく質", { exact: true }).fill("2.8");
  await form.getByLabel("脂質", { exact: true }).fill("21.6");
  await form.getByLabel("炭水化物", { exact: true }).fill("32.4");
  await form.getByLabel("塩分(任意)", { exact: true }).fill("0.3");
}

async function openNew(page: Page) {
  await page.goto("/meals/foods/new");
  const form = newForm(page);
  await expect(form.getByLabel("名称")).toBeVisible();
  return form;
}

for (const width of [390, 1280]) {
  test.describe(`per-serving entry at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("336 kcal per 60 g is saved as 560 per 100 g, and the bag becomes the first candidate", async ({ page, context }) => {
      await signIn(context);
      const form = await openNew(page);
      const creates = recordCreates(page);
      const basis = form.getByRole("radiogroup", { name: "表示の基準" });
      await expect(basis.getByRole("radio", { name: "100g あたり" })).toHaveAttribute("aria-checked", "true");
      await basis.getByRole("radio", { name: "1食分・1袋あたり" }).click();
      // The usual name is filled in; the amount is the user's.
      await expect(form.getByLabel("呼び名")).toHaveValue("1食分");
      await form.getByLabel("呼び名").fill("1袋");
      await form.getByLabel("その量").fill("60");
      await fillChips(form);

      await expect(form.getByRole("group", { name: "栄養値(1袋 60 g あたり)" })).toBeVisible();
      await expect(form.getByText("保存時に 100g あたりへ換算します(560 kcal)")).toBeVisible();
      const candidate = basisCandidate(form);
      await expect(candidate).toBeVisible();
      await expect(candidate.locator(".fd-basis-candidate")).toHaveText("1袋 60 g");
      await expect(candidate).toContainText("表示の基準から");
      // Listed first, before the rows the user adds.
      await form.getByRole("button", { name: "候補を追加" }).click();
      await expect(form.locator(".fd-draft-servings > li").first()).toHaveClass(/fd-draft-serving--basis/);
      const row = form.getByRole("group", { name: "換算候補 1", exact: true });
      await row.getByLabel("表示名").fill("1箱");
      await row.getByLabel("量", { exact: true }).fill("180");

      // Name and amount side by side at this width (the form is wider than 19rem).
      const [label, quantity] = [await form.getByLabel("呼び名").boundingBox(), await form.getByLabel("その量").boundingBox()];
      expect(Math.abs(label!.y - quantity!.y)).toBeLessThan(2);
      expect(label!.x).toBeLessThan(quantity!.x);

      await form.getByRole("button", { name: "作成する" }).click();
      await expect(page).toHaveURL(/\/meals\/foods\/[0-9a-f-]{36}$/);
      expect(creates).toHaveLength(1);
      // The label's numbers are sent as printed; the server converts.
      expect(creates[0]).toMatchObject({ calories: 336, proteinG: 2.8, basis: { label: "1袋", quantity: 60, asServing: true } });
      const id = page.url().split("/").pop()!;
      const saved = await readFood(page, id);
      expect(saved).toMatchObject({ calories: 560, proteinG: 4.667, fatG: 36, carbG: 54, saltG: 0.5 });
      expect(saved.servings).toMatchObject([
        { kind: "serving", label: "1袋", quantity: 60 },
        { label: "1箱", quantity: 180 },
      ]);
    });
  });
}

test.describe("per-serving entry, checks before sending (390px)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("a missing amount is the amount's error: focus moves to it, the button stays enabled and nothing is sent", async ({ page, context }) => {
    await signIn(context);
    const form = await openNew(page);
    const creates = recordCreates(page);
    await form.getByRole("radio", { name: "1食分・1袋あたり" }).click();
    await form.getByLabel("呼び名").fill("1袋");
    await fillChips(form);
    // Without an amount the heading names only the serving and there is no conversion line.
    await expect(form.getByRole("group", { name: "栄養値(1袋あたり)" })).toBeVisible();
    await expect(form.getByText(/保存時に/)).toHaveCount(0);
    await expect(basisCandidate(form)).toHaveCount(0);

    const create = form.getByRole("button", { name: "作成する" });
    await expect(create).toBeEnabled();
    await create.click();
    const amount = form.getByLabel("その量");
    await expect(amount).toBeFocused();
    await expect(amount).toHaveAttribute("aria-invalid", "true");
    await expect(form.getByText("量を入力してください。")).toBeVisible();
    await expect(create).toBeEnabled();
    expect(creates).toHaveLength(0);

    // Typing the amount clears the error and saves.
    await amount.fill("60");
    await create.click();
    await expect(page).toHaveURL(/\/meals\/foods\/[0-9a-f-]{36}$/);
    expect(creates).toHaveLength(1);
  });

  test("a value past the bound once converted is refused on that field before sending", async ({ page, context }) => {
    await signIn(context);
    const form = await openNew(page);
    const creates = recordCreates(page);
    await form.getByRole("radio", { name: "1食分・1袋あたり" }).click();
    await form.getByLabel("その量").fill("60");
    await fillChips(form);
    // 700 kcal per 60 g is 1166.67 per 100 g (> 1000); 700 alone is below the per-100 bound.
    await form.getByLabel("カロリー", { exact: true }).fill("700");
    await form.getByRole("button", { name: "作成する" }).click();
    const calories = form.getByLabel("カロリー", { exact: true });
    await expect(calories).toBeFocused();
    await expect(form.getByText("換算すると上限を超えます。")).toBeVisible();
    await expect(form.getByText("換算すると上限を超えます。")).toHaveCount(1);
    expect(creates).toHaveLength(0);
  });

  test("the API's 422 on a converted nutrient shows the same copy under that field", async ({ page, context }) => {
    await signIn(context);
    const form = await openNew(page);
    await page.route("**/api/v1/foods", (route) =>
      route.request().method() === "POST"
        ? route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({ error: { code: "validation_failed", message: "The request has invalid fields.", fields: { fatG: "Must be at most 100 per 100g once converted." } } }) })
        : route.continue(),
    );
    await form.getByRole("radio", { name: "1食分・1袋あたり" }).click();
    await form.getByLabel("その量").fill("60");
    await fillChips(form);
    await form.getByRole("button", { name: "作成する" }).click();
    const fat = form.getByLabel("脂質", { exact: true });
    await expect(fat).toHaveAttribute("aria-invalid", "true");
    await expect(fat).toHaveAccessibleDescription(/換算すると上限を超えます。/);
    await expect(form.getByText("換算すると上限を超えます。")).toBeVisible();
  });

  test("the basis can be removed from the candidates before saving; focus goes to the add button and the food has no candidate", async ({ page, context }) => {
    await signIn(context);
    const form = await openNew(page);
    await form.getByRole("radio", { name: "1食分・1袋あたり" }).click();
    await form.getByLabel("呼び名").fill("1袋");
    await form.getByLabel("その量").fill("60");
    await fillChips(form);
    await basisCandidate(form).getByRole("button", { name: "「1袋」を削除" }).click();
    await expect(basisCandidate(form)).toHaveCount(0);
    await expect(form.getByRole("button", { name: "候補を追加" })).toBeFocused();
    // The values are still converted.
    await expect(form.getByText("保存時に 100g あたりへ換算します(560 kcal)")).toBeVisible();
    await form.getByRole("button", { name: "作成する" }).click();
    await expect(page).toHaveURL(/\/meals\/foods\/[0-9a-f-]{36}$/);
    const saved = await readFood(page, page.url().split("/").pop()!);
    expect(saved).toMatchObject({ calories: 560, servings: [] });
  });

  test("12 candidates plus the basis is refused before sending: the limit is said in the list and focus goes to the basis' 削除", async ({ page, context }) => {
    await signIn(context);
    const form = await openNew(page);
    const creates = recordCreates(page);
    await fillChips(form);
    for (let index = 1; index <= 12; index += 1) {
      await form.getByRole("button", { name: "候補を追加" }).click();
      const row = form.getByRole("group", { name: `換算候補 ${index}`, exact: true });
      await row.getByLabel("表示名").fill(`${index}個`);
      await row.getByLabel("量", { exact: true }).fill(String(index * 10));
    }
    await form.getByRole("radio", { name: "1食分・1袋あたり" }).click();
    await form.getByLabel("呼び名").fill("1袋");
    await form.getByLabel("その量").fill("60");
    await form.getByRole("button", { name: "作成する" }).click();
    const remove = basisCandidate(form).getByRole("button", { name: "「1袋」を削除" });
    await expect(remove).toBeFocused();
    await expect(remove).toHaveAccessibleDescription("換算候補は 12 件までです。");
    await expect(form.getByText("換算候補は 12 件までです。")).toBeVisible();
    expect(creates).toHaveLength(0);

    await remove.click();
    await form.getByRole("button", { name: "作成する" }).click();
    await expect(page).toHaveURL(/\/meals\/foods\/[0-9a-f-]{36}$/);
    expect(creates).toHaveLength(1);
    expect(creates[0]).toMatchObject({ basis: { asServing: false } });
  });

  test("per 100 is the default and unchanged: no basis fields, no basis sent, values stored as typed", async ({ page, context }) => {
    await signIn(context);
    const form = await openNew(page);
    const creates = recordCreates(page);
    await expect(form.getByLabel("呼び名")).toHaveCount(0);
    await expect(form.getByLabel("その量")).toHaveCount(0);
    await fillChips(form);
    await expect(form.getByRole("group", { name: "栄養値(100g あたり)" })).toBeVisible();
    await expect(form.getByText(/保存時に/)).toHaveCount(0);
    await form.getByRole("button", { name: "作成する" }).click();
    await expect(page).toHaveURL(/\/meals\/foods\/[0-9a-f-]{36}$/);
    expect(creates[0]).not.toHaveProperty("basis");
    expect(await readFood(page, page.url().split("/").pop()!)).toMatchObject({ calories: 336, proteinG: 2.8, servings: [] });
  });

  test("an ml food reads per 100 ml and per serving or bottle, and is saved per 100 ml", async ({ page, context }) => {
    await signIn(context);
    const form = await openNew(page);
    await form.getByRole("radio", { name: "ミリリットル(ml)" }).click();
    const basis = form.getByRole("radiogroup", { name: "表示の基準" });
    await expect(basis.getByRole("radio")).toHaveText(["100ml あたり", "1食分・1本あたり"]);
    await basis.getByRole("radio", { name: "1食分・1本あたり" }).click();
    await form.getByLabel("呼び名").fill("1本");
    await form.getByLabel("その量").fill("500");
    await form.getByLabel("名称").fill("スポーツ飲料");
    await form.getByLabel("カロリー", { exact: true }).fill("105");
    await form.getByLabel("たんぱく質", { exact: true }).fill("0");
    await form.getByLabel("脂質", { exact: true }).fill("0");
    await form.getByLabel("炭水化物", { exact: true }).fill("26");
    await expect(form.getByRole("group", { name: "栄養値(1本 500 ml あたり)" })).toBeVisible();
    await expect(form.getByText("保存時に 100ml あたりへ換算します(21 kcal)")).toBeVisible();
    await expect(basisCandidate(form).locator(".fd-basis-candidate")).toHaveText("1本 500 ml");
    await form.getByRole("button", { name: "作成する" }).click();
    await expect(page).toHaveURL(/\/meals\/foods\/[0-9a-f-]{36}$/);
    expect(await readFood(page, page.url().split("/").pop()!)).toMatchObject({ baseUnit: "ml", calories: 21, carbG: 5.2, servings: [{ label: "1本", quantity: 500 }] });
  });

  test("the edit page stays per 100 (no basis control)", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const response = await page.request.post("/api/v1/foods", { headers: headers(), data: { name: "自家製", baseUnit: "g", calories: 100, proteinG: 1, fatG: 1, carbG: 1 } });
    const food = (await response.json()) as Food;
    await page.goto(`/meals/foods/${food.id}`);
    await expect(page.getByRole("form", { name: /^食品「/ }).getByLabel("名称")).toBeVisible();
    await expect(page.getByRole("radiogroup", { name: "表示の基準" })).toHaveCount(0);
  });
});

test.describe("per-serving entry in English", () => {
  for (const width of [320, 390, 1280]) {
    test(`reads per serving or pack / bottle and fits at ${width}px`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 900 });
      await signIn(context);
      const english = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version: 1, locale: "en" } });
      expect(english.status()).toBe(200);
      await page.goto("/meals/foods/new");
      const form = page.getByRole("form", { name: "New food" });
      const basis = form.getByRole("radiogroup", { name: "Values given per" });
      await expect(basis.getByRole("radio")).toHaveText(["Per 100 g", "Per serving or pack"]);
      await basis.getByRole("radio", { name: "Per serving or pack" }).click();
      await expect(form.getByLabel("Serving name")).toHaveValue("1 serving");
      await form.getByLabel("Serving name").fill("1 bag");
      await form.getByLabel("Amount", { exact: true }).fill("60");
      await form.getByLabel("Calories", { exact: true }).fill("336");
      await expect(form.getByRole("group", { name: "Nutrients per 1 bag (60 g)" })).toBeVisible();
      await expect(form.getByText("Saved converted to per 100 g (560 kcal)")).toBeVisible();
      await expect(basisCandidate(form)).toContainText("From “Values given per”");
      await expect(basisCandidate(form).getByRole("button", { name: "Delete “1 bag”" })).toBeVisible();
      await form.getByRole("button", { name: "Create" }).click();
      await expect(form.getByText("Enter a name.")).toBeVisible();

      // The longest labels (ml: "Per serving or bottle") fit their segments, and the page does not scroll sideways.
      for (const unit of ["Grams (g)", "Milliliters (ml)"]) {
        if (unit !== "Grams (g)") {
          await form.getByRole("radio", { name: unit }).click();
          await expect(basis.getByRole("radio")).toHaveText(["Per 100 ml", "Per serving or bottle"]);
        }
        for (const radio of await basis.getByRole("radio").all()) {
          expect(await radio.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
      // Side by side from 19rem of width, stacked below (DESIGN-8 §4).
      const name = (await form.getByLabel("Serving name").boundingBox())!;
      const amount = (await form.getByLabel("Amount", { exact: true }).boundingBox())!;
      if (width === 320) expect(amount.y).toBeGreaterThan(name.y + name.height);
      else expect(Math.abs(amount.y - name.y)).toBeLessThan(2);
    });
  }
});
