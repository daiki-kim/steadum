import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { addDays, ownerToday } from "./meals/support";
import {
  activeSession,
  addMenuFromMeals,
  addMenuFromToday,
  addRice,
  COPY,
  completeSession,
  db,
  entryRows,
  holdRequests,
  mark,
  menuOfRice,
  phraseLines,
  recordWeight,
  sessionRow,
  signedIn,
} from "./support/first-record";

/**
 * The first-record mark (MOTION-3, DESIGN.md Motion > Moments E4) against the production build: the owner's first
 * completed session, food entry and body record each show one fixed phrase under a 120px Pulse line that draws once,
 * where the save was made. The server says which save is first (`firstOfKind`); the mark lives in memory only, so a
 * reload, a second record or a save that lands after its screen was left shows nothing.
 */

test.use({ timezoneId: "Asia/Tokyo" });

/** The mark's geometry: the line is 120px, starts at the text start and the phrase sits under it, inside the screen. */
async function expectPlaced(page: Page, scope: Locator, phrase: string, wrap: "one line" | "balanced" = "one line") {
  const found = mark(scope);
  await expect(found).toBeVisible();
  await expect(found.locator("p")).toHaveText(phrase);
  const line = (await found.locator("svg.ui-pulse").boundingBox())!;
  const text = (await found.locator("p").boundingBox())!;
  expect(line.width).toBe(120);
  expect(Math.abs(line.x - text.x)).toBeLessThanOrEqual(1);
  expect(text.y).toBeGreaterThanOrEqual(line.y + line.height);
  await expect(found.locator("svg.ui-pulse")).toHaveAttribute("aria-hidden", "true");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  expect(await found.locator("p").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  // One line: a wrap would leave part of a fixed phrase (in ja one character) alone on a second line. Where the room
  // cannot hold it (a session row at 320px in en), two balanced lines: no line under a third of the longest.
  const lines = await phraseLines(scope);
  if (wrap === "one line") expect(lines).toHaveLength(1);
  else {
    expect(lines.length).toBeLessThanOrEqual(2);
    expect(Math.min(...lines)).toBeGreaterThanOrEqual(Math.max(...lines) / 3);
  }
}

/** The mark is in the window and clear of what floats over the page's bottom (the floating button, the toasts). */
async function expectInView(page: Page, scope: Locator) {
  const box = (await mark(scope).boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  for (const floating of [page.locator(".ui-floating-action:visible"), page.locator(".ui-toast:visible")]) {
    for (const element of await floating.all()) {
      const over = (await element.boundingBox())!;
      const apart = box.y + box.height <= over.y || over.y + over.height <= box.y || box.x + box.width <= over.x || over.x + over.width <= box.x;
      expect(apart).toBe(true);
    }
  }
}

/** The address carries nothing of the mark: no query and no fragment. */
function expectCleanUrl(page: Page) {
  const url = new URL(page.url());
  expect(url.search).toBe("");
  expect(url.hash).toBe("");
}

for (const locale of ["ja", "en"] as const) {
  for (const width of [390, 1280]) {
    test.describe(`${locale} ${width}px`, () => {
      test.beforeEach(async ({ page }) => {
        await page.setViewportSize({ width, height: 844 });
      });

      test("the first completed session is marked under its row on the day the completion opens; not after a reload, not for the second", async ({ page }) => {
        const me = await signedIn(page, locale);
        const first = await activeSession(me.userId, "M3 first");
        await completeSession(page, locale, first);
        const row = sessionRow(page, "M3 first");
        await expect(row).toBeVisible();
        await expectPlaced(page, row, COPY[locale].session);
        // Shown on arrival: scrolled into the window, clear of the floating start button and the completion's toast.
        await expect(page.locator(".ui-toast")).toBeVisible();
        await expect
          .poll(async () => {
            const box = (await mark(row).boundingBox())!;
            return box.y + box.height;
          })
          .toBeLessThanOrEqual(page.viewportSize()!.height);
        await expectInView(page, row);
        // Crossed the navigation in memory only.
        expectCleanUrl(page);
        expect(await page.evaluate(() => JSON.stringify({ ...sessionStorage }) + JSON.stringify({ ...localStorage }))).not.toContain("firstOfKind");

        await page.reload();
        await expect(sessionRow(page, "M3 first")).toBeVisible();
        await expect(mark(page.locator("#main .wk-day__list"))).toHaveCount(0);

        const second = await activeSession(me.userId, "M3 second");
        await completeSession(page, locale, second);
        await expect(sessionRow(page, "M3 second")).toBeVisible();
        await expect(mark(page.locator("#main .wk-day__list"))).toHaveCount(0);
      });

      test("the first food entry is marked under its row on the meals list; not after a reload, not for the second", async ({ page }) => {
        await signedIn(page, locale);
        const today = await ownerToday(page);
        await page.goto(`/meals/${today}`);
        await addRice(page, locale);
        await expect(entryRows(page, locale)).toHaveCount(1);
        await expectPlaced(page, entryRows(page, locale).first(), COPY[locale].meal);
        expectCleanUrl(page);

        await addRice(page, locale, "100");
        await expect(entryRows(page, locale)).toHaveCount(2);
        // The mark stays on the first record only.
        await expect(mark(page.locator("#main .ml-meals"))).toHaveCount(1);
        await expect(mark(entryRows(page, locale).first())).toBeVisible();

        await page.reload();
        await expect(entryRows(page, locale)).toHaveCount(2);
        await expect(mark(page.locator("#main .ml-meals"))).toHaveCount(0);
      });

      test("the first body record is marked under the form; not after a reload, not for the second", async ({ page }) => {
        await signedIn(page, locale);
        const today = await ownerToday(page);
        await page.goto("/progress/body");
        const form = page.getByTestId("body-record-form");
        await recordWeight(page, locale, "70.5");
        await expect(page.getByTestId(`body-record-${today}`)).toBeVisible();
        await expectPlaced(page, form, COPY[locale].body);
        expectCleanUrl(page);

        await recordWeight(page, locale, "71", addDays(today, -1));
        await expect(page.getByTestId(`body-record-${addDays(today, -1)}`)).toBeVisible();
        await expect(mark(form)).toHaveCount(0);

        await page.reload();
        await expect(page.getByTestId(`body-record-${today}`)).toBeVisible();
        await expect(mark(page.locator("#main"))).toHaveCount(0);
      });

      test("a menu added from Today's dialog as the first food record is marked under Today's meal slot", async ({ page }) => {
        await signedIn(page, locale);
        await menuOfRice(page, "M3 dinner");
        await page.goto("/today");
        const meals = page.getByTestId("today-meals");
        await addMenuFromToday(page, locale, "M3 dinner");
        const slot = meals.locator('.td-meal-status__item[data-meal="dinner"]');
        await expect(slot).toHaveAttribute("data-logged", "true");
        await expectPlaced(page, meals, COPY[locale].meal);
        await expect(mark(meals)).toHaveCount(1);
        // One line across the card under the four slots, from the slots' start; the slots keep their height.
        const slots = (await meals.locator(".td-meal-status").boundingBox())!;
        const placed = (await mark(meals).boundingBox())!;
        expect(placed.y).toBeGreaterThanOrEqual(slots.y + slots.height);
        expect(Math.abs(placed.x - slots.x)).toBeLessThanOrEqual(1);
        await expect(mark(slot)).toHaveCount(0);

        await page.reload();
        await expect(meals.locator('.td-meal-status__item[data-meal="dinner"]')).toHaveAttribute("data-logged", "true");
        await expect(mark(meals)).toHaveCount(0);
      });

      test("the first body record saved on Today's body card is marked under its form; not after a reload, not for the overwrite", async ({ page }) => {
        await signedIn(page, locale);
        await page.goto("/today");
        const body = page.getByTestId("today-body");
        await recordWeight(page, locale, "70.5", undefined, body);
        await expect(page.getByTestId("today-weight")).toBeVisible();
        await expectPlaced(page, body.getByTestId("body-record-form"), COPY[locale].body);
        await expect(mark(page.locator("#main"))).toHaveCount(1);
        expectCleanUrl(page);

        await page.reload();
        await expect(page.getByTestId("today-weight")).toBeVisible();
        await expect(mark(page.locator("#main"))).toHaveCount(0);
      });
    });
  }
}

for (const locale of ["ja", "en"] as const) {
  for (const width of [320, 344, 360]) {
    test(`${locale} ${width}px: every mark's phrase stays on one line inside the screen`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await signedIn(page, locale);
      await menuOfRice(page, "M3 narrow");
      await page.goto("/today");
      await addMenuFromToday(page, locale, "M3 narrow");
      await expectPlaced(page, page.getByTestId("today-meals"), COPY[locale].meal);
      await recordWeight(page, locale, "70.5", undefined, page.getByTestId("today-body"));
      await expectPlaced(page, page.getByTestId("today-body"), COPY[locale].body);

      const other = await signedIn(page, locale);
      await page.goto(`/meals/${await ownerToday(page)}`);
      await addRice(page, locale);
      await expectPlaced(page, entryRows(page, locale).first(), COPY[locale].meal);
      await page.goto("/progress/body");
      await recordWeight(page, locale, "70.5");
      await expectPlaced(page, page.getByTestId("body-record-form"), COPY[locale].body);

      await completeSession(page, locale, await activeSession(other.userId, "M3 narrow"));
      // The longest phrase in the narrowest row: en may take two balanced lines below 360px.
      await expectPlaced(page, sessionRow(page, "M3 narrow"), COPY[locale].session, locale === "en" && width < 360 ? "balanced" : "one line");
      await expectInView(page, sessionRow(page, "M3 narrow"));
    });
  }
}

/** The CSS animations on the mark's line, with when each ends (ms from its start). */
const lineAnimations = (scope: Locator) =>
  scope.evaluate((element) =>
    element.getAnimations({ subtree: true }).map((animation) => ({
      name: (animation as CSSAnimation).animationName,
      end: Number(animation.effect?.getComputedTiming().endTime ?? 0),
    })),
  );

test("the line draws once over --motion-draw (640ms) as the mark mounts; under reduced motion it is static with the phrase", async ({ page }) => {
  await signedIn(page, "ja");
  const today = await ownerToday(page);
  await page.goto(`/meals/${today}`);
  await addRice(page, "ja");
  const found = mark(entryRows(page, "ja").first());
  await expect(found).toBeVisible();
  await expect(found.locator("svg.ui-pulse")).toHaveAttribute("data-play", "");
  const played = await lineAnimations(found);
  expect(played.map(({ name }) => name)).toEqual(["ui-pulse-draw"]);
  expect(played[0]!.end).toBe(640);

  await signedIn(page, "ja");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`/meals/${today}`);
  await addRice(page, "ja");
  const still = mark(entryRows(page, "ja").first());
  await expect(still.locator("p")).toHaveText(COPY.ja.meal);
  await expect(still.locator("svg.ui-pulse")).toBeVisible();
  await expect(still.locator("svg.ui-pulse")).not.toHaveAttribute("data-play");
  expect(await lineAnimations(still)).toEqual([]);
});

