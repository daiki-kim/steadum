import { expect, test } from "../fixtures";
import { multiSentenceLines } from "../support/copy";
import { signIn } from "../support/login";
import { headers, logFood, ownerToday } from "./support";

/**
 * The meals area's words (UX-3, the copy rules in DESIGN.md): no line on
 * screen strings two or more sentences together. Checked in Japanese and
 * English (UX-4: the check is ../support/copy.ts) on every screen of the area
 * with data on it.
 */

test("the meals screens show no multi-sentence lines, in Japanese and English", async ({ page, context }) => {
  await signIn(context);
  const today = await ownerToday(page);
  await logFood(page, { name: "サラダチキン(プレーン)", localDate: today, meal: "breakfast", quantity: 110 });
  const food = await page.request.post("/api/v1/foods", {
    headers: headers(),
    data: { name: "文言確認シリアル", baseUnit: "g", calories: 380, proteinG: 9, fatG: 6, carbG: 70 },
  });
  expect(food.status()).toBe(201);
  const { id } = (await food.json()) as { id: string };

  for (const locale of ["ja", "en"] as const) {
    if (locale === "en") {
      const profile = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version: 1, locale: "en" } });
      expect(profile.ok(), await profile.text()).toBe(true);
    }
    for (const path of [`/meals/${today}`, "/meals/foods", "/meals/foods/new", `/meals/foods/${id}`, "/meals/menus", "/meals/menus/new", "/meals/targets"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.locator("#main .ui-loading")).toHaveCount(0);
      expect(await multiSentenceLines(page.locator("#main")), `${locale} ${path}`).toEqual([]);
    }
  }
});
