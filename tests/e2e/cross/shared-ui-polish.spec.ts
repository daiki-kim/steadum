import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signUp } from "../support/login";
import { logFood, ownerToday } from "../meals/support";

/**
 * FIX-26 (2026-12-29 design audit): shared UI details, against the production build.
 * - Figures are tabular only where they line up: running text keeps a normal hyphen.
 * - Lists in a dialog draw their rows on a surface of their own, in one column; a list's columns follow its own
 *   width; badges keep their shape when a row is stretched by its neighbour.
 * - A segmented control in a narrow sheet keeps its options on one row.
 * - Toasts never land on the floating action or a bar above the bottom navigation.
 * - A save waiting for the connection: one fixed phrase and Retry, "!" as its mark, and an unsent notice that
 *   uses the same verb.
 */

type Locale = "ja" | "en";
const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

async function post<T>(page: Page, path: string, data: unknown): Promise<T> {
  const response = await page.request.post(path, { headers: headers(), data });
  expect(response.status(), `${path} ${await response.text()}`).toBe(201);
  return response.json();
}

/** Width of the first hyphen in `text` inside `scope`, in ems of its font size, as drawn. */
async function hyphenEm(scope: Locator, text: string): Promise<{ em: number; tabularEm: number; numeric: string }> {
  return scope.evaluate((root, needle) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent!.indexOf(needle);
      if (at < 0) continue;
      const element = node.parentElement!;
      const range = document.createRange();
      const dash = at + needle.indexOf("-");
      range.setStart(node, dash);
      range.setEnd(node, dash + 1);
      const size = parseFloat(getComputedStyle(element).fontSize);
      const em = range.getBoundingClientRect().width / size;
      // The same hyphen with tabular figures forced on: what the page drew before FIX-26 (the detector's positive case).
      const before = element.style.fontVariantNumeric;
      element.style.fontVariantNumeric = "tabular-nums";
      const tabularEm = range.getBoundingClientRect().width / size;
      element.style.fontVariantNumeric = before;
      return { em, tabularEm, numeric: getComputedStyle(element).fontVariantNumeric };
    }
    throw new Error(`"${needle}" not found`);
  }, text);
}

const numericOf = (locator: Locator) => locator.evaluate((element) => getComputedStyle(element).fontVariantNumeric);

test.describe("figures (FIX-26)", () => {
  for (const width of [390, 1280]) {
    test(`${width}px: running text keeps a normal hyphen ("invite-only", "Ready-to-eat", an address); tables, totals and kcal stay tabular`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 900 });
      await context.addCookies([{ name: "steadum_locale", value: "en", url: process.env.E2E_BASE_URL! }]);
      await page.goto("/terms");
      const invite = await hyphenEm(page.getByRole("main"), "invite-only");
      expect(invite.numeric).toBe("normal");
      expect(invite.em).toBeLessThan(0.5);
      // Inter's tabular hyphen is about 0.65em: the check would catch the old page-wide setting.
      expect(invite.tabularEm).toBeGreaterThan(0.6);

      await signUp(context, { locale: "en", introSkipped: true });
      await page.goto("/meals/foods");
      await page.getByLabel("Search foods").fill("Ready-to-eat");
      const row = page.getByRole("listitem").filter({ hasText: "Ready-to-eat chicken breast, plain" });
      await expect(row).toBeVisible();
      const food = await hyphenEm(row, "Ready-to-eat");
      expect(food.numeric).toBe("normal");
      expect(food.em).toBeLessThan(0.5);

      // An admin address (the signed-in E2E user is the admin).
      const address = `first-last-${randomUUID().slice(0, 8)}@steadum.invalid`;
      const res = await page.request.post("/api/v1/admin/invites", { headers: { origin: process.env.E2E_BASE_URL! }, data: { email: address } });
      expect(res.status()).toBe(201);
      await page.goto("/admin/invites");
      const invite2 = page.getByRole("listitem").filter({ hasText: address });
      await expect(invite2).toBeVisible();
      const addressDash = await hyphenEm(invite2, "first-last");
      expect(addressDash.numeric).toBe("normal");
      expect(addressDash.em).toBeLessThan(0.5);

      // Figures that line up stay tabular: an entry's kcal, a day's totals and a table of figures.
      await logFood(page, { name: "サラダチキン(プレーン)", localDate: await ownerToday(page), meal: "breakfast", quantity: 110 });
      await page.goto("/meals");
      const kcal = page.locator(".ui-list-row__aside").filter({ hasText: "kcal" }).first();
      await expect(kcal).toHaveText(/^\d+ kcal$/);
      expect(await numericOf(kcal)).toBe("tabular-nums");
      const totals = page.locator(".ml-total").first();
      await expect(totals).toBeVisible();
      expect(await numericOf(totals)).toBe("tabular-nums");
      await page.goto("/progress");
      const table = page.locator("table").first();
      await expect(table).toBeAttached();
      expect(await numericOf(table.locator("td").first())).toBe("tabular-nums");

      // A session's summary (it changes as sets are recorded) and a menu's totals.
      const session = await sessionWithSet(page);
      await page.goto(`/workouts/sessions/${session.id}`);
      const summary = page.locator(".wk-summary dd").first();
      await expect(summary).toBeVisible();
      expect(await numericOf(summary)).toBe("tabular-nums");
      const granola = await post<{ id: string }>(page, "/api/v1/foods", { name: `Granola ${randomUUID().slice(0, 4)}`, baseUnit: "g", calories: 400, proteinG: 10, fatG: 8, carbG: 70 });
      await post(page, "/api/v1/custom-menus", { name: "Breakfast set", items: [{ foodId: granola.id, quantity: 50 }] });
      await page.goto("/meals/menus");
      const menuTotal = page.locator(".mn-totals__value:not(.mn-nodata)").first();
      await expect(menuTotal).toBeVisible();
      expect(await numericOf(menuTotal)).toBe("tabular-nums");
    });
  }
});


