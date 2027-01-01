import { randomUUID } from "node:crypto";

import type { Page, Request, Route } from "@playwright/test";
import postgres from "postgres";

import { adminUrl } from "../../support/test-database";
import { expect, test } from "../fixtures";
import { signIn, signInAgain, signUp } from "../support/login";

/**
 * First-run onboarding (spec 4.5; ONB-2, ONB-4) against the production build: the five-step intro after the
 * first sign-up (what you will log with your own maps, the two try-it samples in the order the answer gives,
 * the time zone, then the sample map and the first record), Skip on every step, one dismissible first-visit
 * hint per area, the state and the answer stored per user on the server, and the replay in Settings.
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

// The owner's default zone: the time-zone step has nothing to suggest unless a test says otherwise.
test.use({ timezoneId: "Asia/Tokyo" });

type Locale = "ja" | "en";
type Focus = "workouts" | "meals" | "both";

const NB = String.fromCharCode(160);

const COPY = {
  ja: {
    titles: {
      welcome: "セットも食事も、数秒で記録",
      tryWorkout: `セットは、その場で 1${NB}行ずつ`,
      tryMeal: "食べたものは、今日の合計に",
      timeZone: `1${NB}日の区切りを確認`,
      finish: `記録した日が、1${NB}マスずつ埋まる`,
    },
    focus: { workouts: "ワークアウト", meals: "食事", both: "両方" },
    question: "主に記録するもの",
    sampleLine: "見本です(保存されません)",
    sample: "見本",
    start: "はじめる",
    next: "次へ",
    back: "戻る",
    skip: "スキップ",
    later: "あとで記録する",
    startSession: "空のセッションを開始",
    recordMeal: "食事を記録",
    change: "変更",
    group: "最初の記録",
    resume: "セッションを再開",
    conflictTitle: "進行中のセッションがあります",
    mapTitles: { workouts: "ワークアウトの継続", meals: "食事の継続" },
    hints: {
      workouts: "「記録」からセッションを始め、セットを追加します",
      meals: "日付の食事区分に、食品やメニューを追加します",
      progress: "期間を切り替えて、推移と継続マップを見比べます",
    },
    dismiss: "ヒントを閉じる",
    replay: "ガイドとヒントをもう一度表示",
    timeZone: "タイムゾーン",
  },
  en: {
    titles: {
      welcome: "Log a set or a meal in seconds",
      tryWorkout: "Log each set as you go",
      tryMeal: "What you eat adds up for the day",
      timeZone: "Check when your day starts",
      finish: "Each day you log fills a square",
    },
    focus: { workouts: "Workouts", meals: "Meals", both: "Both" },
    question: "What will you log most?",
    sampleLine: "Sample only, nothing is saved.",
    sample: "Sample",
    start: "Start",
    next: "Next",
    back: "Back",
    skip: "Skip",
    later: "Log later",
    startSession: "Start an empty session",
    recordMeal: "Log a meal",
    change: "Change",
    group: "Your first record",
    resume: "Resume session",
    conflictTitle: "A session is in progress",
    mapTitles: { workouts: "Workout consistency", meals: "Meal consistency" },
    hints: {
      workouts: "Start a session from Log, then add your sets.",
      meals: "Add foods or menus to a meal of the day.",
      progress: "Switch the period to compare your trends.",
    },
    dismiss: "Dismiss tip",
    replay: "Show the guide and tips again",
    timeZone: "Time zone",
  },
} as const;

type StepName = keyof (typeof COPY)["ja"]["titles"];
/**
 * Step 1's options with each one checked in turn: every label stays one line inside its option with 6px or more on
 * each side (never split inside a word, as 「ワークアウ / ト」 was, never touching the border) and the ✓ of the
 * checked one never covers it.
 */
async function expectFocusLabelsWhole(page: Page) {
  for (const radio of await page.getByRole("radio").all()) {
    await radio.check();
    const broken = await page.locator(".onb-focus__option").evaluateAll((options) =>
      options.flatMap((option) => {
        const label = option.querySelector<HTMLElement>(":scope > span:last-child")!;
        // The label is a flex item (one box however it wraps): its text's line boxes count the lines.
        const range = document.createRange();
        range.selectNodeContents(label);
        const lines = new Set([...range.getClientRects()].map((line) => Math.round(line.top)));
        const box = option.getBoundingClientRect();
        const text = range.getBoundingClientRect();
        const mark = option.querySelector(".onb-focus__mark")?.getBoundingClientRect();
        const covered = mark !== undefined && mark.left < text.right && text.left < mark.right && mark.top < text.bottom && text.top < mark.bottom;
        // At least 6px between the label and each side of its option, at every width from 320px.
        const outside = text.left - box.left < 6 || box.right - text.right < 6;
        return lines.size !== 1 || outside || covered ? [`${label.textContent}: ${lines.size} lines${outside ? ", outside" : ""}${covered ? ", covered" : ""}`] : [];
      }),
    );
    expect(broken, await radio.getAttribute("value") ?? "").toEqual([]);
  }
}

/**
 * The 見本 / Sample chip: muted text on a --color-line-strong outline, in sentence case as written (final.md
 * §1), not the filled uppercase status badge.
 */
async function expectSampleChip(page: Page, text: string) {
  const chip = page.locator(".onb-preview .ui-badge").filter({ hasText: text });
  await expect(chip).toHaveCount(1);
  const look = await chip.evaluate((el) => {
    const style = getComputedStyle(el);
    const probe = document.createElement("span");
    probe.style.color = "var(--color-line-strong)";
    el.append(probe);
    const line = getComputedStyle(probe).color;
    probe.remove();
    return { transform: style.textTransform, background: style.backgroundColor, shadow: style.boxShadow, line, rendered: (el as HTMLElement).innerText };
  });
  expect(look.transform).toBe("none");
  expect(look.rendered).toBe(text);
  expect(look.background).toBe("rgba(0, 0, 0, 0)");
  expect(look.shadow).toContain(look.line);
}

/** The five steps in the order the answer gives (Meals puts the meal sample first; anything else the workout one). */
const orderFor = (focus: Focus | null): StepName[] =>
  focus === "meals" ? ["welcome", "tryMeal", "tryWorkout", "timeZone", "finish"] : ["welcome", "tryWorkout", "tryMeal", "timeZone", "finish"];

type Row = { intro: string; dismissed_hints: string[]; focus: string | null };

async function stateOf(owner: string): Promise<Row | undefined> {
  const [row] = await sql<Row[]>`SELECT intro, dismissed_hints, focus FROM onboarding_states WHERE owner_id = ${owner}`;
  return row;
}

