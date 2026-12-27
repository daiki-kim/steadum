import type { Page } from "@playwright/test";
import postgres from "postgres";

import { adminUrl } from "../../support/test-database";
import { expect, test } from "../fixtures";
import { signIn, signInAgain, signUp } from "../support/login";

/**
 * First-run onboarding (spec 4.5, ONB-2) against the production build: the
 * intro after the first sign-up (welcome → profile essentials → the areas in
 * three steps, Skip on every step), one dismissible first-visit hint per
 * area, the state stored per user on the server, and the replay in Settings.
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

type Locale = "ja" | "en";

const COPY = {
  ja: {
    titles: ["Steadum へようこそ", "プロフィール", "今日", "ワークアウトと食事", "進捗"],
    start: "はじめる",
    next: "次へ",
    back: "戻る",
    skip: "スキップ",
    finish: "完了",
    hints: {
      today: "今日の記録と目標が、ここにまとまります",
      workouts: "「記録」からセッションを始め、セットを追加します",
      meals: "日付の食事区分に、食品やメニューを追加します",
      progress: "期間を切り替えて、推移と継続マップを見比べます",
    },
    dismiss: "ヒントを閉じる",
    replay: "ガイドとヒントをもう一度表示",
    height: "身長(任意)",
    timeZone: "タイムゾーン",
  },
  en: {
    titles: ["Welcome to Steadum", "Profile", "Today", "Workouts and meals", "Progress"],
    start: "Start",
    next: "Next",
    back: "Back",
    skip: "Skip",
    finish: "Done",
    hints: {
      today: "Today's records and targets come together here.",
      workouts: "Start a session from Log, then add your sets.",
      meals: "Add foods or menus to a meal of the day.",
      progress: "Switch the period to compare your trends.",
    },
    dismiss: "Dismiss tip",
    replay: "Show the guide and tips again",
    height: "Height (optional)",
    timeZone: "Time zone",
  },
} as const;

type Row = { intro: string; dismissed_hints: string[] };

async function stateOf(owner: string): Promise<Row | undefined> {
  const [row] = await sql<Row[]>`SELECT intro, dismissed_hints FROM onboarding_states WHERE owner_id = ${owner}`;
  return row;
}

const heading = (page: Page) => page.getByRole("heading", { level: 1 });
/** The area hint (other notes on the screens, such as disclaimers, are not it). */
const hint = (page: Page) => page.locator("#main").getByRole("note", { name: /^(ヒント|Tip)$/ });

/** The intro's buttons (the step's own, and Skip in its top row). */
function buttons(page: Page, locale: Locale) {
  const copy = COPY[locale];
  return {
    start: page.getByRole("button", { name: copy.start, exact: true }),
    next: page.getByRole("button", { name: copy.next, exact: true }),
    back: page.getByRole("button", { name: copy.back, exact: true }),
    skip: page.getByRole("button", { name: copy.skip, exact: true }),
    finish: page.getByRole("button", { name: copy.finish, exact: true }),
  };
}

/** Thumb reach on a 390 × 844 phone: the button sits in the bottom quarter of the screen, inside it (DESIGN.md Layout). */
async function expectInThumbReach(page: Page, button: ReturnType<Page["getByRole"]>) {
  const box = (await button.boundingBox())!;
  expect(box.y + box.height).toBeGreaterThan(844 * 0.75);
  expect(box.y + box.height).toBeLessThanOrEqual(844);
}

/** The hint sits in the screen's notices, under its title row (DESIGN.md frame order), not above the title. */
async function expectHintUnderTitle(page: Page) {
  const title = (await page.locator("#main h1").first().boundingBox())!;
  expect((await hint(page).boundingBox())!.y).toBeGreaterThanOrEqual(title.y + title.height);
}

/** No element is wider than the page (DESIGN.md Layout; lessons: 320–390px and the longest locale). */
async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

