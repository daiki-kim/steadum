import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { ownerToday } from "../meals/support";
import { signIn, signUp } from "../support/login";

/**
 * FIX-30: the Meals, Menus, Settings, onboarding and 404 polish of design audit C, against the production
 * build. Each test signs in as its own user.
 */

type Locale = "ja" | "en";
const LOCALES: Locale[] = ["ja", "en"];
/** The narrowest phone too (lessons: layout changes are checked at 320px as well). */
const WIDTHS = [320, 390, 1280];
/** As long as the audit's (a long Japanese name and a 5-digit kcal). */
const LONG_FOOD = "国産鶏むね肉の低温調理サラダ(ゆず胡椒ドレッシング・大盛り)";
const MENU = "いつもの朝ごはんセット(ごはん大盛り・卵二個・味噌汁)";

const COPY = {
  ja: {
    meals: { breakfast: "朝食", lunch: "昼食", dinner: "夕食", snack: "間食" },
    addTo: (meal: string) => `${meal}に追加`,
    addToMeals: "食事に追加",
    defaultAmount: "既定量",
    amountsHint: "今回だけの量です(既定量は変わりません)",
    details: "栄養値の詳細",
    edit: (name: string) => `${name}を訂正`,
    editDescription: "食品を変えるときは、削除して追加し直してください。",
    tzSearch: "タイムゾーンを検索",
    tzHint: "都市名か UTC+09:00 の形で絞り込めます",
    logout: "ログアウト",
    notFound: "ページが見つかりません",
    next: "次へ",
    start: "はじめる",
    change: "変更",
    back: "戻る",
    replay: "ガイドとヒントをもう一度表示",
  },
  en: {
    meals: { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", snack: "Snack" },
    addTo: (meal: string) => `Add to ${meal}`,
    addToMeals: "Add to meals",
    defaultAmount: "Default amount",
    amountsHint: "For this time only (the defaults stay)",
    details: "Nutrition details",
    edit: (name: string) => `Correct ${name}`,
    editDescription: "To change the food, delete it and add it again.",
    tzSearch: "Search time zones",
    tzHint: "Filter by city or by an offset like UTC+09:00",
    logout: "Sign out",
    notFound: "Page not found",
    next: "Next",
    start: "Start",
    change: "Change",
    back: "Back",
    replay: "Show the guide and tips again",
  },
} as const;

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

async function post<T>(page: Page, path: string, data: unknown): Promise<T> {
  const response = await page.request.post(path, { headers: headers(), data });
  expect(response.ok(), `${path} ${await response.text()}`).toBe(true);
  return response.json() as Promise<T>;
}

async function setLocale(page: Page, locale: Locale) {
  const current = (await (await page.request.get("/api/v1/profile")).json()) as { version: number };
  const response = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version: current.version, locale } });
  expect(response.ok()).toBe(true);
}

/** Two own foods (one with a long name and 885 kcal per 100 g) and a menu of both at 1,250 g and 150 g. */
async function seedMenu(page: Page) {
  const salad = await post<{ id: string }>(page, "/api/v1/foods", { name: LONG_FOOD, baseUnit: "g", calories: 885, proteinG: 25.5, fatG: 70.2, carbG: 9.6 });
  const bar = await post<{ id: string }>(page, "/api/v1/foods", { name: "プロテインバー", baseUnit: "g", calories: 380, proteinG: 30, fatG: 10, carbG: 40 });
  const menu = await post<{ id: string }>(page, "/api/v1/custom-menus", {
    name: MENU,
    items: [
      { foodId: salad.id, quantity: 1250 },
      { foodId: bar.id, quantity: 150 },
    ],
  });
  return { salad: salad.id, menu: menu.id };
}

/** How many lines `phrase` (a part of the element's visible text) spans: 1 when it never breaks inside. */
async function linesOf(element: Locator, phrase: string): Promise<number> {
  await expect(element).toContainText(phrase);
  return element.evaluate((root, wanted) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => (node.parentElement?.closest(".sr-only") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    const nodes: Text[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
    const text = nodes.map((node) => node.data).join("");
    const start = text.indexOf(wanted);
    if (start < 0) return -1;
    const locate = (offset: number) => {
      let rest = offset;
      for (const node of nodes) {
        if (rest <= node.data.length) return { node, offset: rest };
        rest -= node.data.length;
      }
      return { node: nodes.at(-1)!, offset: nodes.at(-1)!.data.length };
    };
    const from = locate(start);
    const to = locate(start + wanted.length);
    const range = document.createRange();
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset);
    // Rects of one line overlap vertically (a unit in a smaller face sits lower than its figure but on the same line).
    const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0).sort((a, b) => a.top - b.top);
    let lines = 0;
    let bottom = -Infinity;
    for (const rect of rects) {
      if (rect.top >= bottom - 2) lines += 1;
      bottom = Math.max(bottom, rect.bottom);
    }
    return lines;
  }, phrase);
}

