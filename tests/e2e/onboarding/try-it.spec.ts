import type { Locator, Page } from "@playwright/test";
import postgres from "postgres";

import { adminUrl } from "../../support/test-database";
import { expect, test } from "../fixtures";
import { signUp } from "../support/login";

/**
 * The intro's try-it steps (spec 4.5 steps 2–3, ONB-6) against the production build: each press adds a sample
 * row and moves today's square by the 継続マップ's own rule, the caption says the level in a polite live region,
 * the presses stop at their cap with the button still focusable, the meal tiles sum with the §15 note, and the
 * sample starts over when its step is shown again. Nothing is saved or sent (GAP-13): no request leaves the page
 * while the samples are pressed to their caps and no row of the owner's changes. Motion: the list insert, today's
 * square and the changed figures run under motion and not under reduced motion.
 */

let sql: postgres.Sql;

test.beforeAll(() => {
  const url = new URL(adminUrl());
  url.pathname = `/${process.env.E2E_DATABASE_NAME}`;
  sql = postgres(url.toString(), { max: 2, onnotice: () => {} });
});

test.afterAll(async () => {
  await sql.end();
});

test.use({ timezoneId: "Asia/Tokyo" });

type Locale = "ja" | "en";

const NB = String.fromCharCode(160);

const COPY = {
  ja: {
    start: "はじめる",
    next: "次へ",
    back: "戻る",
    workoutTitle: `セットは、その場で 1${NB}行ずつ`,
    mealTitle: "食べたものは、今日の合計に",
    sample: "見本",
    sampleLine: "見本です(保存されません)",
    addSet: "セットを追加",
    workoutHead: "ワークアウト",
    workoutCaption: ["今日 記録なし", "今日 1〜4 セット", "今日 5〜8 セット"],
    addFood: "オートミールを追加",
    addTo: ["昼食に追加", "夕食に追加", "間食に追加"],
    heads: ["朝食 · 未記録", "朝食 · 記録済み 1 品", "昼食 · 記録済み 1 品", "夕食 · 記録済み 1 品", "間食 · 記録済み 1 品"],
    mealCaption: ["今日 記録なし", "今日 1 区分", "今日 2 区分", "今日 3 区分", "今日 4 区分"],
    row: "オートミール 40 g",
    note: "栄養値は参考情報です(診断・治療・助言に代わらず、完全性や適合も保証しません)。",
  },
  en: {
    start: "Start",
    next: "Next",
    back: "Back",
    workoutTitle: "Log each set as you go",
    mealTitle: "What you eat adds up for the day",
    sample: "Sample",
    sampleLine: "Sample only, nothing is saved.",
    addSet: "Add set",
    workoutHead: "Workouts",
    workoutCaption: ["Today No records", "Today 1–4 sets", "Today 5–8 sets"],
    addFood: "Add oatmeal",
    addTo: ["Add to Lunch", "Add to Dinner", "Add to Snack"],
    heads: ["Breakfast · Not logged", "Breakfast · 1 food logged", "Lunch · 1 food logged", "Dinner · 1 food logged", "Snack · 1 food logged"],
    mealCaption: ["Today No records", "Today 1 meal", "Today 2 meals", "Today 3 meals", "Today 4 meals"],
    row: "Oatmeal 40 g",
    note: "Nutrition values are a reference, not diagnosis, treatment or advice, and may be incomplete or unsuited.",
  },
} as const;

/** The tiles after n adds, as the page writes them (152 kcal / 5.4 g / 2.8 g / 27 g per add). */
const TILES = [
  { calories: "0 kcal", proteinG: "0 g", fatG: "0 g", carbG: "0 g" },
  { calories: "152 kcal", proteinG: "5.4 g", fatG: "2.8 g", carbG: "27 g" },
  { calories: "304 kcal", proteinG: "10.8 g", fatG: "5.6 g", carbG: "54 g" },
  { calories: "456 kcal", proteinG: "16.2 g", fatG: "8.4 g", carbG: "81 g" },
  { calories: "608 kcal", proteinG: "21.6 g", fatG: "11.2 g", carbG: "108 g" },
];