async function activeSessions(owner: string): Promise<number> {
  const [row] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM workout_sessions WHERE owner_id = ${owner} AND status = 'active'`;
  return row!.n;
}

const heading = (page: Page) => page.getByRole("heading", { level: 1 });
/** The area hint (other notes on the screens, such as disclaimers, are not it). */
const hint = (page: Page) => page.locator("#main").getByRole("note", { name: /^(ヒント|Tip)$/ });
/** Today's hint: the 最初の記録 card (ONB-7; its own spec is tests/e2e/today/first-records.spec.ts). */
const todayCard = (page: Page) => page.locator("#main").getByRole("region", { name: /^(最初の記録|First records)$/ });
const actionRow = (page: Page) => page.locator(".onb-actions");
const preview = (page: Page) => page.locator(".onb-preview");

/** The intro's buttons (the step's own, the bar's, and Skip in its top row). */
function buttons(page: Page, locale: Locale) {
  const copy = COPY[locale];
  const named = (name: string) => page.getByRole("button", { name, exact: true });
  return {
    start: named(copy.start),
    next: named(copy.next),
    back: named(copy.back),
    skip: named(copy.skip),
    later: named(copy.later),
    startSession: named(copy.startSession),
    recordMeal: named(copy.recordMeal),
    change: named(copy.change),
  };
}

/** Answers step 1 (or leaves it unanswered) and walks with Next to `step` (a step name), checking each heading. */
async function walkTo(page: Page, locale: Locale, step: StepName, focus: Focus | null = null) {
  const b = buttons(page, locale);
  await expect(heading(page)).toHaveText(COPY[locale].titles.welcome);
  if (focus) await page.getByRole("radio", { name: COPY[locale].focus[focus], exact: true }).check();
  const order = orderFor(focus);
  for (let i = 1; i <= order.indexOf(step); i += 1) {
    await (i === 1 ? b.start : b.next).click();
    await expect(heading(page)).toHaveText(COPY[locale].titles[order[i]!]);
  }
}

/** The request that ends the intro, with its JSON body. */
function introEnding(page: Page): Promise<Request> {
  return page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/v1/onboarding/intro"));
}

/** Thumb reach on a 390 × 844 phone: the button sits in the bottom quarter of the screen, inside it (DESIGN.md Layout). */
async function expectInThumbReach(page: Page, button: ReturnType<Page["getByRole"]>) {
  const box = (await button.boundingBox())!;
  expect(box.y + box.height).toBeGreaterThan(844 * 0.75);
  expect(box.y + box.height).toBeLessThanOrEqual(844);
}

/** The hint (Today's card) sits in the screen's notices, under its title row (DESIGN.md frame order), not above the title. */
async function expectHintUnderTitle(page: Page, note = hint(page)) {
  const title = (await page.locator("#main h1").first().boundingBox())!;
  expect((await note.boundingBox())!.y).toBeGreaterThanOrEqual(title.y + title.height);
}

/** No element is wider than the page (DESIGN.md Layout; lessons: 320–390px and the longest locale). */
async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

/** Every intro map ends within one week (one 14px column) of its container's right edge, and none overflows it. */
async function expectMapsFit(page: Page) {
  const fits = page.locator(".onb .ui-grid-fit");
  await expect(fits.first().locator(".ui-grid")).toBeVisible();
  for (const fit of await fits.all()) {
    const slack = await fit.evaluate((box) => box.getBoundingClientRect().width - box.querySelector(".ui-grid")!.getBoundingClientRect().width);
    expect(slack).toBeGreaterThanOrEqual(0);
    expect(slack).toBeLessThan(14);
  }
}

/** The colour `token` (a custom property) resolves to on this page, as computed colours read. */
const colorOf = (page: Page, token: string) =>
  page.evaluate((token) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${token})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);

/** The maps step 1 shows: each one's kind and the colour of today's ring. */
async function mapsShown(page: Page) {
  const maps = page.locator(".onb-preview .onb-map");
  await expect(maps.first().locator(".ui-grid__mark[data-today]")).toBeVisible();
  return Promise.all(
    (await maps.all()).map(async (map) => ({
      kind: await map.getAttribute("data-kind"),
      ring: await map.locator(".ui-grid__mark[data-today]").evaluate((mark) => getComputedStyle(mark).color),
    })),
  );
}

/**
 * The animations running now (a finished one that holds its end state is not running), with when each ends
 * (delay + duration, ms from its start). Moments are CSS animations; `all` counts transitions too (a pressed
 * button's productive feedback, off under reduced motion).
 */
const animations = (page: Page, { all = false } = {}) =>
  page.evaluate((all) =>
    document.getAnimations().filter((animation) => animation.playState !== "finished" && (all || animation instanceof CSSAnimation)).map((animation) => ({
      name: animation instanceof CSSAnimation ? animation.animationName : animation.constructor.name,
      end: Number(animation.effect?.getComputedTiming().endTime ?? 0),
    })),
  all);

for (const locale of ["ja", "en"] as const) {
  const copy = COPY[locale];
  for (const width of [390, 1280]) {
    // The title is the one spec-coverage.md cites (17.4-8): welcome, the try-it steps, the time zone and the last step, unanswered.
    test(`${locale} ${width}px: the first sign-up walks the five intro steps unanswered, then lands on Today with its hint`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      const me = await signUp(context, { locale });
      await page.goto("/today");
      const b = buttons(page, locale);

      // The intro takes the place of the app: no navigation, no Today screen behind it.
      await expect(heading(page)).toHaveText(copy.titles.welcome);
      await expect(page.getByText("1 / 5")).toBeVisible();
      await expect(page.getByRole("navigation")).toHaveCount(0);
      await expect(b.back).toHaveCount(0);
      await expect(b.skip).toBeVisible();
      // Nothing is preselected, and Start is enabled.
      await expect(page.getByRole("group", { name: copy.question })).toBeVisible();
      for (const radio of await page.getByRole("radio").all()) await expect(radio).not.toBeChecked();
      await expect(page.getByRole("radio")).toHaveCount(3);
      await expect(b.start).toBeEnabled();
      await expectNoHorizontalOverflow(page);
      if (width === 390) await expectInThumbReach(page, b.start);

      const order = orderFor(null);
      for (let step = 1; step < 5; step += 1) {
        await (step === 1 ? b.start : b.next).click();
        await expect(heading(page)).toHaveText(copy.titles[order[step]!]);
        await expect(heading(page)).toBeFocused();
        await expect(page.getByText(`${step + 1} / 5`)).toBeVisible();
        await expect(b.skip).toBeVisible();
        await expect(b.back).toBeVisible();
        await expectNoHorizontalOverflow(page);
        if (step === 1) {
          // Back from the second step shows the first at rest, focus on its heading; then on again.
          await b.back.click();
          await expect(heading(page)).toHaveText(copy.titles.welcome);
          await expect(heading(page)).toBeFocused();
          await b.start.click();
          await expect(heading(page)).toHaveText(copy.titles[order[1]!]);
          await expect(heading(page)).toBeFocused();
        }
        if (step === 1 || step === 2) {
          // The try-it steps: heading, the sample line, the Sample chip and a preview whose one control is the sample's
          // add (ONB-6, tests/e2e/onboarding/try-it.spec.ts).
          await expect(page.locator(".onb-body")).toHaveText(copy.sampleLine);
          await expect(preview(page).getByText(copy.sample, { exact: true })).toBeVisible();
          await expectSampleChip(page, copy.sample);
          await expect(preview(page).getByRole("button")).toHaveCount(1);
          await expect(preview(page).locator(".onb-try__add")).toBeVisible();
        }
        if (width === 390 && step < 4) await expectInThumbReach(page, b.next);
      }
      // The last step: its bar holds only Back.
      await expect(b.next).toHaveCount(0);
      await expect(actionRow(page).getByRole("button")).toHaveCount(1);
      await expect(actionRow(page).getByRole("button")).toHaveText(copy.back);
      if (width === 390) await expectInThumbReach(page, b.back);

      const ending = introEnding(page);
      await b.later.click();
      // Log later ends the round as completed and stays where the intro was shown.
      expect((await ending).postDataJSON()).toEqual({ outcome: "completed", round: expect.any(String) });
      await expect(page).toHaveURL(/\/today$/);
      await expect(page.locator("#main")).toBeFocused();
      await expect(todayCard(page)).toBeVisible();
      await expect(hint(page)).toHaveCount(0);
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      await expectHintUnderTitle(page, todayCard(page));
      await expect.poll(async () => await stateOf(me.userId)).toMatchObject({ intro: "completed", focus: null });

      // Stored on the server: a reload does not show the intro again.
      await page.reload();
      await expect(todayCard(page)).toBeVisible();
      await expect(page.getByRole("heading", { name: copy.titles.welcome })).toHaveCount(0);
    });
  }

  test(`${locale}: the order follows the answer (Meals puts the meal sample at 2; Workouts and Both the workout one) and the answer is stored`, async ({ page, context }) => {
    for (const focus of ["meals", "workouts", "both"] as const) {
      const me = await signUp(context, { locale });
      await page.goto("/today");
      await walkTo(page, locale, "finish", focus);
      const ending = introEnding(page);
      await buttons(page, locale).later.click();
      expect((await ending).postDataJSON()).toEqual({ outcome: "completed", round: expect.any(String), focus });
      await expect.poll(async () => (await stateOf(me.userId))?.focus).toBe(focus);
    }
  });

  test(`${locale}: the maps of step 1 follow the answer: none or Both two, Workouts one green, Meals one sky`, async ({ page, context }) => {
    await signUp(context, { locale });
    await page.goto("/today");
    await expect(heading(page)).toHaveText(copy.titles.welcome);
    const green = await colorOf(page, "--color-workout");
    const sky = await colorOf(page, "--color-meal");
    expect(green).not.toBe(sky);
    const both = [
      { kind: "workouts", ring: green },
      { kind: "meals", ring: sky },
    ];
    expect(await mapsShown(page)).toEqual(both);
    await expect(preview(page).getByText(copy.mapTitles.workouts, { exact: true })).toBeVisible();
    await expect(preview(page).getByText(copy.mapTitles.meals, { exact: true })).toBeVisible();
    const radio = (focus: Focus) => page.getByRole("radio", { name: copy.focus[focus], exact: true });
    await radio("workouts").check();
    await expect(preview(page).locator(".onb-map")).toHaveCount(1);
    expect(await mapsShown(page)).toEqual([{ kind: "workouts", ring: green }]);
    await radio("meals").check();
    await expect(preview(page).locator(".onb-map")).toHaveCount(1);
    expect(await mapsShown(page)).toEqual([{ kind: "meals", ring: sky }]);
    await radio("both").check();
    await expect(preview(page).locator(".onb-map")).toHaveCount(2);
    expect(await mapsShown(page)).toEqual(both);
    // The checked option says so in text (a leading mark), not by colour alone.
    await expect(page.locator(".onb-focus__option").filter({ has: radio("both") })).toContainText("✓");
    await expect(page.locator(".onb-focus__option").filter({ has: radio("meals") })).not.toContainText("✓");
  });
}

test("step 1: the options are one tab stop; the arrow keys move and select; the focus ring is the standard outline", async ({ page, context }) => {
  await signUp(context);
  await page.goto("/today");
  await expect(heading(page)).toHaveText(COPY.ja.titles.welcome);
  const radio = (focus: Focus) => page.getByRole("radio", { name: COPY.ja.focus[focus], exact: true });
  await heading(page).focus();
  // Nothing checked: the first option is the tab stop.
  await page.keyboard.press("Tab");
  await expect(radio("workouts")).toBeFocused();
  await expect(radio("workouts")).not.toBeChecked();
  const option = page.locator(".onb-focus__option").filter({ has: radio("workouts") });
  expect(await option.evaluate((el) => [getComputedStyle(el).outlineStyle, getComputedStyle(el).outlineWidth])).toEqual(["solid", "2px"]);
  await page.keyboard.press("ArrowRight");
  await expect(radio("meals")).toBeFocused();
  await expect(radio("meals")).toBeChecked();
  await page.keyboard.press("ArrowRight");
  await expect(radio("both")).toBeFocused();
  await expect(radio("both")).toBeChecked();
  await expect(radio("meals")).not.toBeChecked();
  await page.keyboard.press("ArrowLeft");
  await expect(radio("meals")).toBeChecked();
  // One tab stop: Tab leaves the group, Shift+Tab comes back to the checked option.
  await page.keyboard.press("Tab");
  await expect(page.getByRole("radio").filter({ has: page.locator(":focus") })).toHaveCount(0);
  expect(await page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.type)).not.toBe("radio");
  await page.keyboard.press("Shift+Tab");
  await expect(radio("meals")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(radio("meals")).toBeChecked();
});

test("the replay preselects the stored answer, and its order follows it", async ({ page, context }) => {
  const me = await signUp(context);
  await sql`UPDATE onboarding_states SET intro = 'completed', focus = 'meals' WHERE owner_id = ${me.userId}`;
  await page.goto("/settings/guide");
  await page.getByRole("button", { name: COPY.ja.replay }).click();
  await expect(heading(page)).toHaveText(COPY.ja.titles.welcome);
  await expect(page.getByRole("radio", { name: COPY.ja.focus.meals, exact: true })).toBeChecked();
  expect(await mapsShown(page)).toEqual([{ kind: "meals", ring: await colorOf(page, "--color-meal") }]);
  await buttons(page, "ja").start.click();
  await expect(heading(page)).toHaveText(COPY.ja.titles.tryMeal);
});

/**
 * Step 1 shows the owner's own maps (spec 4.5-3, GAP-17): a new account's are empty, and a replay for an account
 * with records shows those days at the levels the contributions API returns, in the map(s) the answer selects.
 */
test.describe("step 1: the owner's own maps", () => {
  type ApiDay = { date: string; level: number };
  type ApiContributions = { today: string; workouts: ApiDay[]; meals: ApiDay[] };

  /** Every square of the step's map of `kind` as date → level (the fitted grid, today the last cell). */
  async function levelsShown(page: Page, kind: "workouts" | "meals"): Promise<Record<string, string>> {
    const map = preview(page).locator(`.onb-map[data-kind="${kind}"]`);
    await expect(map.locator(".ui-grid__mark[data-today]")).toBeVisible();
    return map.locator(".ui-grid__mark[data-date]").evaluateAll((marks) =>
      Object.fromEntries(marks.map((mark) => [mark.getAttribute("data-date")!, mark.getAttribute("data-level")!])),
    );
  }

  /** The levels the API gives for the shown days (a day it does not list is 0). */
  const expected = (shown: Record<string, string>, days: ApiDay[]) => {
    const levels = new Map(days.map((day) => [day.date, String(day.level)]));
    return Object.fromEntries(Object.keys(shown).map((date) => [date, levels.get(date) ?? "0"]));
  };

  const shift = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

  /**
   * A completed session started on `day` (noon UTC, or a minute ago for today so it is never in the future) with
   * `sets` working sets, written as another device leaves it.
   */
  async function completedSession(ownerId: string, day: string, sets: number, { now = false } = {}) {
    const start = now ? new Date(Date.now() - 120_000).toISOString() : `${day}T03:00:00Z`;
    const end = now ? new Date(Date.now() - 60_000).toISOString() : `${day}T04:00:00Z`;
    const [exercise] = await sql<{ id: string }[]>`
      INSERT INTO exercises (owner_id, name, category, equipment, record_mode) VALUES (${ownerId}, ${`GAP17 ${day}`}, 'chest', 'barbell', 'weighted') RETURNING id`;
    const [session] = await sql<{ id: string }[]>`
      INSERT INTO workout_sessions (owner_id, name, status, started_at, ended_at)
      VALUES (${ownerId}, 'GAP17', 'completed', ${start}, ${end}) RETURNING id`;
    const [entry] = await sql<{ id: string }[]>`
      INSERT INTO workout_session_exercises (owner_id, session_id, exercise_id, position, name_snapshot, record_mode_snapshot, side_multiplier_snapshot)
      VALUES (${ownerId}, ${session!.id}, ${exercise!.id}, 0, 'GAP17', 'weighted', 1) RETURNING id`;
    for (let position = 0; position < sets; position += 1) {
      await sql`INSERT INTO workout_sets (owner_id, session_exercise_id, position, weight_kg, reps) VALUES (${ownerId}, ${entry!.id}, ${position}, 60, 8)`;
    }
  }

  /** One food entry per meal slot on `day`, through the real API. */
  async function logMeals(page: Page, day: string, meals: string[]) {
    const foods = await (await page.request.get("/api/v1/foods")).json();
    for (const meal of meals) {
      const response = await page.request.post("/api/v1/food-entries", {
        headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() },
        data: { foodId: foods.items[0].id, localDate: day, meal, quantity: 100 },
      });
      expect(response.ok(), `food entry: ${response.status()}`).toBe(true);
    }
  }

  const contributions = async (page: Page): Promise<ApiContributions> => {
    const response = await page.request.get("/api/v1/contributions");
    expect(response.status()).toBe(200);
    return response.json();
  };

  for (const locale of ["ja", "en"] as const) {
    test(`${locale}: a new account's maps are empty (every square level 0) whatever the answer`, async ({ page, context }) => {
      await signUp(context, { locale });
      await page.goto("/today");
      await expect(heading(page)).toHaveText(COPY[locale].titles.welcome);
      const radio = (focus: Focus) => page.getByRole("radio", { name: COPY[locale].focus[focus], exact: true });
      for (const [focus, kinds] of [
        [null, ["workouts", "meals"]],
        ["workouts", ["workouts"]],
        ["meals", ["meals"]],
        ["both", ["workouts", "meals"]],
      ] as const) {
        if (focus) await radio(focus).check();
        await expect(preview(page).locator(".onb-map")).toHaveCount(kinds.length);
        for (const kind of kinds) {
          const shown = await levelsShown(page, kind);
          // The fitted map holds whole weeks: a phone's is still more than a month of squares.
          expect(Object.keys(shown).length, kind).toBeGreaterThan(30);
          expect(new Set(Object.values(shown)), `${focus} ${kind}`).toEqual(new Set(["0"]));
        }
      }
    });
  }

  for (const width of [390, 1280]) {
    test(`${width}px: a replay shows the seeded days at the API's levels, in the map(s) the answer selects`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      const me = await signUp(context, { introSkipped: true });
      const day = (await contributions(page)).today;
      // Different days and levels per kind, so a map drawn from the other kind's data (or a sample) differs.
      await completedSession(me.userId, shift(day, -3), 5);
      await completedSession(me.userId, shift(day, -10), 1);
      await completedSession(me.userId, day, 13, { now: true });
      await logMeals(page, day, ["breakfast", "lunch"]);
      await logMeals(page, shift(day, -5), ["dinner"]);
      await logMeals(page, shift(day, -3), ["breakfast", "lunch", "dinner", "snack"]);
      const api = await contributions(page);
      expect(api.workouts.map(({ date, level }) => [date, level]).sort()).toEqual([[shift(day, -10), 1], [shift(day, -3), 2], [day, 4]].sort());
      expect(api.meals.map(({ date, level }) => [date, level]).sort()).toEqual([[shift(day, -5), 1], [shift(day, -3), 4], [day, 2]].sort());

      await page.goto("/settings/guide");
      await page.getByRole("button", { name: COPY.ja.replay }).click();
      await expect(heading(page)).toHaveText(COPY.ja.titles.welcome);
      const radio = (focus: Focus) => page.getByRole("radio", { name: COPY.ja.focus[focus], exact: true });
      for (const [focus, kinds] of [
        [null, ["workouts", "meals"]],
        ["workouts", ["workouts"]],
        ["meals", ["meals"]],
        ["both", ["workouts", "meals"]],
      ] as const) {
        if (focus) await radio(focus).check();
        await expect(preview(page).locator(".onb-map")).toHaveCount(kinds.length);
        for (const kind of kinds) {
          const shown = await levelsShown(page, kind);
          // Every seeded day is in view, so each one is compared.
          for (const seeded of api[kind]) expect(shown, `${kind} ${seeded.date}`).toHaveProperty([seeded.date]);
          expect(shown, `${focus} ${kind}`).toEqual(expected(shown, api[kind]));
        }
      }
    });
  }
});