/** The characters on the last line of an element's visible text (no whitespace). */
async function lastLine(element: Locator): Promise<string> {
  return element.evaluate((root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const chars: { top: number; char: string }[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const data = (node as Text).data;
      for (let i = 0; i < data.length; i++) {
        if (/\s/.test(data[i]!)) continue;
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const rect = range.getBoundingClientRect();
        if (rect.height > 0) chars.push({ top: Math.round(rect.top + rect.height / 2), char: data[i]! });
      }
    }
    const bottom = Math.max(...chars.map((c) => c.top));
    return chars.filter((c) => Math.abs(c.top - bottom) <= 2).map((c) => c.char).join("");
  });
}

/** A line kept for screen readers only: hidden, or drawn in a 1px clipped box (`.sr-only`). */
async function expectNotShown(text: Locator) {
  await expect(text).toHaveCount(1);
  const box = await text.boundingBox();
  if (box) expect(box.width <= 1 && box.height <= 1, JSON.stringify(box)).toBe(true);
}

/** No element under `root` (itself included) paints a background: the values sit on their row's own surface. */
async function paintedBackgrounds(root: Locator): Promise<string[]> {
  return root.evaluate((element) =>
    [element, ...element.querySelectorAll<HTMLElement>("*")]
      .filter((el) => {
        const color = getComputedStyle(el).backgroundColor;
        return color !== "rgba(0, 0, 0, 0)" && color !== "transparent";
      })
      .map((el) => `${el.tagName.toLowerCase()}.${el.className} ${getComputedStyle(el).backgroundColor}`),
  );
}

/**
 * Each field's box ends at its last visible part (an idle save state or an empty live region takes no room),
 * and the gaps between the fields of a column are all the same. Returns the problems found.
 */
async function fieldRhythm(fields: Locator): Promise<{ trailing: string[]; gaps: number[] }> {
  await expect(fields.first()).toBeVisible();
  return fields.evaluateAll((list) => {
    const trailing: string[] = [];
    // What a sighted user sees: text and controls (an empty live region or an idle save state is not content).
    const visibleBottom = (field: Element) => {
      let bottom = -Infinity;
      for (const el of field.querySelectorAll("*")) {
        if (el.closest(".sr-only")) continue;
        if (el.matches("input, select, textarea, button, svg, img, [role='radio']")) {
          const rect = el.getBoundingClientRect();
          if (rect.height > 0) bottom = Math.max(bottom, rect.bottom);
        }
        for (const node of el.childNodes) {
          if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          const rect = range.getBoundingClientRect();
          if (rect.height > 0) bottom = Math.max(bottom, rect.bottom);
        }
      }
      return bottom;
    };
    const gaps: number[] = [];
    let previous: { parent: Element | null; bottom: number } | null = null;
    for (const field of list) {
      const box = field.getBoundingClientRect();
      const bottom = visibleBottom(field);
      // A line box is up to its half-leading (2px) below its glyphs.
      if (box.bottom - bottom > 4) trailing.push(`${field.textContent?.slice(0, 24)}: ${Math.round(box.bottom - bottom)}px`);
      if (previous && previous.parent === field.parentElement) gaps.push(Math.round(box.top - previous.bottom));
      previous = { parent: field.parentElement, bottom };
    }
    return { trailing, gaps };
  });
}

/** The time-zone search and the zone select are as far apart as the fields around them (FIX-30 review). */
async function expectZonePairInRhythm(page: Page, scope: string, gaps: number[]) {
  const pair = await fieldRhythm(page.locator(`${scope} .settings-tz-search, ${scope} .settings-tz-zone`));
  expect(pair.trailing).toEqual([]);
  expect(pair.gaps).toHaveLength(1);
  expect(pair.gaps[0]!, `${pair.gaps[0]} vs ${gaps.join(",")}`).toBeGreaterThanOrEqual(Math.min(...gaps) - 4);
  expect(pair.gaps[0]!, `${pair.gaps[0]} vs ${gaps.join(",")}`).toBeLessThanOrEqual(Math.max(...gaps) + 4);
}

