import type { Page } from "@playwright/test";
import postgres from "postgres";

import { adminUrl } from "../../support/test-database";
import { expect, test } from "../fixtures";
import { headers, logFood, ownerToday } from "../meals/support";
import { waitForTodayLoaded } from "../support/layout";
import { signInAgain, signUp } from "../support/login";

/**
 * Today's 最初の記録 card (spec 4.5; ONB-7) against the production build. It is the today
 * hint: shown if and only if "today" is among the undismissed hints, with one row per area the stored focus
 * names, each row's state from the server's EXISTS pair. It follows records made from Today's own dialog and
 * records made elsewhere (read again on mount), plays E5 once when it completes while mounted, and 閉じる is its
 * only button and its one exit.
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
type Focus = "workouts" | "meals" | "both" | null;
type Kind = "workouts" | "meals";

const COPY = {
  ja: { title: "最初の記録", labels: { workouts: "ワークアウト", meals: "食事" }, logged: "記録済み", notLogged: "未記録", complete: "最初の記録がそろいました", dismiss: "閉じる", dismissLabel: "最初の記録を閉じる" },
  en: { title: "First records", labels: { workouts: "Workouts", meals: "Meals" }, logged: "Logged", notLogged: "Not logged", complete: "Your first records are in.", dismiss: "Dismiss", dismissLabel: "Dismiss first records" },
} as const;

const card = (page: Page) => page.locator("#main").getByRole("region", { name: /^(最初の記録|First records)$/ });
const row = (page: Page, kind: Kind) => card(page).locator(`.onb-first__area[data-kind="${kind}"]`);
const status = (page: Page) => card(page).getByRole("status");

/** The intro over, with the stored answer; the hints (the today one included) still to show. */
async function signedUp(page: Page, options: { locale?: Locale; focus?: Focus } = {}) {
  const me = await signUp(page.context(), { locale: options.locale ?? "ja", introSkipped: true });
  await sql`UPDATE onboarding_states SET focus = ${options.focus ?? null} WHERE owner_id = ${me.userId}`;
  return me;
}

/**
 * A completed session with one working set three days ago, written as another device leaves it: a record the
 * workout map counts (spec 11.2).
 */
async function completedSession(page: Page, ownerId: string) {
  const day = await pastDay(page, 3);
  const [exercise] = await sql<{ id: string }[]>`
    INSERT INTO exercises (owner_id, name, category, equipment, record_mode) VALUES (${ownerId}, 'ONB7 bench', 'chest', 'barbell', 'weighted') RETURNING id`;
  const [session] = await sql<{ id: string }[]>`
    INSERT INTO workout_sessions (owner_id, name, status, started_at, ended_at)
    VALUES (${ownerId}, 'ONB7', 'completed', ${`${day}T03:00:00Z`}, ${`${day}T04:00:00Z`}) RETURNING id`;
  const [entry] = await sql<{ id: string }[]>`
    INSERT INTO workout_session_exercises (owner_id, session_id, exercise_id, position, name_snapshot, record_mode_snapshot, side_multiplier_snapshot)
    VALUES (${ownerId}, ${session!.id}, ${exercise!.id}, 0, 'ONB7 bench', 'weighted', 1) RETURNING id`;
  await sql`INSERT INTO workout_sets (owner_id, session_exercise_id, position, weight_kg, reps) VALUES (${ownerId}, ${entry!.id}, 0, 60, 8)`;
}

/** A session in progress with one recorded working set (60 kg × 8), to complete on the workout screens. */
async function activeSession(ownerId: string) {
  const [exercise] = await sql<{ id: string }[]>`
    INSERT INTO exercises (owner_id, name, category, equipment, record_mode) VALUES (${ownerId}, 'ONB7 press', 'chest', 'barbell', 'weighted') RETURNING id`;
  const [session] = await sql<{ id: string }[]>`
    INSERT INTO workout_sessions (owner_id, name, status, started_at) VALUES (${ownerId}, 'ONB7 now', 'active', now() - interval '20 minutes') RETURNING id`;
  const [entry] = await sql<{ id: string }[]>`
    INSERT INTO workout_session_exercises (owner_id, session_id, exercise_id, position, name_snapshot, record_mode_snapshot, side_multiplier_snapshot)
    VALUES (${ownerId}, ${session!.id}, ${exercise!.id}, 0, 'ONB7 press', 'weighted', 1) RETURNING id`;
  await sql`INSERT INTO workout_sets (owner_id, session_exercise_id, position, weight_kg, reps) VALUES (${ownerId}, ${entry!.id}, 0, 60, 8)`;
  return session!.id;
}