/**
 * The intro never asks for height, birth date, BMR sex or activity factor (spec 4.5-11, GAP-17): no step renders
 * a field for them, and after either ending they are still unset in the database.
 */
test.describe("no profile fields in the intro", () => {
  const FIELDS = ["heightCm", "birthDate", "bmrSex", "activityFactor"] as const;
  const LABELS = {
    ja: { heightCm: "身長", birthDate: "生年月日", bmrSex: "BMR 計算用の性別", activityFactor: "活動係数" },
    en: { heightCm: "Height", birthDate: "Date of birth", bmrSex: "Sex for BMR", activityFactor: "Activity factor" },
  } as const;

  /**
   * Per profile field, how many controls on the page are for it: a field or group labelled with its Settings
   * label, or an input, select or textarea whose name or id names it (the Settings ids included).
   */
  async function profileControls(page: Page, locale: Locale): Promise<Record<(typeof FIELDS)[number], number>> {
    const names: Record<(typeof FIELDS)[number], RegExp> = {
      heightCm: /height/i,
      birthDate: /birth/i,
      bmrSex: /bmr|sex/i,
      activityFactor: /activity/i,
    };
    const counts = {} as Record<(typeof FIELDS)[number], number>;
    for (const field of FIELDS) {
      const label = LABELS[locale][field];
      const labelled =
        (await page.getByLabel(label).count()) +
        (await page.getByRole("group", { name: label }).count()) +
        (await page.getByRole("radiogroup", { name: label }).count());
      const named = await page.locator("input, select, textarea").evaluateAll(
        (controls, source) => controls.filter((control) => new RegExp(source, "i").test(`${control.getAttribute("name") ?? ""} ${control.id}`)).length,
        names[field].source,
      );
      counts[field] = labelled + named;
    }
    return counts;
  }

  const none = Object.fromEntries(FIELDS.map((field) => [field, 0]));

  type ProfileRow = { height_cm: string | null; birth_date: string | null; bmr_sex: string | null; activity_factor: string | null };
  const profileOf = async (owner: string) =>
    (await sql<ProfileRow[]>`SELECT height_cm::text, birth_date::text, bmr_sex, activity_factor::text FROM profiles WHERE owner_id = ${owner}`)[0];

  for (const locale of ["ja", "en"] as const) {
    for (const ending of ["completed", "skipped"] as const) {
      test(`${locale}, ${ending}: no step renders a profile field, and the four stay unset`, async ({ page, context }) => {
        const me = await signUp(context, { locale });
        // The detector finds each field where it is: Settings (checked first, so a zero below means absent).
        await sql`UPDATE onboarding_states SET intro = 'skipped' WHERE owner_id = ${me.userId}`;
        await page.goto("/settings/metabolism");
        await expect(page.getByLabel(locale === "ja" ? "活動係数(任意)" : "Activity factor (optional)", { exact: true })).toBeVisible();
        const inSettings = await profileControls(page, locale);
        for (const field of FIELDS) expect(inSettings[field], `Settings ${field}`).toBeGreaterThan(0);
        await sql`UPDATE onboarding_states SET intro = 'pending' WHERE owner_id = ${me.userId}`;

        await page.goto("/today");
        const b = buttons(page, locale);
        const order = orderFor(null);
        for (const [index, step] of order.entries()) {
          if (index > 0) await (index === 1 ? b.start : b.next).click();
          await expect(heading(page)).toHaveText(COPY[locale].titles[step]);
          // Each step's own content is in before the absence is read.
          if (step === "welcome" || step === "finish") await expect(preview(page).locator(".ui-grid__mark[data-today]").first()).toBeVisible();
          if (step === "tryWorkout" || step === "tryMeal") await expect(preview(page).locator(".onb-try__add")).toBeVisible();
          if (step === "timeZone") {
            await expect(page.locator(".onb-tz__row")).toBeVisible();
            expect(await profileControls(page, locale), step).toEqual(none);
            // Change opens the Settings time-zone field in place: still none of the four.
            await b.change.click();
            await expect(page.locator("#settings-time-zone")).toBeVisible();
          }
          expect(await profileControls(page, locale), step).toEqual(none);
        }

        const done = introEnding(page);
        await (ending === "completed" ? b.later : b.skip).click();
        expect((await done).postDataJSON()).toMatchObject({ outcome: ending });
        await expect.poll(async () => (await stateOf(me.userId))?.intro).toBe(ending);
        expect(await profileOf(me.userId)).toEqual({ height_cm: null, birth_date: null, bmr_sex: null, activity_factor: null });
      });
    }
  }
});