for (const locale of LOCALES) {
  const copy = COPY[locale];
  for (const width of WIDTHS) {
    test.describe(`${locale} ${width}px`, () => {
      test.beforeEach(async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
      });

      test("the menu adder names the meals as the Meals screen, its quantity note is a description, and the totals are a plain line", async ({ page, context }) => {
        await signIn(context);
        await setLocale(page, locale);
        const { menu } = await seedMenu(page);
        await page.goto(`/meals/menus/${menu}`);
        await expect(page.getByRole("heading", { level: 1, name: MENU })).toBeVisible();

        // One primary on the page: editing is its job; adding opens the dialog from a secondary button.
        const add = page.getByRole("button", { name: copy.addToMeals });
        await expect(add).toBeVisible();
        await expect(add).toHaveClass(/ui-button--secondary/);
        await expect(page.locator("main .ui-button--primary").filter({ visible: true })).toHaveCount(1);
        await expect(page.getByRole("region", { name: copy.addToMeals })).toHaveCount(0);

        await add.click();
        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        const meal = dialog.getByRole("radiogroup");
        for (const label of Object.values(copy.meals)) await expect(meal.getByRole("radio", { name: label, exact: true })).toBeVisible();
        await meal.getByRole("radio", { name: copy.meals.dinner, exact: true }).click();
        await expect(dialog.getByRole("button", { name: copy.addTo(copy.meals.dinner), exact: true })).toBeVisible();
        if (locale === "ja") await expect(dialog.getByText("夕に追加する")).toHaveCount(0);

        // "For this time only": no standing line, the amounts group's description.
        const amounts = dialog.locator("fieldset.fd-fieldset");
        await expect(amounts).toHaveAccessibleDescription(copy.amountsHint);
        await expectNotShown(dialog.getByText(copy.amountsHint));

        // Totals: label and value on the row's own surface, "11,445 kcal" whole.
        const totals = dialog.locator(".mn-totals");
        await expect(totals).toBeVisible();
        expect(await paintedBackgrounds(totals)).toEqual([]);
        expect(await linesOf(totals, "11,633 kcal")).toBe(1);
      });

      test("a menu item's default amount label sits above its input, and the list totals are a plain line", async ({ page, context }) => {
        await signIn(context);
        await setLocale(page, locale);
        const { menu } = await seedMenu(page);
        await page.goto(`/meals/menus/${menu}`);
        const item = page.locator(".mn-item").first();
        await expect(item).toBeVisible();
        const input = item.getByRole("textbox", { name: new RegExp(copy.defaultAmount, "i") });
        await expect(input).toBeVisible();
        // Named by the food and the visible label (WCAG 2.5.3); Japanese keeps the name it had before FIX-30.
        await expect(input).toHaveAccessibleName(`${LONG_FOOD} ${copy.defaultAmount}`);
        const label = item.locator("label").filter({ hasText: copy.defaultAmount });
        await expect(label).toBeVisible();
        const [labelBox, inputBox] = [(await label.boundingBox())!, (await input.boundingBox())!];
        expect(labelBox.y + labelBox.height).toBeLessThanOrEqual(inputBox.y + 0.5);
        // No second "default amount" under the input.
        await expect(item.locator(".ui-field__hint").filter({ visible: true })).toHaveCount(0);

        await page.goto("/meals/menus");
        const totals = page.locator(".mn-totals").first();
        await expect(totals).toBeVisible();
        expect(await paintedBackgrounds(totals)).toEqual([]);
        expect(await linesOf(totals, "11,633 kcal")).toBe(1);
      });

      test("a meal entry keeps its kcal beside a long name, its details are a plain list, and the correction note is a description", async ({ page, context }) => {
        await signIn(context);
        await setLocale(page, locale);
        const { salad } = await seedMenu(page);
        const today = await ownerToday(page);
        await post(page, "/api/v1/food-entries", { foodId: salad, localDate: today, meal: "dinner", quantity: 1250 });
        await page.goto(`/meals/${today}`);
        const row = page.getByRole("region", { name: copy.meals.dinner, exact: true }).getByRole("listitem").filter({ hasText: LONG_FOOD });
        await expect(row).toBeVisible();

        // The kcal sits on the name's first line.
        const title = row.locator(".ui-list-row__title");
        const kcal = row.locator(".ui-list-row__aside");
        await expect(kcal).toHaveText(/11,063\s?kcal/);
        const firstLine = await title.evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          const rect = range.getClientRects()[0]!;
          return { top: rect.top, bottom: rect.bottom };
        });
        const kcalBox = (await kcal.boundingBox())!;
        expect(kcalBox.y + kcalBox.height / 2).toBeGreaterThan(firstLine.top);
        expect(kcalBox.y + kcalBox.height / 2).toBeLessThan(firstLine.bottom);
        if (locale === "ja" && width >= 390) {
          // Japanese breaks between phrases, never inside a word (at 320px 「胡椒ドレッシング・」 alone is wider than the name's column, so it must break).
          for (const word of ["国産", "鶏むね肉", "低温調理", "サラダ", "ドレッシング", "大盛り"]) expect(await linesOf(title, word), word).toBe(1);
        }

        await row.getByText(copy.details, { exact: true }).click();
        const details = row.locator("details[open]");
        await expect(details.getByRole("term").first()).toBeVisible();
        expect(await paintedBackgrounds(details.locator("dl"))).toEqual([]);
        expect(await linesOf(details.locator("dl"), "11,063 kcal")).toBe(1);

        await row.getByRole("button", { name: copy.edit(LONG_FOOD) }).click();
        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        await expect(dialog).toHaveAccessibleDescription(copy.editDescription);
        await expectNotShown(dialog.getByText(copy.editDescription));
      });

      test("Settings fields keep one rhythm: an idle save state takes no room, the zone search note is a description", async ({ page, context }) => {
        await signIn(context);
        await setLocale(page, locale);
        // The page with the most fields (DESIGN-6): the four BMR・TDEE inputs in one card.
        await page.goto("/settings/metabolism");
        const { trailing, gaps } = await fieldRhythm(page.locator("#main .settings-card .settings-field:not(.settings-field .settings-field)"));
        expect(trailing).toEqual([]);
        expect(gaps.length).toBeGreaterThan(2);
        expect(Math.max(...gaps) - Math.min(...gaps), gaps.join(",")).toBeLessThanOrEqual(4);

        await page.goto("/settings/locale");
        const search = page.getByRole("searchbox", { name: copy.tzSearch });
        await expect(search).toBeVisible();
        await expect(search).toHaveAccessibleDescription(copy.tzHint);
        await expectNotShown(page.getByText(copy.tzHint));
        const locale_ = await fieldRhythm(page.locator("#main .settings-card .settings-field:not(.settings-field .settings-field)"));
        expect(locale_.trailing).toEqual([]);
        for (const gap of locale_.gaps) expect(gap, `${gap} vs ${gaps.join(",")}`).toBeLessThanOrEqual(Math.max(...gaps) + 4);
        await expectZonePairInRhythm(page, "#main .settings-card", gaps);

        // Sign out is as wide as its label, as every other button of Settings.
        await page.goto("/settings/account");
        const logout = page.getByRole("button", { name: copy.logout, exact: true });
        const card = page.locator(".ui-card").filter({ has: logout });
        expect((await logout.boundingBox())!.width).toBeLessThan((await card.boundingBox())!.width / 2);
      });

      test("the time-zone field the intro opens keeps the Settings rhythm", async ({ page, context }) => {
        await signUp(context, { locale, introSkipped: true });
        await page.goto("/settings/guide");
        // The replay shows the intro over Settings.
        await page.getByRole("button", { name: copy.replay }).click();
        await page.getByRole("button", { name: copy.start, exact: true }).click();
        for (let step = 2; step < 4; step += 1) await page.getByRole("button", { name: copy.next, exact: true }).click();
        await page.getByRole("button", { name: copy.change, exact: true }).click();
        await expect(page.getByRole("searchbox", { name: copy.tzSearch })).toBeVisible();
        // The fields of a Settings card are 20px apart (FIX-30): the search and the zone it narrows too.
        await expectZonePairInRhythm(page, ".onb-tz__field", [20]);
      });

      test("no decorative icons over the five intro steps (the maps' Pulse line is the one drawing)", async ({ page, context }) => {
        await signUp(context, { locale });
        await page.goto("/today");
        /** Pictures in the step other than the 継続マップ grid, its Pulse line and the shared select's arrow (step 4's zone field, a control). */
        const decorations = () =>
          page.locator(".onb-main").evaluate((main) =>
            [...main.querySelectorAll("svg, img, [role='img']")].filter((el) => !el.closest(".ui-pulse, .ui-grid, .ui-field__arrow")).map((el) => el.outerHTML.slice(0, 80)),
          );
        for (let step = 1; step <= 5; step += 1) {
          if (step > 1) await page.getByRole("button", { name: step === 2 ? copy.start : copy.next, exact: true }).click();
          if (step > 1) await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
          await expect(page.locator(".onb-preview .ui-grid").first()).toBeVisible();
          expect(await decorations(), `step ${step}`).toEqual([]);
        }
        // Not blind: the Pulse line is there and set aside, and an icon added to the step is reported.
        await expect(page.locator(".onb-main .ui-pulse")).toHaveCount(1);
        await page.getByRole("button", { name: copy.back, exact: true }).click();
        await expect(page.locator(".onb-main .ui-field__arrow")).toHaveCount(1);
        expect(await decorations()).toEqual([]);
        await page.locator(".onb-main .onb-title").evaluate((title) => title.insertAdjacentHTML("afterbegin", '<svg class="planted" aria-hidden="true"></svg>'));
        expect(await decorations()).toHaveLength(1);
      });

      test("the 404 has one heading and the policy pages' logo row", async ({ page }) => {
        await page.context().addCookies([{ name: "steadum_locale", value: locale, url: process.env.E2E_BASE_URL! }]);
        const response = await page.goto("/no-such-page");
        expect(response?.status()).toBe(404);
        const h1 = page.getByRole("heading", { level: 1, name: copy.notFound });
        await expect(h1).toBeVisible();
        await expect(page.getByRole("heading")).toHaveCount(1);
        const brand = page.locator(".legal-brand");
        await expect(brand).toBeVisible();
        await expect(brand).toContainText("Steadum");
        const brandBottom = (await brand.boundingBox())!.y + (await brand.boundingBox())!.height;
        const h1Top = (await h1.boundingBox())!.y;
        expect(brandBottom).toBeLessThanOrEqual(h1Top);
        // The content starts under the logo row, as a policy page does, not in the middle of the screen.
        expect(h1Top - brandBottom).toBeLessThanOrEqual(64);

        for (const path of ["/privacy", "/terms"]) {
          await page.goto(path);
          await expect(page.locator(".legal-brand")).toBeVisible();
        }
      });
    });
  }
}