type Sample = { state: string; busy: boolean; spinner: boolean; height: number };

/** Records the card's workout row and height on every frame from now on (the document survives client navigation). */
async function sampleCard(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __samples: Sample[]; __stop?: boolean };
    w.__samples = [];
    const tick = () => {
      const card = document.querySelector('[data-testid="first-records"]');
      if (card) {
        w.__samples.push({
          state: card.querySelector('.onb-first__area[data-kind="workouts"] .onb-first__state')?.textContent ?? "",
          busy: card.getAttribute("aria-busy") === "true",
          spinner: card.querySelector(".onb-first__count .ui-loading__spinner") !== null,
          height: card.getBoundingClientRect().height,
        });
      }
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return async () => {
    await page.waitForTimeout(300);
    return page.evaluate(() => {
      const w = window as unknown as { __samples: Sample[]; __stop?: boolean };
      w.__stop = true;
      return w.__samples;
    });
  };
}

/** From Today, opens the session in progress, completes it there and lands on the workout day (client navigation only). */
async function completeFromToday(page: Page) {
  await page.locator('#main a[href^="/workouts/sessions/"]').first().click();
  await expect(page).toHaveURL(/\/workouts\/sessions\/[^/]+$/);
  await page.getByRole("button", { name: "完了する", exact: true }).click();
  await expect(page).not.toHaveURL(/\/workouts\/sessions\//);
}

async function pastDay(page: Page, days: number): Promise<string> {
  const today = await ownerToday(page);
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

async function meal(page: Page) {
  await logFood(page, { name: "ごはん(精白米)", localDate: await pastDay(page, 2), meal: "lunch", quantity: 150 });
}

/** A menu of one food, to add from Today's dialog. */
async function menu(page: Page, name: string) {
  const foods = (await (await page.request.get(`/api/v1/foods?q=${encodeURIComponent("ごはん")}`)).json()) as { items: { id: string; name: string }[] };
  const rice = foods.items.find((food) => food.name === "ごはん(精白米)")!;
  const response = await page.request.post("/api/v1/custom-menus", { headers: headers(), data: { name, items: [{ foodId: rice.id, quantity: 150 }] } });
  expect(response.status()).toBe(201);
}

/** Adds `name` to today's dinner from Today's own menu dialog (ja). */
async function addMenuFromToday(page: Page, name: string) {
  await page.getByTestId("today-meals").getByRole("button", { name: "メニューから追加" }).click();
  const dialog = page.getByRole("dialog", { name: "メニューから追加" });
  await dialog.getByRole("button", { name: `「${name}」を選ぶ` }).click();
  await dialog.getByRole("radio", { name: "夕食" }).click();
  await dialog.getByRole("button", { name: "夕食に追加" }).click();
  await expect(dialog).toHaveCount(0);
}

/** The CSS animations running now, with when each ends (delay + duration, ms from its start). */
const animations = (page: Page) =>
  page.evaluate(() =>
    document
      .getAnimations()
      .filter((animation) => animation.playState !== "finished" && animation instanceof CSSAnimation)
      .map((animation) => ({
        name: (animation as CSSAnimation).animationName,
        target: ((animation.effect as KeyframeEffect | null)?.target as Element | null)?.closest("svg")?.getAttribute("class") ?? "",
        end: Number(animation.effect?.getComputedTiming().endTime ?? 0),
      })),
  );

/** The color a row's own accent resolves to (green, or sky in the meal row). */
const accentOf = (page: Page, kind: Kind) =>
  row(page, kind).evaluate((element) => {
    const probe = document.createElement("span");
    probe.style.color = "var(--color-accent)";
    element.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });

async function expectRows(page: Page, locale: Locale, expected: [Kind, boolean][]) {
  const copy = COPY[locale];
  await expect(card(page).locator(".onb-first__area")).toHaveText(
    expected.map(([kind, done]) => `${done ? "✓" : "–"}${copy.labels[kind]}${done ? copy.logged : copy.notLogged}`),
  );
  for (const [kind, done] of expected) {
    const state = row(page, kind).locator(".onb-first__state");
    await expect(state).toBeVisible();
    const color = await state.evaluate((element) => getComputedStyle(element).color);
    const mark = await row(page, kind).locator(".onb-first__mark").evaluate((element) => getComputedStyle(element).color);
    const accent = await accentOf(page, kind);
    // A done row's ✓ and state take its area's accent; an undone one stays muted.
    if (done) expect([color, mark], `${kind} done`).toEqual([accent, accent]);
    else expect(color, `${kind} not done`).not.toBe(accent);
  }
  const done = expected.filter(([, isDone]) => isDone).length;
  await expect(card(page).locator(".onb-first__count")).toHaveText(`${done} / ${expected.length}`);
}

for (const locale of ["ja", "en"] as const) {
  for (const width of [390, 1280]) {
    test(`${locale} ${width}px: the rows follow the stored focus and the server's pair; the card sits under Today's title and fits`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width, height: 844 });
      const cases: { focus: Focus; workout: boolean; meal: boolean; rows: [Kind, boolean][] }[] = [
        { focus: null, workout: false, meal: false, rows: [["workouts", false], ["meals", false]] },
        { focus: "both", workout: false, meal: true, rows: [["workouts", false], ["meals", true]] },
        // A meal record does not count for a workouts card, nor a workout for a meals one.
        { focus: "workouts", workout: true, meal: true, rows: [["workouts", true]] },
        { focus: "meals", workout: true, meal: false, rows: [["meals", false]] },
      ];
      for (const { focus, workout, meal: withMeal, rows } of cases) {
        const me = await signedUp(page, { locale, focus });
        if (workout) await completedSession(page, me.userId);
        if (withMeal) await meal(page);
        await page.goto("/today");
        await waitForTodayLoaded(page);
        await expect(card(page)).toBeVisible();
        await expect(card(page).getByRole("heading", { level: 2 })).toHaveText(COPY[locale].title);
        await expectRows(page, locale, rows);
        const complete = rows.every(([, done]) => done);
        // State only: no button but 閉じる, and that only once every row is done.
        await expect(card(page).getByRole("button")).toHaveCount(complete ? 1 : 0);
        await expect(card(page).getByRole("link")).toHaveCount(0);
        await expect(status(page)).toHaveText(complete ? COPY[locale].complete : "");
        // Under the title row, in the frame's notice slot; no old hint text anywhere.
        const title = (await page.locator("#main h1").first().boundingBox())!;
        const box = (await card(page).boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(title.y + title.height);
        await expect(page.locator("#main").getByRole("note", { name: /^(ヒント|Tip)$/ })).toHaveCount(0);
        await expect(page.locator("#main")).not.toContainText(locale === "ja" ? "今日の記録と目標が、ここにまとまります" : "Today's records and targets come together here.");
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
        for (const target of await card(page).locator(".onb-first__area").all()) expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
    });
  }
}

for (const width of [320, 344, 360]) {
  test(`en ${width}px: the complete card fits: the count stays on the title's line, the rows and Dismiss inside the screen`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const me = await signedUp(page, { locale: "en", focus: "both" });
    await completedSession(page, me.userId);
    await meal(page);
    await page.goto("/today");
    await waitForTodayLoaded(page);
    await expectRows(page, "en", [["workouts", true], ["meals", true]]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    const title = (await card(page).getByRole("heading", { level: 2 }).boundingBox())!;
    const count = (await card(page).locator(".onb-first__count").boundingBox())!;
    expect(Math.abs(count.y + count.height / 2 - (title.y + title.height / 2))).toBeLessThanOrEqual(2);
    for (const part of [card(page).getByRole("button", { name: COPY.en.dismissLabel }), ...(await card(page).locator(".onb-first__area > *").all())]) {
      expect(await part.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      expect(await part.evaluate((element) => element.getClientRects().length)).toBe(1);
    }
  });
}

test("ja: a menu added from Today's dialog turns the meal row done without a reload", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signedUp(page, { focus: "both" });
  await menu(page, "ONB7 夕食");
  await page.goto("/today");
  await waitForTodayLoaded(page);
  await expectRows(page, "ja", [["workouts", false], ["meals", false]]);
  // A reload would clear this marker.
  await page.evaluate(() => ((window as unknown as { __sameDocument: boolean }).__sameDocument = true));
  await addMenuFromToday(page, "ONB7 夕食");
  await expectRows(page, "ja", [["workouts", false], ["meals", true]]);
  expect(await page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument)).toBe(true);
  // Still one row to go: no 閉じる yet.
  await expect(card(page).getByRole("button")).toHaveCount(0);
});

