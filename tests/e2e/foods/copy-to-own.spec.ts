import { randomUUID } from "node:crypto";

import type { BrowserContext, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * FOOD-18 (DESIGN-8 3.6): 「自作にコピー」 on a common food's page opens the
 * new-food form filled with the food's values per 100; the saved copy is an
 * own food whose every value is the user's, and the common food is unchanged.
 * Production build, real session and the seeded MEXT tables.
 */

type Locale = "ja" | "en";
type Food = {
  id: string;
  name: string;
  nameEn: string | null;
  origin: string;
  common: boolean;
  baseUnit: string;
  sources: Record<string, string | null>;
  servings: {
    kind: string;
    label: string;
    labelEn: string | null;
    quantity: number;
  }[];
  version: number;
} & Record<(typeof NUTRIENTS)[number], number | null>;

const NUTRIENTS = [
  "calories",
  "proteinG",
  "fatG",
  "carbG",
  "sugarG",
  "fiberG",
  "saltG",
] as const;

const COPY = {
  ja: {
    rice: "ごはん(精白米)",
    action: "自作にコピー",
    form: "新しい食品",
    name: "名称",
    per100: "100g あたり",
    create: "作成する",
    own: "自作",
    back: "食品へ戻る",
    servingLabel: "表示名",
    nutrient: {
      calories: "カロリー",
      proteinG: "たんぱく質",
      fatG: "脂質",
      carbG: "炭水化物",
      sugarG: "糖質(任意)",
      fiberG: "食物繊維(任意)",
      saltG: "塩分(任意)",
    },
    notFound: "食品が見つかりません",
  },
  en: {
    rice: "Cooked white rice",
    action: "Copy to my foods",
    form: "New food",
    name: "Name",
    per100: "Per 100 g",
    create: "Create",
    own: "Yours",
    back: "Back to the food",
    servingLabel: "Label",
    nutrient: {
      calories: "Calories",
      proteinG: "Protein",
      fatG: "Fat",
      carbG: "Carbohydrate",
      sugarG: "Sugar (optional)",
      fiberG: "Fiber (optional)",
      saltG: "Salt (optional)",
    },
    notFound: "Food not found",
  },
} as const;

const headers = () => ({
  origin: process.env.E2E_BASE_URL!,
  "Idempotency-Key": randomUUID(),
});

async function setUp(page: Page, context: BrowserContext, locale: Locale) {
  await signIn(context);
  if (locale === "en") {
    const response = await page.request.patch("/api/v1/profile", {
      headers: headers(),
      data: { version: 1, locale: "en" },
    });
    expect(response.status()).toBe(200);
  }
}

async function readFood(page: Page, id: string): Promise<Food> {
  const response = await page.request.get(`/api/v1/foods/${id}`);
  expect(response.status()).toBe(200);
  return response.json();
}

async function commonFood(
  page: Page,
  locale: Locale,
  name: string,
): Promise<Food> {
  const response = await page.request.get(
    `/api/v1/foods?q=${encodeURIComponent(name)}`,
  );
  expect(response.status()).toBe(200);
  const { items } = (await response.json()) as { items: Food[] };
  const found = items.find(
    (food) =>
      food.common && (locale === "ja" ? food.name : food.nameEn) === name,
  );
  if (!found) throw new Error(`no common food ${name}`);
  return found;
}

const shown = (value: number | null) => (value === null ? "" : String(value));

// 320-360px too: the longest label must fit the narrowest phones (lessons: layout changes below 390).
for (const width of [320, 344, 360, 390, 1280]) {
  for (const locale of ["ja", "en"] as const) {
    const copy = COPY[locale];

    test.describe(`copy to my foods at ${width}px ${locale}`, () => {
      test.use({ viewport: { width, height: 900 } });

      test("a table food is copied with its values per 100 into an own food of user values; the table food is unchanged", async ({
        page,
        context,
      }) => {
        await setUp(page, context, locale);
        const before = await commonFood(page, locale, copy.rice);
        // The fixture has what the copy must carry: a derived value, a missing one would stay empty, candidates.
        expect(before.origin).toBe("table");
        expect(before.sources.sugarG).toBe("derived");
        expect(before.servings.length).toBeGreaterThan(0);

        await page.goto(`/meals/foods/${before.id}`);
        const action = page.getByRole("link", {
          name: copy.action,
          exact: true,
        });
        await expect(action).toBeVisible();
        await expect(action).toHaveText(copy.action);
        const box = (await action.boundingBox())!;
        // A phone has it at thumb reach above the bottom navigation; from 1024px it sits in the title row.
        if (width < 1024) expect(box.y).toBeGreaterThan(900 / 2);
        else expect(box.y).toBeLessThan(200);
        expect(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth -
              document.documentElement.clientWidth,
          ),
        ).toBe(0);
        expect(
          await action.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);

        await action.click();
        await expect(page).toHaveURL(`/meals/foods/new?copy=${before.id}`);
        const form = page.getByRole("form", { name: copy.form });
        await expect(form.getByLabel(copy.name)).toHaveValue(copy.rice);
        await expect(form.getByLabel(copy.name)).toBeVisible();
        // Per 100 of the food's unit, as on its page: the basis control starts there.
        await expect(
          form.getByRole("radio", { name: copy.per100 }),
        ).toBeChecked();
        for (const key of NUTRIENTS)
          await expect(
            form.getByLabel(copy.nutrient[key], { exact: true }),
          ).toHaveValue(shown(before[key]));
        // The candidates come along, in the UI language, in order.
        await expect(
          form.getByLabel(copy.servingLabel, { exact: true }),
        ).toHaveCount(before.servings.length);
        const labels = await form
          .getByLabel(copy.servingLabel, { exact: true })
          .evaluateAll((inputs) =>
            inputs.map((input) => (input as HTMLInputElement).value),
          );
        expect(labels).toEqual(
          before.servings.map((serving) =>
            locale === "en" && serving.labelEn
              ? serving.labelEn
              : serving.label,
          ),
        );

        // The copy is the user's to correct.
        await form
          .getByLabel(copy.nutrient.calories, { exact: true })
          .fill("150");
        await form
          .getByRole("button", { name: copy.create, exact: true })
          .click();
        await expect(page).toHaveURL(/\/meals\/foods\/[0-9a-f-]{36}$/);
        const ownId = page.url().split("/").pop()!;
        expect(ownId).not.toBe(before.id);
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(
          copy.rice,
        );
        await expect(
          page
            .locator(".ui-page__meta, main")
            .getByText(copy.own, { exact: true })
            .first(),
        ).toBeVisible();
        // An own food's page has no copy action (wait for its form before asserting the absence).
        await expect(
          page.locator("main").getByRole("textbox").first(),
        ).toBeVisible();
        await expect(
          page.getByRole("link", { name: copy.action, exact: true }),
        ).toHaveCount(0);

        const own = await readFood(page, ownId);
        expect(own.common).toBe(false);
        expect(own.origin).toBe("user");
        expect(own.calories).toBe(150);
        for (const key of NUTRIENTS.filter((key) => key !== "calories"))
          expect(own[key]).toBe(before[key]);
        expect(own.sources).toEqual(
          Object.fromEntries(
            NUTRIENTS.map((key) => [key, own[key] === null ? null : "user"]),
          ),
        );
        expect(
          own.servings.map(({ kind, label, quantity }) => ({
            kind,
            label,
            quantity,
          })),
        ).toEqual(
          before.servings.map((serving) => ({
            kind: serving.kind,
            label:
              locale === "en" && serving.labelEn
                ? serving.labelEn
                : serving.label,
            quantity: serving.quantity,
          })),
        );
        expect(await readFood(page, before.id)).toEqual(before);

        // The created food replaced the copy form in the history: "Back" is the food copied, not a second copy.
        await page.goBack();
        await expect(page).toHaveURL(`/meals/foods/${before.id}`);
        await expect(
          page.getByRole("link", { name: copy.action, exact: true }),
        ).toBeVisible();
      });

      test("the copy form leads back to the food, and an unknown food to copy is not found", async ({
        page,
        context,
      }) => {
        await setUp(page, context, locale);
        const rice = await commonFood(page, locale, copy.rice);
        await page.goto(`/meals/foods/new?copy=${rice.id}`);
        await expect(
          page.getByRole("form", { name: copy.form }).getByLabel(copy.name),
        ).toHaveValue(copy.rice);
        const back = page.getByRole("link", { name: copy.back, exact: true });
        await expect(back).toBeVisible();
        await back.click();
        await expect(page).toHaveURL(`/meals/foods/${rice.id}`);

        await page.goto(`/meals/foods/new?copy=${randomUUID()}`);
        await expect(
          page.getByText(copy.notFound, { exact: true }),
        ).toBeVisible();
        await expect(page.getByRole("form", { name: copy.form })).toHaveCount(
          0,
        );
      });
    });
  }
}