const WIDTHS = [
  { name: "390px", width: 390, height: 844 },
  { name: "1280px", width: 1280, height: 800 },
] as const;

const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const preview = (page: Page) => page.locator(".onb-preview");
const rows = (page: Page) => preview(page).locator(".onb-try__rows > li");
const todayMark = (page: Page) => preview(page).locator(".ui-grid__mark[data-today]");
const caption = (page: Page) => preview(page).getByRole("status");
const named = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
/** The text as read aloud and compared: no-break spaces as spaces. */
const plain = (text: string | null) => (text ?? "").replaceAll(NB, " ").trim();

async function tiles(page: Page) {
  return Object.fromEntries(
    await preview(page)
      .locator(".onb-try__tile")
      .evaluateAll((tiles) => tiles.map((tile) => [(tile as HTMLElement).dataset.nutrient, tile.querySelector("dd")!.textContent!.replaceAll(String.fromCharCode(160), " ").trim()])),
  );
}

/** Signs up and walks to the workout sample (step 2 when unanswered), then optionally on to the meal one (step 3). */
async function open(page: Page, locale: Locale, step: "workout" | "meal") {
  const copy = COPY[locale];
  await page.goto("/today");
  await named(page, copy.start).click();
  await expect(heading(page)).toHaveText(copy.workoutTitle);
  if (step === "meal") {
    await named(page, copy.next).click();
    await expect(heading(page)).toHaveText(copy.mealTitle);
  }
  await expect(todayMark(page)).toBeVisible();
}

/** Both samples are marked: the neutral chip in the preview's head and the line under the heading. */
async function expectMarkedSample(page: Page, locale: Locale) {
  await expect(preview(page).locator(".onb-preview__head .ui-badge")).toHaveText(COPY[locale].sample);
  await expect(preview(page).locator(".onb-preview__head .ui-badge")).toBeVisible();
  await expect(page.locator(".onb-body")).toHaveText(COPY[locale].sampleLine);
  await expect(page.locator(".onb-body")).toBeVisible();
}