test("ja: a session completed elsewhere shows as done when the user comes back to Today, at rest", async ({ page }) => {
  const me = await signedUp(page, { focus: "workouts" });
  await page.goto("/today");
  await waitForTodayLoaded(page);
  await expectRows(page, "ja", [["workouts", false]]);
  // Another device completes a session meanwhile; this tab moves on in the app and comes back (no page load).
  await completedSession(page, me.userId);
  await page.evaluate(() => ((window as unknown as { __sameDocument: boolean }).__sameDocument = true));
  await page.locator('a[href="/workouts"]:visible').first().click();
  await expect(page).toHaveURL(/\/workouts$/);
  await expect(card(page)).toHaveCount(0);
  await page.locator('a[href="/today"]:visible').first().click();
  await expect(page).toHaveURL(/\/today$/);
  await expectRows(page, "ja", [["workouts", true]]);
  expect(await page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument)).toBe(true);
  // The re-read on mount brought the completion: it shows at rest (no moment on a re-fetch).
  await expect(status(page)).toHaveText(COPY.ja.complete);
  expect((await animations(page)).filter(({ target }) => target === "ui-pulse")).toEqual([]);
  await expect(card(page).locator("svg.ui-pulse")).not.toHaveAttribute("data-play");
});

test("ja: a session completed on the workout screens is on the card at once when the user comes back (the re-read ran while away)", async ({ page }) => {
  const me = await signedUp(page, { focus: "workouts" });
  await activeSession(me.userId);
  await page.goto("/today");
  await waitForTodayLoaded(page);
  await expectRows(page, "ja", [["workouts", false]]);
  await page.evaluate(() => ((window as unknown as { __sameDocument: boolean }).__sameDocument = true));
  // The completion lands while Today is not shown: the app re-reads the pair there and then.
  const reread = page.waitForResponse((response) => response.request().method() === "GET" && new URL(response.url()).pathname === "/api/v1/onboarding");
  await completeFromToday(page);
  await reread;
  const stop = await sampleCard(page);
  await page.locator('a[href="/today"]:visible').first().click();
  await expect(page).toHaveURL(/\/today$/);
  await expectRows(page, "ja", [["workouts", true]]);
  const samples = await stop();
  expect(await page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument)).toBe(true);
  // From its first frame the card says 記録済み: no 未記録 first, no pending form, one height.
  expect(samples.length).toBeGreaterThan(0);
  expect([...new Set(samples.map(({ state, busy }) => `${state}${busy ? " busy" : ""}`))]).toEqual([COPY.ja.logged]);
  expect(Math.max(...samples.map(({ height }) => height)) - Math.min(...samples.map(({ height }) => height))).toBeLessThanOrEqual(1);
  expect((await animations(page)).filter(({ target }) => target === "ui-pulse")).toEqual([]);
});