test.describe("Skip", () => {
  for (const [step, name] of orderFor(null).entries()) {
    test(`on step ${step + 1} ends the intro as skipped and opens the app where it was; it does not come back`, async ({ page, context }) => {
      const me = await signUp(context);
      await page.goto("/today");
      await walkTo(page, "ja", name);
      const ending = introEnding(page);
      await buttons(page, "ja").skip.click();
      expect((await ending).postDataJSON()).toEqual({ outcome: "skipped", round: expect.any(String) });
      await expect(page).toHaveURL(/\/today$/);
      await expect(todayCard(page)).toBeVisible();
      await expect.poll(async () => (await stateOf(me.userId))?.intro).toBe("skipped");
      await page.reload();
      await expect(todayCard(page)).toBeVisible();
      await expect(buttons(page, "ja").skip).toHaveCount(0);
    });
  }

  test("a skip after answering stores the answer with it", async ({ page, context }) => {
    const me = await signUp(context);
    await page.goto("/today");
    await walkTo(page, "ja", "tryWorkout", "workouts");
    await buttons(page, "ja").skip.click();
    await expect.poll(async () => await stateOf(me.userId)).toMatchObject({ intro: "skipped", focus: "workouts" });
  });

  test("from any URL of the app: the intro shows there, and ending it opens that URL (a deep link is kept)", async ({ page, context }) => {
    await signUp(context);
    await page.goto("/meals/foods");
    await expect(heading(page)).toHaveText(COPY.ja.titles.welcome);
    await buttons(page, "ja").skip.click();
    await expect(page).toHaveURL(/\/meals\/foods$/);
    await expect(hint(page)).toContainText(COPY.ja.hints.meals);
    await expectHintUnderTitle(page);
  });

  test("while offline: the app opens at once and the skip is sent when the connection returns", async ({ page, context }) => {
    const me = await signUp(context);
    await page.goto("/today");
    await expect(heading(page)).toHaveText(COPY.ja.titles.welcome);
    await context.setOffline(true);
    await buttons(page, "ja").skip.click();
    await expect(todayCard(page)).toBeVisible();
    expect((await stateOf(me.userId))?.intro).toBe("pending");
    await context.setOffline(false);
    await expect.poll(async () => (await stateOf(me.userId))?.intro).toBe("skipped");
  });
});