for (const locale of ["ja", "en"] as const) {
  const copy = COPY[locale];
  for (const width of [390, 1280]) {
    test(`${locale} ${width}px: the first sign-up walks welcome, profile and the three area steps, then lands on Today with its hint`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      const me = await signUp(context, { locale });
      await page.goto("/today");
      const b = buttons(page, locale);

      // The intro takes the place of the app: no navigation, no Today screen behind it.
      await expect(heading(page)).toHaveText(copy.titles[0]);
      await expect(page.getByText("1 / 5")).toBeVisible();
      await expect(page.getByRole("navigation")).toHaveCount(0);
      await expect(b.back).toHaveCount(0);
      await expect(b.skip).toBeVisible();
      await expectNoHorizontalOverflow(page);
      // Thumb reach on a phone: every step's actions, the long profile step too, sit at the bottom of the screen.
      if (width === 390) await expectInThumbReach(page, b.start);

      await b.start.click();
      await expect(heading(page)).toHaveText(copy.titles[1]);
      await expect(heading(page)).toBeFocused();
      await expect(page.getByText("2 / 5")).toBeVisible();
      await expect(page.getByLabel(copy.height)).toBeVisible();
      if (width === 390) {
        await expectInThumbReach(page, b.next);
        await expectInThumbReach(page, b.back);
      }
      await b.back.click();
      await expect(heading(page)).toHaveText(copy.titles[0]);
      await expect(heading(page)).toBeFocused();
      await b.start.click();
      for (const [index, title] of copy.titles.slice(2).entries()) {
        await b.next.click();
        await expect(heading(page)).toHaveText(title);
        await expect(heading(page)).toBeFocused();
        await expect(page.getByText(`${index + 3} / 5`)).toBeVisible();
        await expect(b.skip).toBeVisible();
        if (width === 390) await expectInThumbReach(page, index === 2 ? b.finish : b.next);
        await expectNoHorizontalOverflow(page);
      }
      await expect(b.next).toHaveCount(0);
      await b.finish.click();

      await expect(page).toHaveURL(/\/today$/);
      await expect(page.locator("#main")).toBeFocused();
      await expect(hint(page)).toContainText(copy.hints.today);
      await expect(hint(page)).toBeVisible();
      // Focus moved without scrolling, and the hint is in the notices under Today's title row.
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      await expectHintUnderTitle(page);
      await expect(page.getByRole("navigation").first()).toBeAttached();
      await expect.poll(async () => (await stateOf(me.userId))?.intro).toBe("completed");

      // Stored on the server: a reload, and another device, do not show the intro again.
      await page.reload();
      await expect(hint(page)).toBeVisible();
      await expect(page.getByRole("heading", { name: copy.titles[0] })).toHaveCount(0);
    });
  }

  test(`${locale}: the profile step starts from the browser's time zone and saves what is typed; empty fields are left alone`, async ({ browser }) => {
    const context = await browser.newContext({ timezoneId: "America/New_York", baseURL: process.env.E2E_BASE_URL });
    const page = await context.newPage();
    const me = await signUp(context, { locale });
    await page.goto("/today");
    await buttons(page, locale).start.click();

    await expect(page.locator("#settings-time-zone")).toHaveValue("America/New_York");
    await expect.poll(async () => (await sql<{ timezone: string }[]>`SELECT timezone FROM profiles WHERE owner_id = ${me.userId}`)[0]?.timezone).toBe("America/New_York");
    await page.getByLabel(copy.height).fill("172.5");
    await page.getByLabel(copy.height).blur();
    await expect
      .poll(async () => (await sql<{ height_cm: string | null; birth_date: string | null; bmr_sex: string | null }[]>`SELECT height_cm::text, birth_date::text, bmr_sex FROM profiles WHERE owner_id = ${me.userId}`)[0])
      .toEqual({ height_cm: "172.5", birth_date: null, bmr_sex: null });
    await buttons(page, locale).next.click();
    await expect(heading(page)).toHaveText(copy.titles[2]);
    await context.close();
  });
}