const L = {
  ja: { add: "食品を追加", search: "食品を検索", amount: "摂取量", choose: (name: string) => `${name}を選ぶ`, log: /^.+に記録する$/, meals: ["朝食", "昼食", "夕食", "間食"], notifications: "通知" },
  en: { add: "Add food", search: "Search foods", amount: "Amount", choose: (name: string) => `Choose ${name}`, log: /^Log to .+$/, meals: ["Breakfast", "Lunch", "Dinner", "Snack"], notifications: "Notifications" },
} as const;

/** The opened "Add food" sheet on the meals screen. */
async function openAddSheet(page: Page, locale: Locale): Promise<Locator> {
  await page.goto("/meals");
  await page.getByRole("button", { name: L[locale].add, exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: L[locale].add });
  await expect(dialog.locator(".ui-list-row").first()).toBeVisible();
  // The pointer that opened the sheet may now rest on a row (hover lights it): move it off the sheet.
  await page.mouse.move(1, 1);
  return dialog;
}

const LONG_NAME = "国産鶏むね肉の低温調理サラダ(ゆず胡椒ドレッシング・大盛り)";

/** Two own foods (listed first): a three-line name and a short one, as in the audit's picture. */
async function ownFoods(page: Page) {
  await post(page, "/api/v1/foods", { name: LONG_NAME, baseUnit: "g", calories: 885, proteinG: 40, fatG: 50, carbG: 60 });
  await post(page, "/api/v1/foods", { name: "プロテインバー", baseUnit: "g", calories: 380, proteinG: 30, fatG: 15, carbG: 35 });
}