test.describe("copy to my foods beside an unsent create", () => {
  test.use({ viewport: { width: 390, height: 900 } });

  test("a create still unsent on the plain new-food form does not replace the copy's values, and stays unsent", async ({
    page,
    context,
  }) => {
    await setUp(page, context, "ja");
    const copy = COPY.ja;
    const rice = await commonFood(page, "ja", copy.rice);
    // Creates cannot reach the server: the plain form's create stays queued in this tab.
    await page.route("**/api/v1/foods", (route) =>
      route.request().method() === "POST"
        ? route.abort("internetdisconnected")
        : route.fallback(),
    );
    await page.goto("/meals/foods/new");
    const form = page.getByRole("form", { name: copy.form });
    await form.getByLabel(copy.name).fill("送信待ちの食品");
    for (const [key, value] of [
      ["calories", "100"],
      ["proteinG", "1"],
      ["fatG", "1"],
      ["carbG", "1"],
    ] as const)
      await form.getByLabel(copy.nutrient[key], { exact: true }).fill(value);
    await form.getByRole("button", { name: copy.create, exact: true }).click();
    await expect(form.getByLabel(copy.name)).toHaveValue("送信待ちの食品");

    // In-app navigation keeps the queue: the catalog, the rice, its copy.
    await page
      .getByRole("link", { name: "食品カタログへ戻る", exact: true })
      .click();
    await expect(page).toHaveURL("/meals/foods");
    await page.getByLabel("食品を検索", { exact: true }).fill(copy.rice);
    await page.locator(`main a[href="/meals/foods/${rice.id}"]`).click();
    await expect(page).toHaveURL(`/meals/foods/${rice.id}`);
    await page.getByRole("link", { name: copy.action, exact: true }).click();
    await expect(page).toHaveURL(`/meals/foods/new?copy=${rice.id}`);
    await expect(
      page.getByRole("form", { name: copy.form }).getByLabel(copy.name),
    ).toHaveValue(copy.rice);
    await expect(
      page
        .getByRole("form", { name: copy.form })
        .getByLabel(copy.nutrient.calories, { exact: true }),
    ).toHaveValue(String(rice.calories));

    // The plain form still holds its own unsent create.
    await page.getByRole("link", { name: copy.back, exact: true }).click();
    await page
      .getByRole("link", { name: "食品カタログへ戻る", exact: true })
      .click();
    await expect(page).toHaveURL("/meals/foods");
    await page
      .getByRole("link", { name: "食品を作成", exact: true })
      .first()
      .click();
    await expect(
      page.getByRole("form", { name: copy.form }).getByLabel(copy.name),
    ).toHaveValue("送信待ちの食品");
  });
});