// The pending form keeps the height the answer can need: the complete state's room only when every other row is
// already done; otherwise the incomplete height. Both outcomes, for each kind of card a session can change.
const HELD: { name: string; focus: Focus; withMeal: boolean; rows: [Kind, boolean][] }[] = [
  { name: "Workouts, completes", focus: "workouts", withMeal: false, rows: [["workouts", true]] },
  { name: "Both, stays 1 / 2", focus: "both", withMeal: false, rows: [["workouts", true], ["meals", false]] },
  { name: "Both with a meal, completes", focus: "both", withMeal: true, rows: [["workouts", true], ["meals", true]] },
  { name: "unanswered, stays 1 / 2", focus: null, withMeal: false, rows: [["workouts", true], ["meals", false]] },
];
for (const { name, focus, withMeal, rows } of HELD) {
  test(`ja: ${name}: back on Today before the re-read answers (held 1s), the card waits with the spinner, never says 未記録 for the done area, and its height never changes`, async ({ page }) => {
    const me = await signedUp(page, { focus });
    await activeSession(me.userId);
    if (withMeal) await meal(page);
    await page.goto("/today");
    await waitForTodayLoaded(page);
    await expectRows(page, "ja", rows.map(([kind]) => [kind, kind === "meals" && withMeal]));
    // Every read of the onboarding view from here on answers 1s late (longer than the way back to Today).
    await page.route("**/api/v1/onboarding", async (route) => {
      if (route.request().method() === "GET") await new Promise((resolve) => setTimeout(resolve, 1000));
      await route.continue();
    });
    await completeFromToday(page);
    const stop = await sampleCard(page);
    await page.locator('a[href="/today"]:visible').first().click();
    await expect(page).toHaveURL(/\/today$/);
    await expect(card(page)).toHaveAttribute("aria-busy", "true");
    // The shared muted spinner in the count's place says the card is loading.
    const spinner = card(page).locator(".onb-first__count .ui-loading__spinner");
    await expect(spinner).toBeVisible();
    await expect(spinner).toHaveAttribute("aria-hidden", "true");
    await expectRows(page, "ja", rows);
    await expect(spinner).toHaveCount(0);
    const samples = await stop();
    expect(samples.some(({ busy }) => busy)).toBe(true);
    expect(samples.filter(({ busy }) => busy).every(({ state, spinner: shown }) => state === "" && shown)).toBe(true);
    expect(samples.filter(({ busy }) => !busy).every(({ spinner: shown }) => !shown)).toBe(true);
    expect(samples.map(({ state }) => state)).not.toContain(COPY.ja.notLogged);
    expect(samples.at(-1)!.state).toBe(COPY.ja.logged);
    const heights = samples.map(({ height }) => height);
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1);
    const complete = rows.every(([, done]) => done);
    await expect(status(page)).toHaveText(complete ? COPY.ja.complete : "");
    // The answer is a re-read, not the user's step on this screen: nothing plays.
    expect((await animations(page)).filter(({ target }) => target === "ui-pulse")).toEqual([]);
    if (complete) await expect(card(page).locator("svg.ui-pulse").last()).not.toHaveAttribute("data-play");
  });
}