test.describe("lists in a sheet and list columns (FIX-26)", () => {
  for (const locale of ["ja", "en"] as const) {
    for (const width of [390, 1280]) {
      test(`${locale} ${width}px: the add sheet's food rows sit on a surface of their own, in one column, with badges in their shape`, async ({ page, context }) => {
        await page.setViewportSize({ width, height: 900 });
        await signUp(context, { locale, introSkipped: true });
        await ownFoods(page);
        const dialog = await openAddSheet(page, locale);
        const rows = dialog.locator(".ui-list-row");
        await expect(rows.nth(3)).toBeVisible();
        // Every row on the high surface once the hover the pointer left has faded (a 120ms transition).
        await expect
          .poll(() => dialog.evaluate((element) => [...new Set([...element.querySelectorAll(".ui-list > .ui-list-row")].slice(0, 6).map((row) => getComputedStyle(row).backgroundColor))]))
          .toHaveLength(1);
        const look = await dialog.evaluate((element) => {
          const list = element.querySelector(".ui-list")!;
          const items = [...list.querySelectorAll(":scope > .ui-list-row")].slice(0, 6);
          const surface = (name: string) => {
            const probe = document.createElement("span");
            probe.style.color = `var(${name})`;
            element.append(probe);
            const value = getComputedStyle(probe).color;
            probe.remove();
            return value;
          };
          return {
            dialog: getComputedStyle(element).backgroundColor,
            rows: [...new Set(items.map((row) => getComputedStyle(row).backgroundColor))],
            high: surface("--color-surface-high"),
            lefts: [...new Set(items.map((row) => Math.round(row.getBoundingClientRect().left)))],
            listRight: list.getBoundingClientRect().right,
            rights: items.map((row) => row.getBoundingClientRect().right),
            badges: [...element.querySelectorAll(".ui-badge")].map((badge) => badge.getBoundingClientRect().height),
          };
        });
        expect(look.rows).toEqual([look.high]);
        expect(look.rows[0]).not.toBe(look.dialog);
        expect(look.lefts, "one column").toHaveLength(1);
        for (const right of look.rights) expect(right).toBeLessThanOrEqual(look.listRight + 0.5);
        expect(look.badges.length).toBeGreaterThan(1);
        for (const height of look.badges) expect(height).toBeLessThan(26);
      });
    }
  }

  test("1280px: on the catalog page the two columns stay, and a badge beside a three-line name keeps its height", async ({ page, context }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signUp(context, { locale: "ja", introSkipped: true });
    await ownFoods(page);
    await page.goto("/meals/foods");
    const list = page.locator(".ui-list--columns");
    await expect(list.locator(".ui-list-row").nth(1)).toBeVisible();
    const layout = await list.evaluate((element) => {
      const rows = [...element.querySelectorAll(":scope > .ui-list-row")];
      const byName = (text: string) => rows.find((row) => row.textContent!.includes(text))!;
      const short = byName("プロテインバー");
      const long = byName("ゆず胡椒");
      // A common row of its own height: the lowest one after the two own foods (the list shows 50, FOOD-12).
      const natural = rows.slice(2).reduce((low, row) => (row.getBoundingClientRect().height < low.getBoundingClientRect().height ? row : low));
      return {
        columns: getComputedStyle(element).gridTemplateColumns.split(" ").length,
        sameRow: Math.round(short.getBoundingClientRect().top) === Math.round(long.getBoundingClientRect().top),
        rowHeights: [short.getBoundingClientRect().height, long.getBoundingClientRect().height],
        badge: short.querySelector(".ui-badge")!.getBoundingClientRect().height,
        badgeBeside: long.querySelector(".ui-badge")!.getBoundingClientRect().height,
        // How far the meta line sits below the title, in the stretched row and in a row of its own height.
        titleToMeta: [short, natural].map((row) => row.querySelector(".ui-list-row__meta")!.getBoundingClientRect().top - row.querySelector(".ui-list-row__title")!.getBoundingClientRect().bottom),
      };
    });
    expect(layout.columns).toBe(2);
    // The two own foods share a row (both first, as the list orders own foods), the short one stretched by the long name.
    expect(layout.sameRow).toBe(true);
    expect(layout.rowHeights[0]).toBeCloseTo(layout.rowHeights[1]!, 0);
    expect(layout.badge).toBeLessThan(26);
    expect(layout.badge).toBeCloseTo(layout.badgeBeside, 0);
    // The stretched row keeps its lines together at the top instead of spreading them (align-content: start).
    expect(layout.titleToMeta[0]).toBeCloseTo(layout.titleToMeta[1]!, 0);
  });

  for (const width of [320, 390]) {
    test(`ja ${width}px: the chosen food's long name breaks at a phrase`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      await signUp(context, { locale: "ja", introSkipped: true });
      await ownFoods(page);
      const dialog = await openAddSheet(page, "ja");
      await dialog.getByRole("button", { name: L.ja.choose(LONG_NAME) }).click();
      const name = dialog.locator(".fd-portion__name");
      await expect(name).toHaveText(LONG_NAME);
      const look = await name.evaluate((element) => ({ wordBreak: getComputedStyle(element).wordBreak, fits: element.scrollWidth <= element.clientWidth }));
      expect(look).toEqual({ wordBreak: "auto-phrase", fits: true });
    });
  }

  test("ja 390px: a sheet row lights up on hover and steps once more on press", async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signUp(context, { locale: "ja", introSkipped: true });
    const dialog = await openAddSheet(page, "ja");
    const row = dialog.locator(".ui-list-row").nth(1);
    await expect(row).toBeVisible();
    const background = (locator: Locator) => locator.evaluate((element) => getComputedStyle(element).backgroundColor);
    // The tokens' colours as the browser resolves them, as the test above reads the high surface.
    const [high, highest] = await dialog.evaluate((element) =>
      ["--color-surface-high", "--color-surface-highest"].map((name) => {
        const probe = document.createElement("span");
        probe.style.color = `var(${name})`;
        element.append(probe);
        const value = getComputedStyle(probe).color;
        probe.remove();
        return value;
      }),
    );
    const rest = await background(row);
    // The sheet slides in: hover once it has settled, then wait for the colour's transition.
    await dialog.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)));
    const box = (await row.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 20);
    await expect.poll(async () => background(row)).toBe(highest!);
    expect(rest).toBe(high);
    expect(highest).not.toBe(high);
    await page.mouse.down();
    await expect.poll(async () => background(row)).not.toBe(highest!);
    const pressed = await background(row);
    expect([rest, highest!]).not.toContain(pressed);
    await page.mouse.up();
  });

  test("1280px: a list of one row keeps the row at a column's width (the second column stays)", async ({ page, context }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signUp(context, { locale: "ja", introSkipped: true });
    await page.goto("/meals/foods");
    await page.getByLabel("食品を検索").fill("サラダチキン(プレーン)");
    const list = page.locator(".ui-list--columns");
    await expect(list.locator(".ui-list-row")).toHaveCount(1);
    const { listWidth, rowWidth } = await list.evaluate((element) => ({
      listWidth: element.getBoundingClientRect().width,
      rowWidth: element.querySelector(".ui-list-row")!.getBoundingClientRect().width,
    }));
    expect(rowWidth).toBeCloseTo((listWidth - 8) / 2, 0);
  });

  // Both sides of the switch: two columns exactly when the list has room for two 18.75rem rows and the 8px gap.
  for (const width of [680, 681, 682, 690, 768, 1024, 1280]) {
    test(`${width}px: the catalog list has two columns exactly when it is at least 608px wide`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 900 });
      await signUp(context, { locale: "en", introSkipped: true });
      await page.goto("/meals/foods");
      const list = page.locator(".ui-list--columns");
      await expect(list.locator(".ui-list-row").nth(1)).toBeVisible();
      const { listWidth, columns } = await list.evaluate((element) => ({
        listWidth: element.getBoundingClientRect().width,
        columns: getComputedStyle(element).gridTemplateColumns.split(" ").length,
      }));
      expect(columns, `${listWidth}px of list`).toBe(listWidth >= 608 ? 2 : 1);
      if (width === 680) expect(listWidth).toBeLessThan(608);
      if (width === 690) expect(listWidth).toBeGreaterThanOrEqual(608);
    });
  }
});