test("390px: a profile field reached with Tab is scrolled clear of the sticky actions", async ({ page, context }) => {
  // A short phone screen, so fields in the middle of the step need scrolling (the last one is clear at the page end anyway).
  await page.setViewportSize({ width: 390, height: 600 });
  await signUp(context);
  await page.goto("/today");
  await buttons(page, "ja").start.click();
  await page.locator("#settings-time-zone").focus();
  const last = page.locator(".onb-profile input").last();
  let checked = 0;
  for (let i = 0; i < 12 && !(await last.evaluate((el) => el === document.activeElement)); i += 1) {
    await page.keyboard.press("Tab");
    const field = await page.evaluate(() => document.activeElement?.getBoundingClientRect().bottom ?? 0);
    const bar = await page.evaluate(() => document.querySelector(".onb-actions")!.getBoundingClientRect().top);
    expect(field).toBeLessThanOrEqual(bar);
    checked += 1;
  }
  await expect(last).toBeFocused();
  expect(checked).toBeGreaterThan(2);
});

test("a profile already saved keeps its time zone when the intro is shown again", async ({ browser }) => {
  const context = await browser.newContext({ timezoneId: "America/New_York", baseURL: process.env.E2E_BASE_URL });
  const page = await context.newPage();
  const me = await signUp(context);
  await sql`UPDATE profiles SET timezone = 'UTC', version = 2 WHERE owner_id = ${me.userId}`;
  await page.goto("/today");
  await buttons(page, "ja").start.click();
  await expect(page.getByLabel(COPY.ja.height)).toBeVisible();
  await expect(page.locator("#settings-time-zone")).toHaveValue("UTC");
  await page.waitForTimeout(300);
  expect((await sql<{ timezone: string; version: number }[]>`SELECT timezone, version FROM profiles WHERE owner_id = ${me.userId}`)[0]).toEqual({ timezone: "UTC", version: 2 });
  await context.close();
});

test.describe("Skip", () => {
  for (let step = 0; step < 5; step += 1) {
    test(`on step ${step + 1} ends the intro as skipped and opens the app where it was; it does not come back`, async ({ page, context }) => {
      const me = await signUp(context);
      await page.goto("/today");
      const b = buttons(page, "ja");
      for (let i = 0; i < step; i += 1) await (i === 0 ? b.start : b.next).click();
      await expect(heading(page)).toHaveText(COPY.ja.titles[step]!);
      await b.skip.click();
      await expect(page).toHaveURL(/\/today$/);
      await expect(hint(page)).toBeVisible();
      await expect.poll(async () => (await stateOf(me.userId))?.intro).toBe("skipped");
      await page.reload();
      await expect(hint(page)).toBeVisible();
      await expect(b.skip).toHaveCount(0);
    });
  }

  test("from any URL of the app: the intro shows there, and ending it opens that URL (a deep link is kept)", async ({ page, context }) => {
    await signUp(context);
    await page.goto("/meals/foods");
    await expect(heading(page)).toHaveText(COPY.ja.titles[0]);
    await buttons(page, "ja").skip.click();
    await expect(page).toHaveURL(/\/meals\/foods$/);
    await expect(hint(page)).toContainText(COPY.ja.hints.meals);
    await expectHintUnderTitle(page);
  });

  test("while offline: the app opens at once and the skip is sent when the connection returns", async ({ page, context }) => {
    const me = await signUp(context);
    await page.goto("/today");
    await expect(heading(page)).toHaveText(COPY.ja.titles[0]);
    await context.setOffline(true);
    await buttons(page, "ja").skip.click();
    await expect(hint(page)).toBeVisible();
    expect((await stateOf(me.userId))?.intro).toBe("pending");
    await context.setOffline(false);
    await expect.poll(async () => (await stateOf(me.userId))?.intro).toBe("skipped");
  });
});