test("ja: an add that was queued offline and lands after its screen was left shows nothing, there or on return", async ({ page, context }) => {
  await signedIn(page, "ja");
  const today = await ownerToday(page);
  await page.goto(`/meals/${today}`);
  const dialog = page.getByRole("dialog", { name: COPY.ja.addDialog });
  await page.getByRole("region", { name: "朝食", exact: true }).getByRole("button", { name: "朝食に追加" }).click();
  const searched = page.waitForResponse((response) => decodeURIComponent(response.url()).includes("/api/v1/foods?q=ごはん"));
  await dialog.getByLabel(COPY.ja.search).fill("ごはん");
  await searched;
  await dialog.getByRole("button", { name: COPY.ja.choose }).click();
  await context.setOffline(true);
  const amount = dialog.getByLabel(COPY.ja.amount, { exact: true });
  await amount.fill("150");
  await amount.press("Enter");
  await expect(dialog.getByRole("status").last()).toContainText("通信できず保存できませんでした");
  await dialog.getByRole("button", { name: "閉じる" }).click();
  // Back online, the queue resends the add; it is held on its way until the meals screen has been left.
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let arrived!: () => void;
  const resent = new Promise<void>((resolve) => (arrived = resolve));
  await page.route("**/api/v1/food-entries", async (route) => {
    arrived();
    await held;
    await route.continue();
  });
  await context.setOffline(false);
  await resent;
  await page.locator('a[href="/today"]:visible').first().click();
  await expect(page).toHaveURL(/\/today$/);
  await expect(page.getByTestId("today-meals")).toBeVisible();
  release();
  // Today's own evidence that the answer has landed in the page (its breakfast slot re-read), then no mark.
  await expect(page.getByTestId("today-meals").locator('.td-meal-status__item[data-meal="breakfast"]')).toHaveAttribute("data-logged", "true");
  await expect(mark(page.locator("#main"))).toHaveCount(0);
  await page.locator('a[href^="/meals"]:visible').first().click();
  await expect(entryRows(page, "ja")).toHaveCount(1);
  await expect(mark(page.locator("#main"))).toHaveCount(0);
});