test.describe("segmented control in a narrow sheet (FIX-26)", () => {
  for (const locale of ["ja", "en"] as const) {
    for (const width of [320, 344, 360, 390]) {
      test(`${locale} ${width}px: the four meals stay on one row, each label whole`, async ({ page, context }) => {
        await page.setViewportSize({ width, height: 844 });
        await signUp(context, { locale, introSkipped: true });
        const dialog = await openAddSheet(page, locale);
        const group = dialog.getByRole("radiogroup");
        for (const name of L[locale].meals) await expect(group.getByRole("radio", { name })).toBeVisible();
        // Each option selected in turn (the selected weight is the wider one).
        for (const name of L[locale].meals) {
          await group.getByRole("radio", { name }).click();
          const fit = await group.evaluate((element) => {
            const options = [...element.querySelectorAll<HTMLElement>(".ui-segment__option")];
            const body = element.closest(".ui-dialog__body")!.getBoundingClientRect();
            return {
              tops: [...new Set(options.map((option) => Math.round(option.getBoundingClientRect().top)))],
              cut: options.filter((option) => option.scrollWidth > option.clientWidth).map((option) => option.textContent),
              right: element.getBoundingClientRect().right,
              bodyRight: body.right - 24,
            };
          });
          expect(fit.tops, `${name} selected`).toHaveLength(1);
          expect(fit.cut).toEqual([]);
          expect(fit.right).toBeLessThanOrEqual(fit.bodyRight + 0.5);
        }
      });
    }
  }

  // Both sides of each step: 16px from a 22rem sheet (352px, a 402px phone), 10px below it, 6px below 18.5rem (296px).
  for (const [width, padding] of [[320, "6px"], [345, "6px"], [346, "10px"], [390, "10px"], [401, "10px"], [402, "16px"], [1280, "16px"]] as const) {
    test(`en ${width}px: the sheet's options take ${padding} of side padding`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 900 });
      await signUp(context, { locale: "en", introSkipped: true });
      const dialog = await openAddSheet(page, "en");
      const body = await dialog.locator(".ui-dialog__body").evaluate((element) => element.clientWidth - 48);
      expect(await dialog.getByRole("radio", { name: "Snack" }).evaluate((element) => getComputedStyle(element).paddingLeft), `${body}px of sheet`).toBe(padding);
      const tops = await dialog.locator(".ui-segment__option").evaluateAll((options) => [...new Set(options.map((option) => Math.round(option.getBoundingClientRect().top)))]);
      expect(tops).toHaveLength(1);
    });
  }
});