test.describe("step 4: the time zone", () => {
  for (const locale of ["ja", "en"] as const) {
    const copy = COPY[locale];
    test(`${locale}: one row; Change opens the time-zone field in place, saves it, and today follows the zone across the date line`, async ({ page, context }) => {
      // 20:00 UTC: already Tuesday the 16th in Tokyo, still Monday the 15th in Honolulu.
      await page.clock.setFixedTime(new Date("2026-06-15T20:00:00Z"));
      const me = await signUp(context, { locale });
      await page.goto("/today");
      await walkTo(page, locale, "timeZone");
      const tokyo = locale === "ja" ? "2026/06/16(火)" : "2026/06/16 (Tue)";
      const honolulu = locale === "ja" ? "2026/06/15(月)" : "2026/06/15 (Mon)";
      const row = page.locator(".onb-tz__row");
      await expect(row).toHaveCount(1);
      await expect(row).toBeVisible();
      await expect(row).toContainText(copy.timeZone);
      await expect(row).toContainText("Asia/Tokyo");
      await expect(row).toContainText(tokyo);
      await expect(page.locator("#settings-time-zone")).toBeHidden();
      const caption = page.locator(".onb-preview .onb-caption");
      await expect(caption).toHaveText(locale === "ja" ? `今日 ${tokyo}` : `Today ${tokyo}`);
      await expect(page.locator(".onb-preview .ui-grid__mark[data-today]")).toHaveAttribute("data-date", "2026-06-16");

      await buttons(page, locale).change.click();
      // The field replaces the row in place, and focus moves into it (the pressed button is gone).
      await expect(row).toBeHidden();
      await expect(page.getByRole("searchbox")).toBeFocused();
      await page.locator("#settings-time-zone").focus();
      await page.locator("#settings-time-zone").selectOption("Pacific/Honolulu");
      await page.locator("#settings-time-zone").blur();
      await expect(page.locator(".onb-tz .ui-save-status")).toHaveAttribute("data-state", "saved");
      await expect.poll(async () => (await sql<{ timezone: string }[]>`SELECT timezone FROM profiles WHERE owner_id = ${me.userId}`)[0]?.timezone).toBe("Pacific/Honolulu");
      await expect(caption).toHaveText(locale === "ja" ? `今日 ${honolulu}` : `Today ${honolulu}`);
      await expect(page.locator(".onb-preview .ui-grid__mark[data-today]")).toHaveAttribute("data-date", "2026-06-15");
      // Still the intro, on the same step.
      await expect(heading(page)).toHaveText(copy.titles.timeZone);
    });
  }

  for (const locale of ["ja", "en"] as const) {
  // The time-zone step keeps the old profile step's guarantees: it starts from the browser's zone and saves the choice; the
  // profile fields it does not show stay empty.
  test(`${locale}: the time-zone step starts from the browser's time zone and saves the zone chosen; height, birth date and sex are left alone`, async ({ browser }) => {
    const context = await browser.newContext({ timezoneId: "America/New_York", baseURL: process.env.E2E_BASE_URL });
    const page = await context.newPage();
    const me = await signUp(context, { locale });
    await page.goto("/today");
    await walkTo(page, locale, "tryMeal");
    // Not before the step: nothing is saved while it has not been shown.
    expect((await sql<{ timezone: string }[]>`SELECT timezone FROM profiles WHERE owner_id = ${me.userId}`)[0]?.timezone).toBe("Asia/Tokyo");
    await buttons(page, locale).next.click();
    await expect.poll(async () => (await sql<{ timezone: string }[]>`SELECT timezone FROM profiles WHERE owner_id = ${me.userId}`)[0]?.timezone).toBe("America/New_York");
    await expect(page.locator(".onb-tz__row")).toContainText("America/New_York");
    await buttons(page, locale).change.click();
    await page.locator("#settings-time-zone").focus();
      await page.locator("#settings-time-zone").selectOption("Europe/London");
    await page.locator("#settings-time-zone").blur();
    await expect
      .poll(async () => (await sql<{ timezone: string; height_cm: string | null; birth_date: string | null; bmr_sex: string | null }[]>`SELECT timezone, height_cm::text, birth_date::text, bmr_sex FROM profiles WHERE owner_id = ${me.userId}`)[0])
      .toEqual({ timezone: "Europe/London", height_cm: null, birth_date: null, bmr_sex: null });
    await context.close();
  });
  }

  for (const [failure, answer] of [
    ["refused (422)", { status: 422, json: { error: { code: "validation_failed", message: "invalid" } } }],
    ["cut off", "failed"],
  ] as const) {
    test(`a browser-zone save that is ${failure} shows the field with its state, as if Change had been pressed; focus stays on the heading`, async ({ browser }) => {
      const context = await browser.newContext({ timezoneId: "America/New_York", baseURL: process.env.E2E_BASE_URL });
      const page = await context.newPage();
      await signUp(context);
      await page.route("**/api/v1/profile", (route) =>
        route.request().method() !== "PATCH" ? route.fallback() : answer === "failed" ? route.abort("failed") : route.fulfill(answer),
      );
      await page.goto("/today");
      await walkTo(page, "ja", "timeZone");
      const field = page.locator(".onb-tz__field");
      await expect(field).toBeVisible();
      await expect(page.locator(".onb-tz__row")).toBeHidden();
      await expect(field.getByLabel("タイムゾーン", { exact: true })).toBeVisible();
      await expect(field.locator(".ui-save-status")).toHaveAttribute("data-state", /^(validationError|networkError|retrying)$/);
      await expect(heading(page)).toBeFocused();
      await context.close();
    });
  }

  test("a profile already saved keeps its time zone when the intro is shown again", async ({ browser }) => {
    const context = await browser.newContext({ timezoneId: "America/New_York", baseURL: process.env.E2E_BASE_URL });
    const page = await context.newPage();
    const me = await signUp(context);
    await sql`UPDATE profiles SET timezone = 'UTC', version = 2 WHERE owner_id = ${me.userId}`;
    await page.goto("/today");
    await walkTo(page, "ja", "timeZone");
    await expect(page.locator(".onb-tz__row")).toContainText("UTC");
    await page.waitForTimeout(300);
    expect((await sql<{ timezone: string; version: number }[]>`SELECT timezone, version FROM profiles WHERE owner_id = ${me.userId}`)[0]).toEqual({ timezone: "UTC", version: 2 });
    await context.close();
  });
});