test("ja: a session completed while the server already has a first one (another device) is not marked", async ({ page }) => {
  const me = await signedIn(page, "ja");
  const elsewhere = await activeSession(me.userId, "M3 elsewhere");
  // Another device completes this one first.
  await db()`UPDATE workout_sessions SET status = 'completed', ended_at = now() WHERE id = ${elsewhere}`;
  const here = await activeSession(me.userId, "M3 here");
  await completeSession(page, "ja", here);
  await expect(sessionRow(page, "M3 here")).toBeVisible();
  await expect(mark(page.locator("#main"))).toHaveCount(0);
});

test.describe("ja: a save that lands on another screen sharing its slot marks nothing there", () => {
  test("a menu add from the meals day that lands after Today opened: no mark on Today, none back on the meals day", async ({ page }) => {
    await signedIn(page, "ja");
    await menuOfRice(page, "M3 shared");
    const today = await ownerToday(page);
    await page.goto(`/meals/${today}`);
    const { reached, release } = await holdRequests(page, "**/api/v1/custom-menus/*/food-entries");
    await addMenuFromMeals(page, "ja", "M3 shared", true);
    await reached;
    await page.locator('a[href="/today"]:visible').first().click();
    await expect(page).toHaveURL(/\/today$/);
    const meals = page.getByTestId("today-meals");
    await expect(meals).toBeVisible();
    release();
    // Today's own evidence that the answer landed in the page: the dinner slot re-read, the pending add gone.
    await expect(meals.locator('.td-meal-status__item[data-meal="dinner"]')).toHaveAttribute("data-logged", "true");
    await expect(meals.locator(".td-pending")).toHaveCount(0);
    await expect(mark(page.locator("#main"))).toHaveCount(0);
    await page.locator('a[href^="/meals"]:visible').first().click();
    await expect(entryRows(page, "ja", "dinner")).toHaveCount(1);
    await expect(mark(page.locator("#main"))).toHaveCount(0);
  });

  test("a menu add from Today that lands after the meals day opened: no mark on the meals day", async ({ page }) => {
    await signedIn(page, "ja");
    await menuOfRice(page, "M3 shared");
    await page.goto("/today");
    const { reached, release } = await holdRequests(page, "**/api/v1/custom-menus/*/food-entries");
    await addMenuFromToday(page, "ja", "M3 shared", true);
    await reached;
    await page.locator('a[href^="/meals"]:visible').first().click();
    await expect(page).toHaveURL(/\/meals/);
    await expect(page.locator("#main [data-pending-expansion]")).toHaveCount(1);
    release();
    // The meals day's own evidence: the entry row is in and the pending add is gone.
    await expect(entryRows(page, "ja", "dinner")).toHaveCount(1);
    await expect(page.locator("#main [data-pending-expansion]")).toHaveCount(0);
    await expect(mark(page.locator("#main"))).toHaveCount(0);
  });

  test("a body record from the body screen that lands after Today opened: no mark on Today's body card", async ({ page }) => {
    await signedIn(page, "ja");
    await page.goto("/progress/body");
    const { reached, release } = await holdRequests(page, "**/api/v1/body-records/*");
    await recordWeight(page, "ja", "70.5");
    await reached;
    await page.locator('a[href="/today"]:visible').first().click();
    await expect(page).toHaveURL(/\/today$/);
    await expect(page.getByTestId("today-body")).toBeVisible();
    release();
    // Today's own evidence that the answer landed in the page: the card shows the saved weight.
    await expect(page.getByTestId("today-weight")).toBeVisible();
    await expect(mark(page.locator("#main"))).toHaveCount(0);
  });
});