test.describe("Japanese lines end on a phrase (390px)", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.context().addCookies([{ name: "steadum_locale", value: "ja", url: process.env.E2E_BASE_URL! }]);
  });

  test("no privacy point ends on a line of three characters or fewer", async ({ page }) => {
    await page.goto("/privacy");
    const items = page.locator(".legal-section li");
    await expect(items.first()).toBeVisible();
    const short: string[] = [];
    for (const item of await items.all()) {
      const last = await lastLine(item);
      if (last.length <= 3 && (await item.textContent())!.length > 8) short.push(last);
    }
    expect(short).toEqual([]);
  });

  test("policy points wrap evenly, and menu names in the list break by phrase", async ({ page, context }) => {
    await page.goto("/privacy");
    const item = page.locator(".legal-section li").first();
    await expect(item).toBeVisible();
    expect(await item.evaluate((el) => [getComputedStyle(el).wordBreak, getComputedStyle(el).textWrapStyle])).toEqual(["auto-phrase", "pretty"]);

    await signIn(context);
    await setLocale(page, "ja");
    await seedMenu(page);
    await page.goto("/meals/menus");
    const name = page.locator(".ui-list-row__title").filter({ hasText: MENU });
    await expect(name).toBeVisible();
    expect(await name.evaluate((el) => getComputedStyle(el.querySelector(":scope > *") ?? el).wordBreak)).toBe("auto-phrase");
  });

  test("the intro's step texts and the login notice end on a phrase", async ({ page, context }) => {
    await page.goto("/login?reason=expired");
    const notice = page.locator(".login-notice");
    await expect(notice).toBeVisible();
    expect(await linesOf(notice, "もう一度")).toBe(1);

    await signUp(context, { locale: "ja" });
    await page.goto("/today");
    const body = page.locator(".onb-body");
    for (let step = 0; step < 5; step++) {
      await expect(body).toBeVisible();
      expect((await lastLine(body)).length, await body.textContent() ?? "").toBeGreaterThan(2);
      // A figure and its counter word stay together (「1 画面」).
      if ((await body.textContent())!.includes("画面")) expect(await linesOf(body, "1\u00a0画面")).toBe(1);
      const next = page.getByRole("button", { name: step === 0 ? "はじめる" : "次へ", exact: true });
      if (step < 4) await next.click();
    }
  });
});