test.describe("step 5: the sample map and the first record", () => {
  for (const [locale, focus] of [
    ["ja", "both"],
    ["en", "both"],
    ["ja", "meals"],
    ["en", "meals"],
  ] as const) {
    const copy = COPY[locale];
    for (const width of [390, 1280]) {
      test(`${locale} ${width}px, ${focus}: the focus action is filled, the other outlined, Log later a ghost below them; the bar holds only Back`, async ({ page, context }) => {
        await page.setViewportSize({ width, height: 844 });
        await signUp(context, { locale });
        await page.goto("/today");
        await walkTo(page, locale, "finish", focus);
        const b = buttons(page, locale);
        const [first, second] = focus === "meals" ? [b.recordMeal, b.startSession] : [b.startSession, b.recordMeal];
        const group = page.getByRole("group", { name: copy.group });
        await expect(group).toBeVisible();
        await expect(group.getByRole("button")).toHaveCount(3);
        await expect(first).toHaveClass(/ui-button--primary/);
        await expect(second).not.toHaveClass(/ui-button--primary/);
        await expect(b.later).toHaveClass(/ui-button--ghost/);
        const [own, other] = focus === "meals" ? ["--color-meal", "--color-workout"] : ["--color-workout", "--color-meal"];
        expect(await first.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(await colorOf(page, own));
        expect(await second.evaluate((el) => getComputedStyle(el).color)).toBe(await colorOf(page, other));
        expect(await second.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
        const [a, c, l] = [(await first.boundingBox())!, (await second.boundingBox())!, (await b.later.boundingBox())!];
        expect(c.y).toBeGreaterThanOrEqual(a.y + a.height);
        expect(l.y).toBeGreaterThanOrEqual(c.y + c.height);
        for (const box of [a, c, l]) expect(box.height).toBeGreaterThanOrEqual(44);
        if (width === 1280) for (const box of [a, c]) expect(box.width).toBeGreaterThanOrEqual(240);
        await expect(actionRow(page).getByRole("button")).toHaveCount(1);
        await expect(actionRow(page).getByRole("button")).toHaveText(copy.back);
        // The sample map is the focus area's, marked as a sample, today ringed and empty.
        await expect(preview(page).getByText(copy.sample, { exact: true })).toBeVisible();
        await expect(preview(page).locator(".onb-map")).toHaveAttribute("data-kind", focus === "meals" ? "meals" : "workouts");
        await expect(preview(page).locator(".ui-grid__mark[data-today]")).toHaveAttribute("data-level", "0");
        await expectMapsFit(page);
        await expectNoHorizontalOverflow(page);
      });
    }
  }

  for (const [locale, focus] of [
    ["ja", "both"],
    ["en", "meals"],
  ] as const) {
    test(`${locale}, ${focus}: Start an empty session ends the intro as completed, then Today starts the session and lands in it`, async ({ page, context }) => {
      const me = await signUp(context, { locale });
      const starts: string[] = [];
      page.on("request", (request) => {
        if (request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/workout-sessions") starts.push(request.url());
      });
      const urls: string[] = [];
      page.on("framenavigated", (frame) => {
        if (frame === page.mainFrame()) urls.push(frame.url());
      });
      await page.goto("/today");
      await walkTo(page, locale, "finish", focus);
      expect(starts).toEqual([]);
      const ending = introEnding(page);
      await buttons(page, locale).startSession.click();
      expect((await ending).postDataJSON()).toEqual({ outcome: "completed", round: expect.any(String), focus });
      await expect(page).toHaveURL(/\/workouts\/sessions\/[^/]+$/);
      expect(starts).toHaveLength(1);
      await expect.poll(() => activeSessions(me.userId)).toBe(1);
      await expect.poll(async () => (await stateOf(me.userId))?.intro).toBe("completed");
      // The request is handed over in memory only: never in an address, never in storage.
      for (const url of [...urls, page.url()]) expect(new URL(url).search + new URL(url).hash).toBe("");
      const stored = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]));
      expect(stored).not.toMatch(/pending/i);
    });
  }

  test("opened on another screen (Progress), Start an empty session lands in the session with one start", async ({ page, context }) => {
    const me = await signUp(context);
    const starts: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/workout-sessions") starts.push(request.url());
    });
    await page.goto("/progress");
    await walkTo(page, "ja", "finish");
    await buttons(page, "ja").startSession.click();
    await expect(page).toHaveURL(/\/workouts\/sessions\/[^/]+$/);
    expect(starts).toHaveLength(1);
    await expect.poll(() => activeSessions(me.userId)).toBe(1);
  });

  test("a start whose way to Today ends on another screen is dropped: a later visit to Today starts nothing", async ({ page, context }) => {
    const me = await signUp(context);
    const starts: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/workout-sessions") starts.push(request.url());
    });
    // The first trip to Today is held on its way, so the app is still on Progress when the user goes to Meals.
    let held: Route | undefined;
    await page.route(
      (url) => url.pathname === "/today",
      async (route) => {
        const headers = route.request().headers();
        if (held !== undefined || headers["rsc"] !== "1" || headers["next-router-prefetch"] !== undefined) return route.fallback();
        held = route;
      },
    );
    await page.goto("/progress");
    await walkTo(page, "ja", "finish");
    await buttons(page, "ja").startSession.click();
    await expect.poll(() => held !== undefined).toBe(true);
    await page.locator('a[href="/meals"]:visible').first().click();
    await expect(page).toHaveURL(/\/meals$/);
    await expect(heading(page)).toHaveText("食事");
    // The trip that was overtaken never lands.
    await held!.abort();
    await expect(page).toHaveURL(/\/meals$/);
    // Then Today, in the app (no reload: the module's memory is still there).
    await page.locator('a[href="/today"]:visible').first().click();
    await expect(page).toHaveURL(/\/today$/);
    await expect(heading(page)).toHaveText("今日");
    await page.waitForLoadState("networkidle");
    expect(starts).toEqual([]);
    expect(await activeSessions(me.userId)).toBe(0);
  });

  test("with a session in progress (a replay), Today shows its resume link and starts nothing", async ({ page, context }) => {
    const me = await signUp(context);
    await sql`INSERT INTO workout_sessions (owner_id, name, status, started_at) VALUES (${me.userId}, 'ONB4 active', 'active', now())`;
    const starts: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/workout-sessions") starts.push(request.url());
    });
    await page.goto("/today");
    await walkTo(page, "ja", "finish");
    await buttons(page, "ja").startSession.click();
    await expect(page).toHaveURL(/\/today$/);
    await expect(page.locator(".td-actions").getByRole("link", { name: COPY.ja.resume })).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(starts).toEqual([]);
    expect(await activeSessions(me.userId)).toBe(1);
  });

  test("a start refused because a session began meanwhile opens Today's conflict dialog; no second session is made", async ({ page, context }) => {
    const me = await signUp(context);
    await sql`INSERT INTO workout_sessions (owner_id, name, status, started_at) VALUES (${me.userId}, 'ONB4 elsewhere', 'active', now())`;
    // Today's first read of the session in progress is from before the other device started it.
    await page.route("**/api/v1/workout-sessions/active", (route) => route.fulfill({ json: { session: null } }), { times: 1 });
    await page.goto("/today");
    await walkTo(page, "ja", "finish");
    await buttons(page, "ja").startSession.click();
    const dialog = page.getByRole("dialog", { name: COPY.ja.conflictTitle });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("ONB4 elsewhere");
    await dialog.getByRole("button", { name: "進行中のセッションを再開" }).click();
    await expect(page).toHaveURL(/\/workouts\/sessions\/[^/]+$/);
    expect(await activeSessions(me.userId)).toBe(1);
  });

  for (const locale of ["ja", "en"] as const) {
    test(`${locale}: Log a meal ends the intro as completed and opens the meals screen`, async ({ page, context }) => {
      const me = await signUp(context, { locale });
      await page.goto("/workouts");
      await walkTo(page, locale, "finish", "meals");
      await buttons(page, locale).recordMeal.click();
      await expect(page).toHaveURL(/\/meals$/);
      await expect.poll(async () => await stateOf(me.userId)).toMatchObject({ intro: "completed", focus: "meals" });
      expect(await activeSessions(me.userId)).toBe(0);
    });
  }

  test("Log later stays on the URL the intro was shown on", async ({ page, context }) => {
    const me = await signUp(context);
    await page.goto("/progress");
    await walkTo(page, "ja", "finish");
    await buttons(page, "ja").later.click();
    await expect(page).toHaveURL(/\/progress$/);
    await expect.poll(async () => (await stateOf(me.userId))?.intro).toBe("completed");
    expect(await activeSessions(me.userId)).toBe(0);
  });
});