/** The action row's top on a desktop panel and the page's horizontal overflow (none at any width). */
async function layout(page: Page) {
  return page.evaluate(() => ({
    actions: Math.round(document.querySelector(".onb-actions")!.getBoundingClientRect().top + window.scrollY),
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
}

/** On a phone the add button is never under the sticky action bar once it is scrolled to. */
async function expectClearOfBar(page: Page, button: Locator) {
  await button.scrollIntoViewIfNeeded();
  const box = (await button.boundingBox())!;
  const bar = (await page.locator(".onb-actions").boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
}

for (const size of WIDTHS) {
  for (const locale of ["ja", "en"] as const) {
    const copy = COPY[locale];
    test.describe(`${locale} ${size.name}`, () => {
      test.use({ viewport: { width: size.width, height: size.height } });

      test("the workout sample: each press appends a 60 kg × 8 set and moves today's square by spec 11.2; at 5 sets the button is aria-disabled with its label", async ({ page, context }) => {
        await signUp(context, { locale });
        await open(page, locale, "workout");
        await expectMarkedSample(page, locale);
        await expect(preview(page).locator(".onb-preview__head .onb-map__title")).toHaveText(copy.workoutHead);
        const add = named(page, copy.addSet);
        await expect(add).toBeVisible();
        // No set yet: today's square is empty, so the first press visibly fills it.
        await expect(rows(page)).toHaveCount(0);
        await expect(todayMark(page)).toHaveAttribute("data-level", "0");
        expect(plain(await caption(page).textContent())).toBe(copy.workoutCaption[0]);
        const before = await layout(page);
        if (size.width === 390) await expectClearOfBar(page, add);

        const seen: { rows: number; level: string | null; caption: string }[] = [];
        for (let press = 1; press <= 5; press += 1) {
          await add.click();
          await expect(rows(page)).toHaveCount(press);
          seen.push({ rows: await rows(page).count(), level: await todayMark(page).getAttribute("data-level"), caption: plain(await caption(page).textContent()) });
        }
        expect(seen).toEqual([
          { rows: 1, level: "1", caption: copy.workoutCaption[1] },
          { rows: 2, level: "1", caption: copy.workoutCaption[1] },
          { rows: 3, level: "1", caption: copy.workoutCaption[1] },
          { rows: 4, level: "1", caption: copy.workoutCaption[1] },
          { rows: 5, level: "2", caption: copy.workoutCaption[2] },
        ]);
        expect((await rows(page).allTextContents()).map(plain)).toEqual([1, 2, 3, 4, 5].map((n) => `${n}60 kg × 8`));
        await expect(caption(page)).toBeVisible();
        expect(await caption(page).getAttribute("aria-live") ?? "polite").toBe("polite");

        // At the cap: still a button with the same name, focusable, said to be unavailable; a press adds nothing.
        await expect(add).toHaveAttribute("aria-disabled", "true");
        await expect(add).not.toHaveAttribute("disabled");
        expect(plain(await add.textContent())).toBe(`＋ ${copy.addSet}`);
        await add.focus();
        await page.keyboard.press("Enter");
        await expect(rows(page)).toHaveCount(5);
        await expect(add).toBeFocused();
        expect(Number(await add.evaluate((el) => getComputedStyle(el).opacity))).toBeLessThan(1);

        // Sample rows carry no save state.
        await expect(preview(page).locator(".ui-save-status, .ui-list-row__status")).toHaveCount(0);
        const after = await layout(page);
        expect(after.overflow).toBeLessThanOrEqual(0);
        // The desktop action row stays where it was: five rows fit the panel.
        if (size.width === 1280) expect(after.actions).toBe(before.actions);
      });

      test("the meal sample: adds go through breakfast, lunch, dinner and snack, the tiles sum, today's square steps through levels 1–4", async ({ page, context }) => {
        await signUp(context, { locale });
        await open(page, locale, "meal");
        await expectMarkedSample(page, locale);
        const head = preview(page).locator(".onb-preview__head .onb-map__title");
        await expect(head).toHaveText(copy.heads[0]);
        await expect(rows(page)).toHaveCount(0);
        await expect(todayMark(page)).toHaveAttribute("data-level", "0");
        expect(await tiles(page)).toEqual(TILES[0]);
        await expect(preview(page).getByRole("note")).toHaveText(copy.note);
        await expect(preview(page).getByRole("note")).toBeVisible();
        // Japanese wraps between phrases, never inside a word (「完全性」, 「保証しません」).
        expect(await preview(page).getByRole("note").evaluate((el) => getComputedStyle(el).wordBreak)).toBe("auto-phrase");
        const before = await layout(page);

        const add = preview(page).locator(".onb-try__add");
        expect(plain(await add.textContent())).toBe(`＋ ${copy.addFood}`);
        if (size.width === 390) await expectClearOfBar(page, add);
        const labels = [copy.addFood, ...copy.addTo, copy.addTo[2]];
        for (let press = 1; press <= 4; press += 1) {
          await expect(add).toHaveAccessibleName(labels[press - 1]!);
          await add.click();
          await expect(head).toHaveText(copy.heads[press]!);
          // The head's meal with its one row (the day's four are in the tiles and the map).
          await expect(rows(page)).toHaveCount(1);
          await expect(todayMark(page)).toHaveAttribute("data-level", String(press));
          expect(plain(await caption(page).textContent())).toBe(copy.mealCaption[press]);
          expect(await tiles(page)).toEqual(TILES[press]);
        }
        // At the cap the label stays the one just pressed.
        await expect(add).toHaveAccessibleName(labels[4]!);
        await expect(add).toHaveAttribute("aria-disabled", "true");
        await add.focus();
        await page.keyboard.press("Enter");
        await expect(head).toHaveText(copy.heads[4]);
        await expect(todayMark(page)).toHaveAttribute("data-level", "4");
        expect(await tiles(page)).toEqual(TILES[4]);
        const shown = await rows(page).evaluateAll((items) =>
          items.map((item) => [...item.children].map((part) => part.textContent!.replaceAll(String.fromCharCode(160), " "))),
        );
        expect(shown).toEqual([[copy.row, "152 kcal"]]);
        await expect(preview(page).locator(".ui-save-status, .ui-list-row__status")).toHaveCount(0);
        // Two by two on a phone, one row of four on the desktop panel (the preview's own width decides).
        const tops = await preview(page).locator(".onb-try__tile").evaluateAll((tiles) => new Set(tiles.map((tile) => Math.round(tile.getBoundingClientRect().top))).size);
        expect(tops).toBe(size.width === 390 ? 2 : 1);
        // The tiles stay inside the preview at every width (the longest label and figure, 608 kcal, included).
        const clipped = await preview(page)
          .locator(".onb-try__tile dt, .onb-try__tile dd")
          .evaluateAll((figures) => figures.filter((figure) => figure.scrollWidth > figure.clientWidth || figure.getBoundingClientRect().right > figure.closest(".onb-preview")!.getBoundingClientRect().right).length);
        expect(clipped).toBe(0);
        const after = await layout(page);
        expect(after.overflow).toBeLessThanOrEqual(0);
        if (size.width === 1280) expect(after.actions).toBe(before.actions);
      });
    });
  }
}

for (const locale of ["ja", "en"] as const) {
  const copy = COPY[locale];
  test(`${locale}: leaving a sample and coming back starts it over (Next then Back, Back then Next)`, async ({ page, context }) => {
    await signUp(context, { locale });
    await open(page, locale, "workout");
    await named(page, copy.addSet).click();
    await named(page, copy.addSet).click();
    await expect(rows(page)).toHaveCount(2);
    await named(page, copy.next).click();
    await expect(heading(page)).toHaveText(copy.mealTitle);
    await preview(page).locator(".onb-try__add").click();
    await preview(page).locator(".onb-try__add").click();
    await expect(todayMark(page)).toHaveAttribute("data-level", "2");
    await named(page, copy.back).click();
    await expect(heading(page)).toHaveText(copy.workoutTitle);
    await expect(rows(page)).toHaveCount(0);
    await expect(todayMark(page)).toHaveAttribute("data-level", "0");
    await expect(named(page, copy.addSet)).not.toHaveAttribute("aria-disabled", "true");
    await named(page, copy.next).click();
    await expect(heading(page)).toHaveText(copy.mealTitle);
    await expect(rows(page)).toHaveCount(0);
    expect(await tiles(page)).toEqual(TILES[0]);
    await expect(todayMark(page)).toHaveAttribute("data-level", "0");
    await expect(preview(page).locator(".onb-preview__head .onb-map__title")).toHaveText(copy.heads[0]);
  });

  test(`${locale}: the add buttons are reached by Tab from the heading, Enter and Space add, and focus stays on the button`, async ({ page, context }) => {
    await signUp(context, { locale });
    await open(page, locale, "workout");
    for (const step of ["workout", "meal"] as const) {
      await expect(heading(page)).toBeFocused();
      const add = preview(page).locator(".onb-try__add");
      let tabs = 0;
      while (!(await add.evaluate((el) => el === document.activeElement)) && tabs < 6) {
        await page.keyboard.press("Tab");
        tabs += 1;
      }
      await expect(add).toBeFocused();
      // How far the sample has gone: the workout's sets, the meal's level (one meal per add).
      const progress = () => (step === "workout" ? rows(page).count() : todayMark(page).getAttribute("data-level").then(Number));
      const start = await progress();
      await page.keyboard.press("Enter");
      await expect.poll(progress).toBe(start + 1);
      await expect(add).toBeFocused();
      await page.keyboard.press("Space");
      await expect.poll(progress).toBe(start + 2);
      await expect(add).toBeFocused();
      // On to the cap by keyboard: focus never leaves the button.
      for (let press = 0; press < 3; press += 1) await page.keyboard.press("Enter");
      await expect(add).toHaveAttribute("aria-disabled", "true");
      // Not the disabled attribute: a disabled button would drop the focus it holds.
      await expect(add).not.toHaveAttribute("disabled");
      await expect(add).toBeFocused();
      if (step === "workout") {
        await named(page, copy.next).click();
        await expect(heading(page)).toHaveText(copy.mealTitle);
      }
    }
  });
}

test.describe("narrow phones and the 1024px switch", () => {
  for (const width of [320, 344, 360, 1024]) {
    for (const locale of ["ja", "en"] as const) {
      const copy = COPY[locale];
      test.describe(`${locale} ${width}px`, () => {
        test.use({ viewport: { width, height: 800 } });
        test("both samples at their caps stay inside the page, with the tiles whole and the desktop action row in place", async ({ page, context }) => {
          await signUp(context, { locale });
          await open(page, locale, "workout");
          const workoutBefore = await layout(page);
          for (let press = 0; press < 5; press += 1) await named(page, copy.addSet).click();
          await expect(rows(page)).toHaveCount(5);
          const workoutAfter = await layout(page);
          expect(workoutAfter.overflow).toBeLessThanOrEqual(0);
          if (width >= 1024) expect(workoutAfter.actions).toBe(workoutBefore.actions);
          if (width < 1024) await expectClearOfBar(page, named(page, copy.addSet));

          await named(page, copy.next).click();
          await expect(heading(page)).toHaveText(copy.mealTitle);
          const mealBefore = await layout(page);
          const add = preview(page).locator(".onb-try__add");
          for (let press = 0; press < 4; press += 1) await add.click();
          await expect(todayMark(page)).toHaveAttribute("data-level", "4");
          const mealAfter = await layout(page);
          expect(mealAfter.overflow).toBeLessThanOrEqual(0);
          if (width >= 1024) expect(mealAfter.actions).toBe(mealBefore.actions);
          if (width < 1024) await expectClearOfBar(page, add);
          const clipped = await preview(page)
            .locator(".onb-try__tile dt, .onb-try__tile dd, .onb-try__aside, .onb-try__add")
            .evaluateAll((parts) => parts.filter((part) => part.scrollWidth > part.clientWidth || part.getBoundingClientRect().right > part.closest(".onb-preview")!.getBoundingClientRect().right).map((part) => part.textContent));
          expect(clipped).toEqual([]);
        });
      });
    }
  }
});

/** Every row the owner has, per table that has an owner_id column. */
async function ownerRowCounts(ownerId: string): Promise<Record<string, number>> {
  const tables = await sql<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'owner_id' ORDER BY table_name`;
  const counts: Record<string, number> = {};
  for (const { table_name } of tables) {
    const [row] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM ${sql(table_name)} WHERE owner_id = ${ownerId}`;
    counts[table_name] = row!.n;
  }
  return counts;
}

test("GAP-13: pressing every sample button to its cap sends no request and changes no row of the owner", async ({ page, context }) => {
  const copy = COPY.ja;
  const me = await signUp(context);
  await open(page, "ja", "workout");
  await page.waitForLoadState("networkidle");
  const before = await ownerRowCounts(me.userId);
  expect(Object.keys(before)).toEqual(expect.arrayContaining(["food_entries", "workout_sessions", "workout_sets", "onboarding_states", "profiles"]));
  const requests: string[] = [];
  page.on("request", (request) => requests.push(`${request.method()} ${new URL(request.url()).pathname} ${request.resourceType()}`));

  const workoutAdd = named(page, copy.addSet);
  for (let press = 0; press < 6; press += 1) await workoutAdd.press("Enter");
  await expect(rows(page)).toHaveCount(5);
  await named(page, copy.next).click();
  await expect(heading(page)).toHaveText(copy.mealTitle);
  const mealAdd = preview(page).locator(".onb-try__add");
  for (let press = 0; press < 5; press += 1) await mealAdd.press("Enter");
  await expect(todayMark(page)).toHaveAttribute("data-level", "4");
  await expect(mealAdd).toHaveAttribute("aria-disabled", "true");
  await page.waitForLoadState("networkidle");

  // Only assets the build ships (fonts or chunks the page had not drawn yet); never the API or a page.
  expect(requests.filter((request) => !/^GET \/_next\/static\/\S+ (font|script|stylesheet|image)$/.test(request))).toEqual([]);
  expect(await ownerRowCounts(me.userId)).toEqual(before);
});

/** What runs right after a press on `button`: each animation's element, property and duration, and the text of `watch` then. */
async function pressAndRead(page: Page, button: Locator, watch: string) {
  // Whatever ran before (the step's reveal) has ended or been cancelled.
  await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => null))));
  return button.evaluate(async (el, watch) => {
    (el as HTMLButtonElement).click();
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    const running = document.getAnimations().filter((animation) => animation.playState === "running").map((animation) => {
      const target = (animation.effect as KeyframeEffect | null)?.target as HTMLElement | null;
      const kind = target?.matches(".onb-try__rows > li") ? "row" : target?.matches(".ui-grid__mark[data-today]") ? "today" : target?.matches(".ui-figure") ? "figure" : (target?.className ?? "");
      return `${kind} ${(animation as CSSTransition).transitionProperty ?? (animation as CSSAnimation).animationName} ${animation.effect?.getTiming().duration}`;
    });
    return { running: [...new Set(running)].sort(), text: document.querySelector(watch)?.textContent ?? null };
  }, watch);
}