test.describe("keyboard", () => {
  test("the whole intro is done with Tab and Enter; focus follows each step's heading", async ({ page, context }) => {
    const me = await signUp(context);
    await page.goto("/today");
    await expect(heading(page)).toHaveText(COPY.ja.titles[0]);

    /** Tabs forward until `name` is focused (at most 30 presses), then presses Enter. */
    const activate = async (name: string) => {
      for (let i = 0; i < 30; i += 1) {
        await page.keyboard.press("Tab");
        const focused = await page.evaluate(() => document.activeElement?.textContent?.trim());
        if (focused === name) {
          await page.keyboard.press("Enter");
          return;
        }
      }
      throw new Error(`${name} never got focus`);
    };

    await activate(COPY.ja.start);
    await expect(heading(page)).toBeFocused();
    await expect(heading(page)).toHaveText(COPY.ja.titles[1]);
    await activate(COPY.ja.next);
    await expect(heading(page)).toHaveText(COPY.ja.titles[2]);
    await activate(COPY.ja.back);
    await expect(heading(page)).toHaveText(COPY.ja.titles[1]);
    await expect(heading(page)).toBeFocused();
    await activate(COPY.ja.next);
    await activate(COPY.ja.next);
    await activate(COPY.ja.next);
    await expect(heading(page)).toHaveText(COPY.ja.titles[4]);
    await activate(COPY.ja.finish);
    await expect(page).toHaveURL(/\/today$/);
    await expect(page.locator("#main")).toBeFocused();
    await expect.poll(async () => (await stateOf(me.userId))?.intro).toBe("completed");

    // The hint is dismissed by keyboard too; focus goes back to the screen, not to the removed button.
    await activate(COPY.ja.dismiss.replace("ヒントを", ""));
    await expect(hint(page)).toHaveCount(0);
    await expect(page.locator("#main")).toBeFocused();
  });

  test("Skip is reached by keyboard from a step's heading (Shift+Tab)", async ({ page, context }) => {
    const me = await signUp(context);
    await page.goto("/today");
    await buttons(page, "ja").start.click();
    await expect(heading(page)).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(buttons(page, "ja").skip).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/today$/);
    await expect.poll(async () => (await stateOf(me.userId))?.intro).toBe("skipped");
  });
});

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("nothing animates in the intro, at the step changes, at its end or when a hint is dismissed", async ({ page, context }) => {
    await signUp(context);
    await page.goto("/today");
    const animations = () => page.evaluate(() => document.getAnimations().length);
    expect(await animations()).toBe(0);
    await buttons(page, "ja").start.click();
    expect(await animations()).toBe(0);
    await buttons(page, "ja").next.click();
    expect(await animations()).toBe(0);
    await buttons(page, "ja").skip.click();
    await expect(hint(page)).toBeVisible();
    expect(await animations()).toBe(0);
    await page.getByRole("button", { name: COPY.ja.dismiss }).click();
    await expect(hint(page)).toHaveCount(0);
    expect(await animations()).toBe(0);
  });
});