test.describe("layout", () => {
  for (const locale of ["ja", "en"] as const) {
    test(`${locale} 1280px: one panel at most 960px wide and at least 560px tall; the action row stays at one height on all five steps`, async ({ page, context }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await signUp(context, { locale });
      await page.goto("/today");
      const ys: number[] = [];
      const order = orderFor(null);
      for (const [index, step] of order.entries()) {
        if (index > 0) await (index === 1 ? buttons(page, locale).start : buttons(page, locale).next).click();
        await expect(heading(page)).toHaveText(COPY[locale].titles[step]);
        await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState === "finished"));
        const panel = (await page.locator(".onb-main").boundingBox())!;
        expect(panel.width).toBeLessThanOrEqual(960);
        expect(panel.height).toBeGreaterThanOrEqual(560);
        ys.push((await actionRow(page).boundingBox())!.y);
        if (step === "welcome" || step === "timeZone" || step === "finish") await expectMapsFit(page);
      }
      for (const y of ys) expect(Math.abs(y - ys[0]!)).toBeLessThanOrEqual(1);
    });

    for (const width of [320, 344, 360, 390]) {
      test(`${locale} ${width}px: the actions stick to the bottom, every target is 44px or more, the maps fit, nothing overflows`, async ({ page, context }) => {
        await page.setViewportSize({ width, height: 844 });
        await signUp(context, { locale });
        await page.goto("/today");
        for (const [index, step] of orderFor(null).entries()) {
          if (index > 0) await (index === 1 ? buttons(page, locale).start : buttons(page, locale).next).click();
          await expect(heading(page)).toHaveText(COPY[locale].titles[step]);
          if (step === "welcome") await expectFocusLabelsWhole(page);
          expect(await actionRow(page).evaluate((el) => getComputedStyle(el).position)).toBe("sticky");
          for (const button of await page.locator(".onb button, .onb-focus__option").all()) {
            if (await button.isVisible()) expect((await button.boundingBox())!.height, await button.textContent() ?? "").toBeGreaterThanOrEqual(44);
          }
          for (const button of await page.locator(".onb .ui-button").all()) {
            expect(await button.evaluate((el) => el.scrollWidth <= el.clientWidth), await button.textContent() ?? "").toBe(true);
          }
          await expectMapsFit(page);
          await expectNoHorizontalOverflow(page);
        }
      });
    }
  }
});