/** A session in progress with one set of Barbell Bench Press (60 kg × 8). */
async function sessionWithSet(page: Page): Promise<{ id: string }> {
  const exercises = (await (await page.request.get("/api/v1/exercises")).json()) as { items: { id: string; name: string }[] };
  const bench = exercises.items.find((item) => item.name === "Barbell Bench Press")!;
  const session = await post<{ id: string }>(page, "/api/v1/workout-sessions", {});
  const entry = await post<{ id: string }>(page, `/api/v1/workout-sessions/${session.id}/exercises`, { exerciseId: bench.id });
  await post(page, `/api/v1/workout-sessions/${session.id}/exercises/${entry.id}/sets`, { weightKg: 60, reps: 8 });
  return session;
}

/** The visible toast's box and the top of what floats over the bottom navigation. */
async function toastClearance(page: Page, notifications: string, floating: Locator) {
  const toast = page.getByRole("region", { name: notifications }).locator(".ui-toast").first();
  await expect(toast).toBeVisible();
  await expect(floating).toBeVisible();
  // Wait for the toast's 8px rise to end before measuring.
  await expect.poll(async () => toast.evaluate((element) => getComputedStyle(element).transform)).toMatch(/^(none|matrix\(1, 0, 0, 1, 0, 0\))$/);
  const toastBox = (await toast.boundingBox())!;
  const floatingBox = (await floating.boundingBox())!;
  return { toastBottom: toastBox.y + toastBox.height, floatingTop: floatingBox.y, overlap: toastBox.x < floatingBox.x + floatingBox.width && floatingBox.x < toastBox.x + toastBox.width };
}

test.describe("toasts clear what floats over the bottom navigation (FIX-26)", () => {
  for (const locale of ["ja", "en"] as const) {
    for (const width of [320, 390]) {
      test(`${locale} ${width}px: the meal-logged toast sits above the add bar`, async ({ page, context }) => {
        await page.setViewportSize({ width, height: 844 });
        await signUp(context, { locale, introSkipped: true });
        const dialog = await openAddSheet(page, locale);
        await dialog.getByLabel(L[locale].search).fill("サラダチキン");
        await dialog.getByRole("button", { name: L[locale].choose(locale === "ja" ? "サラダチキン(プレーン)" : "Ready-to-eat chicken breast, plain") }).click();
        await dialog.getByLabel(L[locale].amount).fill("110");
        // The meal preselected depends on the time of day: log to whichever it is.
        await dialog.getByRole("button", { name: L[locale].log }).click();
        await expect(dialog).toHaveCount(0);
        const bar = page.locator(".ml-add-bar:not(.ml-add-bar--page)");
        const { toastBottom, floatingTop } = await toastClearance(page, L[locale].notifications, bar);
        expect(toastBottom).toBeLessThanOrEqual(floatingTop - 4);
      });
    }
  }

  for (const locale of ["ja", "en"] as const) {
    test(`${locale} 390px: after Finish, the workouts day's toast sits above the floating start button`, async ({ page, context }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await signUp(context, { locale, introSkipped: true });
      await page.goto("/workouts");
      const session = await sessionWithSet(page);
      await page.goto(`/workouts/sessions/${session.id}`);
      const bar = page.locator(".ui-action-bar");
      await bar.getByRole("button", { name: locale === "ja" ? "完了する" : "Finish" }).click();
      await expect(page).toHaveURL(/\/workouts\/\d{4}-\d{2}-\d{2}$/);
      const { toastBottom, floatingTop, overlap } = await toastClearance(page, L[locale].notifications, page.locator(".ui-floating-action"));
      expect(overlap || toastBottom > floatingTop).toBe(true);
      expect(toastBottom).toBeLessThanOrEqual(floatingTop - 4);
    });
  }

  test("ja 390px: in the live session the toast sits above the action bar", async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signUp(context, { locale: "ja", introSkipped: true });
    await page.goto("/workouts");
    const session = await post<{ id: string }>(page, "/api/v1/workout-sessions", {});
    await page.goto(`/workouts/sessions/${session.id}`);
    await expect(page.locator(".ui-action-bar")).toBeVisible();
    // The bar's top, against where a toast is placed (the region is fixed and empty until one shows).
    const geometry = await page.evaluate(() => {
      const region = document.querySelector(".ui-toasts")!;
      const bar = document.querySelector(".ui-action-bar")!;
      return { regionBottom: region.getBoundingClientRect().bottom, barTop: bar.getBoundingClientRect().top };
    });
    expect(geometry.regionBottom).toBeLessThanOrEqual(geometry.barTop - 4);
  });
});