test.describe("motion", () => {
  test("a press inserts the row (opacity and 4px over --motion-base) and fades today's square to its level; a changed figure fades over --motion-fast showing its final value at once", async ({ page, context }) => {
    await signUp(context);
    await open(page, "ja", "workout");
    // The first press fills today's square (level 0 → 1): background-color over --motion-base.
    const first = await pressAndRead(page, named(page, COPY.ja.addSet), ".onb-caption");
    expect(first.running).toEqual(["row opacity 180", "row transform 180", "today background-color 180"]);
    // A press that keeps the level inserts the row only.
    const same = await pressAndRead(page, named(page, COPY.ja.addSet), ".onb-caption");
    expect(same.running).toEqual(["row opacity 180", "row transform 180"]);
    // The fifth press (5 sets) moves the square to level 2.
    for (let press = 0; press < 2; press += 1) await named(page, COPY.ja.addSet).click();
    const level = await pressAndRead(page, named(page, COPY.ja.addSet), ".onb-caption");
    expect(level.running).toEqual(["row opacity 180", "row transform 180", "today background-color 180"]);

    await named(page, COPY.ja.next).click();
    await expect(heading(page)).toHaveText(COPY.ja.mealTitle);
    const meal = await pressAndRead(page, preview(page).locator(".onb-try__add"), '.onb-try__tile[data-nutrient="calories"] dd');
    expect(meal.running).toEqual(["figure opacity 120", "row opacity 180", "row transform 180", "today background-color 180"]);
    // No counting: the first frame already shows the sum.
    expect(plain(meal.text)).toBe("152 kcal");
  });

  test.describe("reduced", () => {
    test.use({ reducedMotion: "reduce" });
    test("rows, squares and figures change at once: no animation runs after a press", async ({ page, context }) => {
      await signUp(context);
      await open(page, "ja", "workout");
      for (let press = 0; press < 5; press += 1) {
        const read = await pressAndRead(page, named(page, COPY.ja.addSet), ".onb-caption");
        expect(read.running).toEqual([]);
      }
      await expect(todayMark(page)).toHaveAttribute("data-level", "2");
      await named(page, COPY.ja.next).click();
      await expect(heading(page)).toHaveText(COPY.ja.mealTitle);
      for (let press = 0; press < 4; press += 1) {
        const read = await pressAndRead(page, preview(page).locator(".onb-try__add"), '.onb-try__tile[data-nutrient="calories"] dd');
        expect(read.running).toEqual([]);
        expect(plain(read.text)).toBe(TILES[press + 1]!.calories);
      }
      await expect(todayMark(page)).toHaveAttribute("data-level", "4");
    });
  });
});