test("ja: E5 plays once when the card completes while mounted (one Pulse line drawing, ending by 640ms; the phrase at once in a polite live region)", async ({ page }) => {
  await signedUp(page, { focus: "meals" });
  await menu(page, "ONB7 夕食");
  await page.goto("/today");
  await waitForTodayLoaded(page);
  await expectRows(page, "ja", [["meals", false]]);
  // The live region is there, empty, before anything goes in.
  await expect(status(page)).toHaveText("");
  await expect(status(page)).toHaveAttribute("role", "status");
  await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState === "finished"));

  await addMenuFromToday(page, "ONB7 夕食");
  await expect(status(page)).toHaveText(COPY.ja.complete);
  // The same add is the owner's first food record, but while the card is up it is Today's one acknowledgement:
  // no first-record mark (E4, MOTION-3) under the meals.
  await expect(page.getByTestId("first-record-mark")).toHaveCount(0);
  const playing = (await animations(page)).filter(({ target }) => target === "ui-pulse");
  // The phrase is in while the line is still drawing: it does not wait for the moment.
  expect(playing).toHaveLength(1);
  expect(playing[0]!.name).toBe("ui-pulse-draw");
  expect(playing[0]!.end).toBeGreaterThan(0);
  expect(playing[0]!.end).toBeLessThanOrEqual(640);
  await expect(card(page).getByRole("button", { name: COPY.ja.dismissLabel })).toBeVisible();
  // Once: it ends and nothing plays again.
  await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState === "finished"));
  await page.waitForTimeout(200);
  expect((await animations(page)).filter(({ target }) => target === "ui-pulse")).toEqual([]);
});

test("ja: while the card is up, a first body record saved on Today's body card shows no first-record mark (E4, MOTION-3)", async ({ page }) => {
  await signedUp(page, { focus: null });
  await page.goto("/today");
  await waitForTodayLoaded(page);
  await expect(card(page)).toBeVisible();
  const body = page.getByTestId("today-body");
  await body.getByLabel("体重").fill("70.5");
  await body.getByRole("button", { name: "記録する", exact: true }).click();
  await expect(page.getByTestId("today-weight")).toBeVisible();
  await expect(card(page)).toBeVisible();
  await expect(page.getByTestId("first-record-mark")).toHaveCount(0);
});

test("ja: a card that mounts complete shows the line drawn and nothing animates", async ({ page }) => {
  const me = await signedUp(page, { focus: null });
  await completedSession(page, me.userId);
  await meal(page);
  await page.goto("/today");
  await waitForTodayLoaded(page);
  await expectRows(page, "ja", [["workouts", true], ["meals", true]]);
  await expect(status(page)).toHaveText(COPY.ja.complete);
  await expect(card(page).locator("svg.ui-pulse")).toBeVisible();
  await expect(card(page).locator("svg.ui-pulse")).not.toHaveAttribute("data-play");
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
});