test.describe("a save waiting for the connection (FIX-26)", () => {
  const W = {
    ja: { weight: "Barbell Bench Press セット1の重量", row: "Barbell Bench Press セット1", retry: "再試行", retryAll: "すべて再試行", body: "入力は保持し、通信が戻ると自動で再試行します。", phrase: "通信できず保存できませんでした(入力は保持しています)", region: /未送信の変更が 1 件あります/, other: "再送" },
    en: { weight: "Barbell Bench Press set 1 Weight", row: "Barbell Bench Press set 1", retry: "Retry", retryAll: "Retry all", body: "Your input is kept and retried once you're back online.", phrase: "Couldn't save — no connection (your input is kept)", region: /1 unsent change/, other: "resen" },
  } as const;

  for (const [locale, width] of [["ja", 320], ["ja", 390], ["en", 320], ["en", 390]] as const) {
    test(`${locale} ${width}px: the failed set shows "!", one fixed phrase and Retry; the unsent notice says the same verb`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      await signUp(context, { locale, introSkipped: true });
      await page.goto("/workouts");
      const session = await sessionWithSet(page);
      await page.goto(`/workouts/sessions/${session.id}`);
      const weight = page.getByLabel(W[locale].weight);
      await expect(weight).toHaveValue("60");

      await context.setOffline(true);
      await weight.fill("70");
      await weight.blur();
      const row = page.getByRole("listitem", { name: W[locale].row });
      const status = row.locator('[data-state="networkError"]');
      await expect(status).toHaveCount(1);
      await expect(status).toBeVisible();
      await expect(status.locator(".ui-save-status__glyph")).toHaveText("!");
      await expect(status).toHaveText(`!${W[locale].phrase}${W[locale].retry}`);
      await expect(status.locator(".ui-save-status__reason")).toHaveCount(0);
      // The mark sits beside the first line of its phrase, never on a line of its own.
      const mark = await status.evaluate((element) => {
        const glyph = element.querySelector(".ui-save-status__glyph")!.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(element.querySelector(".ui-save-status__text")!);
        const first = range.getClientRects()[0]!;
        return { glyphRight: glyph.right, glyphMid: glyph.top + glyph.height / 2, textLeft: first.left, textMid: first.top + first.height / 2 };
      });
      expect(mark.glyphRight).toBeLessThanOrEqual(mark.textLeft);
      expect(Math.abs(mark.glyphMid - mark.textMid)).toBeLessThan(4);

      const notice = page.getByRole("region", { name: W[locale].region });
      await expect(notice).toBeVisible();
      await expect(notice.locator(".ui-unsent__glyph")).toHaveText("!");
      await expect(notice.locator(".ui-unsent__body")).toHaveText(W[locale].body);
      await expect(notice.getByRole("button", { name: W[locale].retryAll })).toBeVisible();
      expect((await notice.innerText()).toLowerCase()).not.toContain(W[locale].other);
      // Pinned under the header, the 8px gap above the notice is the page colour, not the screen scrolling under it.
      await page.mouse.wheel(0, 600);
      await expect.poll(async () => notice.evaluate((element) => element.getBoundingClientRect().top)).toBeLessThan(80);
      const gap = await notice.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const before = getComputedStyle(element, "::before");
        // Across the whole gap, left edge to right edge: the notice's strip, never the screen under it.
        const hits = [box.left + 2, box.left + box.width / 2, box.right - 2].flatMap((x) => [box.top - 7, box.top - 4, box.top - 1].map((y) => document.elementFromPoint(x, y)));
        return { background: before.backgroundColor, page: getComputedStyle(document.body).backgroundColor, hit: hits.every((hit) => hit === element) };
      });
      expect(gap.background).toBe(gap.page);
      expect(gap.hit).toBe(true);
      expect((await row.innerText()).toLowerCase()).not.toContain(W[locale].other);
      await context.setOffline(false);
    });
  }
});