test.describe("area hints", () => {
  for (const locale of ["ja", "en"] as const) {
    test(`${locale}: each area shows its one hint on its first visit until it is dismissed; Settings has none`, async ({ page, context }) => {
      const me = await signUp(context, { locale });
      await sql`UPDATE onboarding_states SET intro = 'completed' WHERE owner_id = ${me.userId}`;
      const paths = { today: "/today", workouts: "/workouts", meals: "/meals", progress: "/progress" } as const;
      for (const [area, path] of Object.entries(paths) as [keyof typeof paths, string][]) {
        await page.goto(path);
        await expect(hint(page)).toHaveCount(1);
        await expect(hint(page)).toContainText(COPY[locale].hints[area]);
        await expect(hint(page)).toBeVisible();
        await expectHintUnderTitle(page);
      }
      // A screen inside an area carries the area's hint too.
      await page.goto("/workouts/history");
      await expect(hint(page)).toContainText(COPY[locale].hints.workouts);
      await expectHintUnderTitle(page);
      // The session screen (its own layout) too: a new user often enters Workouts there.
      await page.goto("/workouts");
      await page.getByRole("button", { name: locale === "en" ? "Start an empty session" : "空のセッションを開始", exact: true }).click();
      await expect(page).toHaveURL(/\/workouts\/sessions\/[^/]+$/);
      await expect(hint(page)).toContainText(COPY[locale].hints.workouts);
      await expectHintUnderTitle(page);
      await page.goto("/settings");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(hint(page)).toHaveCount(0);

      await page.goto("/meals");
      await page.getByRole("button", { name: COPY[locale].dismiss }).click();
      await expect(hint(page)).toHaveCount(0);
      await expect(page.locator("#main")).toBeFocused();
      await expect.poll(async () => (await stateOf(me.userId))?.dismissed_hints).toEqual(["meals"]);
      await page.reload();
      await expect(page.locator(".ml-header, h1").first()).toBeVisible();
      await expect(hint(page)).toHaveCount(0);
      await page.goto("/today");
      await expect(hint(page)).toContainText(COPY[locale].hints.today);
    });
  }

  test("a hint dismissed on one device is not shown on another", async ({ page, context, browser }) => {
    const me = await signUp(context);
    await sql`UPDATE onboarding_states SET intro = 'skipped' WHERE owner_id = ${me.userId}`;
    await page.goto("/progress");
    await page.getByRole("button", { name: COPY.ja.dismiss }).click();
    await expect.poll(async () => (await stateOf(me.userId))?.dismissed_hints).toEqual(["progress"]);

    const other = await browser.newContext({ baseURL: process.env.E2E_BASE_URL });
    await signInAgain(other, me.userId);
    const second = await other.newPage();
    await second.goto("/progress");
    await expect(second.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(hint(second)).toHaveCount(0);
    await second.goto("/today");
    await expect(hint(second)).toBeVisible();
    await other.close();
  });

  for (const width of [320, 344, 360, 390, 1280]) {
    test(`en ${width}px: the hint and its button fit the screen`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      const me = await signUp(context, { locale: "en" });
      await sql`UPDATE onboarding_states SET intro = 'completed' WHERE owner_id = ${me.userId}`;
      await page.goto("/progress");
      await expect(hint(page)).toBeVisible();
      await expectNoHorizontalOverflow(page);
      const button = page.getByRole("button", { name: COPY.en.dismiss });
      expect(await button.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    });
  }

  test("an account made before onboarding sees no intro and no hints", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/today");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("navigation").first()).toBeAttached();
    await expect(hint(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: COPY.ja.skip })).toHaveCount(0);
  });
});

test.describe("replay from Settings", () => {
  for (const locale of ["ja", "en"] as const) {
    test(`${locale}: shows the intro again and every hint again`, async ({ page, context }) => {
      const me = await signUp(context, { locale });
      await sql`UPDATE onboarding_states SET intro = 'completed', dismissed_hints = ARRAY['today', 'workouts', 'meals', 'progress'] WHERE owner_id = ${me.userId}`;
      await page.goto("/settings");
      await page.getByRole("button", { name: COPY[locale].replay }).click();

      await expect(heading(page)).toHaveText(COPY[locale].titles[0]);
      await expect(page.getByRole("navigation")).toHaveCount(0);
      expect(await stateOf(me.userId)).toEqual({ intro: "pending", dismissed_hints: [] });
      await buttons(page, locale).start.click();
      for (let i = 0; i < 3; i += 1) await buttons(page, locale).next.click();
      await buttons(page, locale).finish.click();

      // Back where it was replayed from; every hint shows again in its area.
      await expect(page).toHaveURL(/\/settings$/);
      await expect(page.getByRole("button", { name: COPY[locale].replay })).toBeVisible();
      await expect.poll(async () => (await stateOf(me.userId))?.intro).toBe("completed");
      await page.goto("/today");
      await expect(hint(page)).toContainText(COPY[locale].hints.today);
    });
  }

  test("a replay that cannot be sent says so and is sent again with Retry", async ({ page, context }) => {
    const me = await signUp(context);
    await sql`UPDATE onboarding_states SET intro = 'completed' WHERE owner_id = ${me.userId}`;
    await page.goto("/settings");
    const replay = page.getByRole("button", { name: COPY.ja.replay });
    await expect(replay).toBeVisible();
    await context.setOffline(true);
    await replay.click();
    const status = page.locator(".onb-replay .ui-save-status");
    await expect(status).toHaveAttribute("data-state", /networkError|retrying/);
    expect((await stateOf(me.userId))?.intro).toBe("completed");
    await context.setOffline(false);
    await expect(heading(page)).toHaveText(COPY.ja.titles[0]);
    expect((await stateOf(me.userId))?.intro).toBe("pending");
  });
});