test("ja: 閉じる writes the today dismissal on the server; the card is gone after a reload and on a second device", async ({ page, browser }) => {
  const me = await signedUp(page, { focus: "meals" });
  await meal(page);
  await page.goto("/today");
  await waitForTodayLoaded(page);
  const dismiss = card(page).getByRole("button", { name: COPY.ja.dismissLabel });
  await expect(dismiss).toHaveText(COPY.ja.dismiss);
  const sent = page.waitForRequest((request) => request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/onboarding/hints");
  await dismiss.click();
  expect((await sent).postDataJSON()).toEqual({ area: "today" });
  await expect(card(page)).toHaveCount(0);
  // The button went with the card: focus starts again at the screen's content.
  await expect(page.locator("#main")).toBeFocused();
  await expect.poll(async () => (await sql<{ d: string[] }[]>`SELECT dismissed_hints AS d FROM onboarding_states WHERE owner_id = ${me.userId}`)[0]!.d).toEqual(["today"]);

  await page.reload();
  await waitForTodayLoaded(page);
  await expect(card(page)).toHaveCount(0);

  const other = await browser.newContext({ baseURL: process.env.E2E_BASE_URL, timezoneId: "Asia/Tokyo" });
  await signInAgain(other, me.userId);
  const second = await other.newPage();
  await second.goto("/today");
  await waitForTodayLoaded(second);
  await expect(card(second)).toHaveCount(0);
  // The other areas' hints are not touched by it.
  await second.goto("/meals");
  await expect(second.locator("#main").getByRole("note", { name: "ヒント" })).toBeVisible();
  await other.close();
});

test("ja: Settings' replay brings the card back; with every area recorded it mounts complete, at rest", async ({ page }) => {
  const me = await signedUp(page, { focus: "both" });
  await sql`UPDATE onboarding_states SET dismissed_hints = ARRAY['today', 'workouts', 'meals', 'progress'] WHERE owner_id = ${me.userId}`;
  await completedSession(page, me.userId);
  await meal(page);
  await page.goto("/today");
  await waitForTodayLoaded(page);
  await expect(card(page)).toHaveCount(0);

  await page.goto("/settings/guide");
  await page.getByRole("button", { name: "ガイドとヒントをもう一度表示" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("セットも食事も、数秒で記録");
  await page.getByRole("button", { name: "スキップ", exact: true }).click();
  // The skip is sent through the queue: the next page load reads it once it is stored.
  await expect.poll(async () => (await sql<{ intro: string }[]>`SELECT intro FROM onboarding_states WHERE owner_id = ${me.userId}`)[0]!.intro).toBe("skipped");
  await page.goto("/today");
  await waitForTodayLoaded(page);
  await expectRows(page, "ja", [["workouts", true], ["meals", true]]);
  await expect(status(page)).toHaveText(COPY.ja.complete);
  await expect(card(page).getByRole("button")).toHaveText([COPY.ja.dismiss]);
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
});

test("ja: the replay from Settings, skipped, then Today by the app's own navigation: the card mounts complete and nothing animates", async ({ page }) => {
  const me = await signedUp(page, { focus: "both" });
  await sql`UPDATE onboarding_states SET dismissed_hints = ARRAY['today', 'workouts', 'meals', 'progress'] WHERE owner_id = ${me.userId}`;
  await completedSession(page, me.userId);
  await meal(page);
  await page.goto("/settings/guide");
  await page.evaluate(() => ((window as unknown as { __sameDocument: boolean }).__sameDocument = true));
  await page.getByRole("button", { name: "ガイドとヒントをもう一度表示" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("セットも食事も、数秒で記録");
  await page.getByRole("button", { name: "スキップ", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.locator('a[href="/today"]:visible').first().click();
  await expect(page).toHaveURL(/\/today$/);
  await expectRows(page, "ja", [["workouts", true], ["meals", true]]);
  await expect(status(page)).toHaveText(COPY.ja.complete);
  expect(await page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument)).toBe(true);
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  await expect(card(page).getByRole("button")).toHaveText([COPY.ja.dismiss]);
});