test.describe("motion", () => {
  test("step 1 arrives at rest; Next to a new step plays E1; Back and a revisit do not; step 5 plays E2 and ends by 800ms; the replay's step 1 is at rest", async ({ page, context }) => {
    const me = await signUp(context);
    await page.goto("/today");
    const b = buttons(page, "ja");
    const settled = () => page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState === "finished"));
    await expect(page.locator(".onb-preview .ui-grid__mark[data-today]").first()).toBeVisible();
    expect(await animations(page)).toEqual([]);

    await b.start.click();
    const step2 = (await animations(page)).map((animation) => animation.name);
    expect(step2).toEqual(expect.arrayContaining(["ui-reveal", "ui-stepper-fill"]));
    await settled();
    await b.back.click();
    await expect(heading(page)).toHaveText(COPY.ja.titles.welcome);
    expect(await animations(page)).toEqual([]);
    await b.start.click();
    await expect(heading(page)).toHaveText(COPY.ja.titles.tryWorkout);
    expect(await animations(page)).toEqual([]);

    for (const title of [COPY.ja.titles.tryMeal, COPY.ja.titles.timeZone]) {
      await b.next.click();
      await expect(heading(page)).toHaveText(title);
      await settled();
    }
    await b.next.click();
    // The map measures its width first, so its cascade and line start a frame after the step's reveal.
    await expect.poll(async () => (await animations(page)).map((animation) => animation.name)).toEqual(expect.arrayContaining(["ui-grid-cascade", "ui-pulse-draw"]));
    const finish = await page.evaluate(() =>
      document.getAnimations().map((animation) => ({ name: animation instanceof CSSAnimation ? animation.animationName : "", end: Number(animation.effect?.getComputedTiming().endTime ?? 0) })),
    );
    expect(finish.map((animation) => animation.name)).toEqual(expect.arrayContaining(["ui-reveal", "ui-stepper-fill", "ui-grid-cascade", "ui-pulse-draw"]));
    expect(Math.max(...finish.map((animation) => animation.end))).toBeLessThanOrEqual(800);
    await settled();
    await b.back.click();
    await expect(heading(page)).toHaveText(COPY.ja.titles.timeZone);
    await b.next.click();
    await expect(heading(page)).toHaveText(COPY.ja.titles.finish);
    expect(await animations(page)).toEqual([]);

    // The replay: step 1 again at rest.
    await b.later.click();
    await sql`UPDATE onboarding_states SET intro = 'completed' WHERE owner_id = ${me.userId}`;
    await page.goto("/settings/guide");
    await page.getByRole("button", { name: COPY.ja.replay }).click();
    await expect(heading(page)).toHaveText(COPY.ja.titles.welcome);
    await expect(page.locator(".onb-preview .ui-grid__mark[data-today]").first()).toBeVisible();
    expect(await animations(page)).toEqual([]);
  });

  test.describe("reduced motion", () => {
    test.use({ reducedMotion: "reduce" });

    test("nothing animates in the intro, at the step changes, at its end or when a hint is dismissed", async ({ page, context }) => {
      const me = await signUp(context);
      await page.goto("/today");
      await expect(page.locator(".onb-preview .ui-grid__mark[data-today]").first()).toBeVisible();
      expect(await animations(page, { all: true })).toEqual([]);
      const b = buttons(page, "ja");
      for (const [index, step] of orderFor(null).entries()) {
        if (index === 0) continue;
        await (index === 1 ? b.start : b.next).click();
        await expect(heading(page)).toHaveText(COPY.ja.titles[step]);
        expect(await animations(page, { all: true })).toEqual([]);
      }
      await b.later.click();
      await expect(todayCard(page)).toBeVisible();
      expect(await animations(page, { all: true })).toEqual([]);
      // The ending is stored before the next page load reads it.
      await expect.poll(async () => (await stateOf(me.userId))?.intro).toBe("completed");
      await page.goto("/meals");
      await expect(hint(page)).toBeVisible();
      await page.getByRole("button", { name: COPY.ja.dismiss }).click();
      await expect(hint(page)).toHaveCount(0);
      expect(await animations(page, { all: true })).toEqual([]);
    });
  });
});

test.describe("keyboard", () => {
  test("the whole intro is done with Tab and Enter; focus follows each step's heading", async ({ page, context }) => {
    const me = await signUp(context);
    await page.goto("/today");
    await expect(heading(page)).toHaveText(COPY.ja.titles.welcome);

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
    await expect(heading(page)).toHaveText(COPY.ja.titles.tryWorkout);
    await activate(COPY.ja.next);
    await expect(heading(page)).toHaveText(COPY.ja.titles.tryMeal);
    await activate(COPY.ja.back);
    await expect(heading(page)).toHaveText(COPY.ja.titles.tryWorkout);
    await expect(heading(page)).toBeFocused();
    await activate(COPY.ja.next);
    await activate(COPY.ja.next);
    await expect(heading(page)).toHaveText(COPY.ja.titles.timeZone);
    await activate(COPY.ja.next);
    await expect(heading(page)).toHaveText(COPY.ja.titles.finish);
    await expect(heading(page)).toBeFocused();
    await activate(COPY.ja.later);
    await expect(page).toHaveURL(/\/today$/);
    await expect(page.locator("#main")).toBeFocused();
    await expect.poll(async () => (await stateOf(me.userId))?.intro).toBe("completed");

    await expect(todayCard(page)).toBeVisible();

    // A hint is dismissed by keyboard too; focus goes back to the screen, not to the removed button.
    await page.goto("/meals");
    await expect(hint(page)).toBeVisible();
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

test.describe("area hints", () => {
  for (const locale of ["ja", "en"] as const) {
    test(`${locale}: each area shows its one hint on its first visit until it is dismissed; Settings has none`, async ({ page, context }) => {
      const me = await signUp(context, { locale });
      await sql`UPDATE onboarding_states SET intro = 'completed' WHERE owner_id = ${me.userId}`;
      // Today's hint is the 最初の記録 card, under the title row as the others.
      await page.goto("/today");
      await expect(todayCard(page)).toBeVisible();
      await expect(hint(page)).toHaveCount(0);
      await expectHintUnderTitle(page, todayCard(page));
      const paths = { workouts: "/workouts", meals: "/meals", progress: "/progress" } as const;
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
      await expect(todayCard(page)).toBeVisible();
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
    await expect(todayCard(second)).toBeVisible();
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
      await page.goto("/settings/guide");
      await page.getByRole("button", { name: COPY[locale].replay }).click();

      await expect(heading(page)).toHaveText(COPY[locale].titles.welcome);
      await expect(page.getByRole("navigation")).toHaveCount(0);
      expect(await stateOf(me.userId)).toEqual({ intro: "pending", dismissed_hints: [], focus: null });
      await walkTo(page, locale, "finish");
      await buttons(page, locale).later.click();

      // Back where it was replayed from; every hint shows again in its area.
      await expect(page).toHaveURL(/\/settings\/guide$/);
      await expect(page.getByRole("button", { name: COPY[locale].replay })).toBeVisible();
      await expect.poll(async () => (await stateOf(me.userId))?.intro).toBe("completed");
      await page.goto("/today");
      await expect(todayCard(page)).toBeVisible();
    });
  }

  test("a replay that cannot be sent says so and is sent again with Retry", async ({ page, context }) => {
    const me = await signUp(context);
    await sql`UPDATE onboarding_states SET intro = 'completed' WHERE owner_id = ${me.userId}`;
    await page.goto("/settings/guide");
    const replay = page.getByRole("button", { name: COPY.ja.replay });
    await expect(replay).toBeVisible();
    await context.setOffline(true);
    await replay.click();
    const status = page.locator(".onb-replay .ui-save-status");
    await expect(status).toHaveAttribute("data-state", /networkError|retrying/);
    expect((await stateOf(me.userId))?.intro).toBe("completed");
    await context.setOffline(false);
    await expect(heading(page)).toHaveText(COPY.ja.titles.welcome);
    expect((await stateOf(me.userId))?.intro).toBe("pending");
  });
});
