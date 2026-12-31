import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";
import postgres from "postgres";

import { expect, test } from "../fixtures";
import { dayText } from "../support/day-text";
import { signIn } from "../support/login";
import { DAY, fixContributions } from "../visual/seed";

/**
 * Consistency maps (B-040, spec 11, 14) on `/progress` against the production build,
 * a real session and this run's database: records made through the real APIs
 * shade the cells, cells open the dated screens, a deletion is recounted, the
 * keyboard moves through one tab stop, the latest week is in view on a phone,
 * and the read states. Each test signs in as its own user.
 */

let sql: postgres.Sql;

test.beforeAll(() => {
  sql = postgres(process.env.E2E_DATABASE_URL!, { max: 2, onnotice: () => {} });
});

test.afterAll(async () => {
  await sql.end();
});

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

async function send(page: Page, method: "post" | "patch" | "delete", path: string, data: unknown) {
  const response = await page.request[method](path, { headers: headers(), data });
  expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
  return response.status() === 204 ? null : response.json();
}

async function today(page: Page): Promise<string> {
  const response = await page.request.get("/api/v1/contributions");
  expect(response.status()).toBe(200);
  return (await response.json()).today;
}

/** A completed session today with `sets` recorded working sets; returns its id and version. */
async function completeSession(page: Page, sets: number): Promise<{ id: string; version: number }> {
  const exercises = await (await page.request.get("/api/v1/exercises")).json();
  const weighted = exercises.items.find((e: { recordMode: string }) => e.recordMode === "weighted");
  const session = await send(page, "post", "/api/v1/workout-sessions", {});
  const entry = await send(page, "post", `/api/v1/workout-sessions/${session.id}/exercises`, { exerciseId: weighted.id });
  for (let i = 0; i < sets; i++) {
    await send(page, "post", `/api/v1/workout-sessions/${session.id}/exercises/${entry.id}/sets`, { weightKg: 60, reps: 8 });
  }
  const done = await send(page, "patch", `/api/v1/workout-sessions/${session.id}`, { version: session.version, status: "completed" });
  return { id: done.id, version: done.version };
}

async function logMeals(page: Page, date: string, meals: string[]) {
  const foods = await (await page.request.get("/api/v1/foods")).json();
  const food = foods.items[0];
  for (const meal of meals) await send(page, "post", "/api/v1/food-entries", { foodId: food.id, localDate: date, meal, quantity: 100 });
}

const map = (page: Page, kind: "workouts" | "meals") => page.getByTestId(`heatmap-${kind}`);
const cell = (page: Page, kind: "workouts" | "meals", date: string) => map(page, kind).locator(`a[data-date="${date}"]`);

/** `YYYY-MM-DD` shifted by `n` days. */
function shift(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

test.describe("/progress 継続マップ", () => {
  test("records shade today's cells, cells open the dated screens, and a deleted session is recounted", async ({ page }) => {
    await signIn(page.context());
    const day = await today(page);
    const session = await completeSession(page, 5);
    await logMeals(page, day, ["breakfast", "dinner", "dinner"]);

    await page.goto("/progress");
    const workout = cell(page, "workouts", day);
    await expect(workout).toHaveAttribute("data-level", "2");
    await expect(workout).toHaveAccessibleName(/本番セット\s5\s件$/);
    const meal = cell(page, "meals", day);
    await expect(meal).toHaveAttribute("data-level", "2");
    await expect(meal).toHaveAccessibleName(/食事 2 区分を記録$/);
    // The same text without the screen reader: the selected day under the map and the table.
    await expect(page.getByTestId("heatmap-workouts-detail")).toContainText(`${dayText(day)}: 本番セット 5 件`);
    await map(page, "workouts").getByText("数値で見る(記録のある日 1 日)").click();
    await expect(map(page, "workouts").getByRole("table").getByRole("row").nth(1)).toHaveText(`${dayText(day)}本番セット 5 件`);
    // A cell has no visible text: its name reads the day in words, not the short date with weekday (UX-6).
    await expect(workout).toHaveAccessibleName(new RegExp(`^${+day.slice(0, 4)}年${+day.slice(5, 7)}月${+day.slice(8)}日[日月火水木金土]曜日: 本番セット\\s5\\s件$`));

    await workout.click();
    await expect(page).toHaveURL(`/workouts/${day}`);
    await page.goBack();
    await expect(page).toHaveURL("/progress");
    await cell(page, "meals", day).click();
    await expect(page).toHaveURL(`/meals/${day}`);

    await send(page, "delete", `/api/v1/workout-sessions/${session.id}`, { version: session.version });
    await page.goto("/progress");
    await expect(cell(page, "workouts", day)).toHaveAttribute("data-level", "0");
    await expect(cell(page, "workouts", day)).toHaveAccessibleName(/記録なし$/);
    await expect(cell(page, "meals", day)).toHaveAttribute("data-level", "2");
  });

  test("the map is one tab stop; arrows move by day and week, Home/End to the ends, with a focus outline", async ({ page }) => {
    await signIn(page.context());
    const day = await today(page);
    await page.goto("/progress");
    const first = await map(page, "workouts").locator("a[data-date]").first().getAttribute("data-date");

    // Reach the map with Tab from the page title area.
    await page.getByRole("heading", { level: 1 }).click();
    let guard = 0;
    while (!(await cell(page, "workouts", day).evaluate((el) => el === document.activeElement)) && guard++ < 30) {
      await page.keyboard.press("Tab");
    }
    await expect(cell(page, "workouts", day)).toBeFocused();
    const outline = await cell(page, "workouts", day).evaluate((el) => {
      const style = getComputedStyle(el);
      return `${style.outlineStyle} ${style.outlineWidth}`;
    });
    expect(outline).not.toMatch(/^none|\b0px$/);

    await page.keyboard.press("ArrowLeft");
    await expect(cell(page, "workouts", shift(day, -7))).toBeFocused();
    await expect(page.getByTestId("heatmap-workouts-detail")).toContainText(dayText(shift(day, -7)));
    await page.keyboard.press("ArrowUp");
    await expect(cell(page, "workouts", shift(day, -8))).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    await expect(cell(page, "workouts", day)).toBeFocused();
    await page.keyboard.press("Home");
    await expect(cell(page, "workouts", first!)).toBeFocused();
    await page.keyboard.press("End");
    await expect(cell(page, "workouts", day)).toBeFocused();

    // One Tab leaves the map (no walking through 371 cells); Shift+Tab comes back to the same cell.
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Tab");
    const inside = await map(page, "workouts").evaluate((el) => el.querySelector('[role="grid"]')!.contains(document.activeElement));
    expect(inside).toBe(false);
    await page.keyboard.press("Shift+Tab");
    await expect(cell(page, "workouts", shift(day, -7))).toBeFocused();

    // Enter opens the focused day.
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`/workouts/${shift(day, -7)}`);
  });

  /**
   * FIX-10: on 2026-12-01 the label of the month that had just begun sat in the
   * last week column and ran past the map, so the scroller held one week more
   * than it showed (a cut cell on a phone, a scrollbar on a PC). The map's today
   * is fixed here, so these hold whatever day the run is on (lesson 54): the 1st
   * of a month in the last column, New Year's Day, a leap day, today on a
   * Sunday (one cell in the last week) and the day after a month began two
   * columns before the end.
   */
  const boundaries = ["2026-12-01", "2027-01-01", "2028-02-29", "2026-11-29", "2026-12-06"];
  for (const { width, locales } of [
    { width: 390, locales: ["ja", "en"] },
    { width: 1024, locales: ["ja"] },
    { width: 1280, locales: ["ja", "en"] },
  ]) {
    for (const locale of locales) {
      test(`the map holds its 53 weeks and nothing past them, its month labels inside (${width}px, ${locale})`, async ({ page }) => {
        test.slow();
        await page.setViewportSize({ width, height: 900 });
        const { userId } = await signIn(page.context());
        await sql`UPDATE profiles SET locale = ${locale} WHERE owner_id = ${userId}`;
        for (const day of boundaries) {
          await page.unrouteAll();
          await fixContributions(page, day);
          await page.goto("/progress");
          for (const kind of ["workouts", "meals"] as const) {
            await expect(cell(page, kind, day)).toBeVisible();
            const scroller = page.getByTestId(`heatmap-${kind}-scroller`);
            const measured = await scroller.evaluate((el) => {
              const style = getComputedStyle(el);
              const grid = el.querySelector('[role="grid"]')!.getBoundingClientRect();
              const box = el.getBoundingClientRect();
              const labels = [...el.querySelectorAll(".hm__month")].map((label) => {
                // The text's own box, not the grid area it sits in.
                const range = document.createRange();
                range.selectNodeContents(label);
                const text = range.getBoundingClientRect();
                return { text: label.textContent, left: text.left, right: text.right };
              });
              const columns = el.querySelectorAll('[role="row"]:first-child > [role="gridcell"]').length;
              return {
                columns,
                labels,
                grid: { left: grid.left, right: grid.right, width: grid.width },
                left: box.left + parseFloat(style.paddingLeft),
                scrollLeft: el.scrollLeft,
                clientWidth: el.clientWidth,
                scrollWidth: el.scrollWidth,
                padding: parseFloat(style.paddingLeft) + parseFloat(style.paddingRight),
              };
            });
            const at = `${kind} on ${day}`;
            expect(measured.columns, at).toBe(53);
            // The scroller holds the weeks and its padding, nothing more.
            expect(measured.scrollWidth, at).toBeLessThanOrEqual(Math.ceil(measured.grid.width + measured.padding));
            // Every label sits over the weeks, apart from the next one.
            expect(measured.labels.length, at).toBeGreaterThanOrEqual(12);
            for (const [i, label] of measured.labels.entries()) {
              expect(label.left, `${at}: ${label.text}`).toBeGreaterThanOrEqual(measured.grid.left - 0.5);
              expect(label.right, `${at}: ${label.text}`).toBeLessThanOrEqual(measured.grid.right + 0.5);
              if (i > 0) expect(label.left, `${at}: ${label.text}`).toBeGreaterThan(measured.labels[i - 1]!.right);
            }
            if (width >= 1024) {
              // The whole year fits: no scrolling at all.
              expect(measured.scrollWidth, at).toBeLessThanOrEqual(measured.clientWidth);
            } else {
              // Scrolled to the latest week, the left edge falls on the start of a week (B-062).
              expect(measured.scrollWidth, at).toBeGreaterThan(measured.clientWidth);
              expect(measured.scrollLeft + measured.clientWidth, at).toBeGreaterThanOrEqual(measured.scrollWidth - 1);
              const edge = await scroller.evaluate((el, left) => {
                const starts = [...el.querySelectorAll('[role="row"]:first-child > [role="gridcell"]')].map((c) => c.getBoundingClientRect().left);
                return starts.some((start) => Math.abs(start - left) < 1);
              }, measured.left);
              expect(edge, at).toBe(true);
              await expect(cell(page, kind, day)).toBeInViewport();
            }
          }
          const pageScroll = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
          expect(pageScroll, day).toBeLessThanOrEqual(0);
        }
        if (width < 1024) {
          // The workout map starts on the first screen.
          const top = (await map(page, "workouts").boundingBox())!.y;
          expect(top).toBeLessThan(900 / 2);
        }
      });
    }
  }

  /**
   * UX-7 (PO): GitHub's contribution graph. Every level is the same square
   * (the old "1–4 sets" mark: 16px on a phone, up to GitHub's 11px on a PC
   * where the year fits) with a gap of 2-3 tenths of the cell and a small
   * radius; the levels differ in shade only, and the legend uses the same
   * squares.
   */
  for (const { width, size } of [
    { width: 390, size: [16, 16] },
    { width: 1024, size: [8, 11] },
    { width: 1280, size: [11, 11] },
  ]) {
    test(`every level is the same square, told apart by shade only (${width}px)`, async ({ page }) => {
      test.slow();
      await page.setViewportSize({ width, height: 900 });
      await signIn(page.context());
      await fixContributions(page);
      await page.goto("/progress");
      for (const kind of ["workouts", "meals"] as const) {
        await expect(cell(page, kind, DAY)).toBeVisible();
        const measured = await map(page, kind).evaluate((root) => {
          const marks = (selector: string) =>
            [...root.querySelectorAll(selector)].map((el) => {
              const box = el.getBoundingClientRect();
              const style = getComputedStyle(el);
              return { width: box.width, height: box.height, left: box.left, radius: parseFloat(style.borderTopLeftRadius), color: style.backgroundColor };
            });
          const levels = [0, 1, 2, 3, 4].map((level) => marks(`a[data-level="${level}"] > .ui-grid__mark`));
          const row = [...root.querySelectorAll('[role="row"]:last-child > [role="gridcell"]')].map((el) => el.getBoundingClientRect().left);
          return { levels, legend: marks(".hm__legend-item > .ui-grid__mark"), pitch: row[row.length - 1]! - row[row.length - 2]! };
        });
        const all = [...measured.levels.flat(), ...measured.legend];
        for (const [level, marks] of measured.levels.entries()) expect(marks.length, `${kind} level ${level} is on the map`).toBeGreaterThan(0);
        const sizes = new Set(all.flatMap((mark) => [mark.width, mark.height]));
        expect([...sizes], `${kind}: one size for every level and the legend`).toHaveLength(1);
        const [cellSize] = [...sizes] as [number];
        expect(cellSize).toBeGreaterThanOrEqual(size[0]!);
        expect(cellSize).toBeLessThanOrEqual(size[1]!);
        const gap = measured.pitch - cellSize;
        expect(gap / cellSize, `${kind}: gap ${gap}px for a ${cellSize}px cell`).toBeGreaterThanOrEqual(0.2);
        expect(gap / cellSize).toBeLessThanOrEqual(0.3);
        for (const mark of all) expect(mark.radius).toBeLessThanOrEqual(3);
        // Five shades, each level one shade on the map and in the legend.
        const shades = measured.levels.map((marks) => new Set(marks.map((mark) => mark.color)));
        for (const shade of shades) expect(shade.size).toBe(1);
        expect(new Set(shades.map((shade) => [...shade][0])).size).toBe(5);
        expect(measured.legend.map((mark) => mark.color)).toEqual(shades.map((shade) => [...shade][0]));
      }
      if (width >= 1024) {
        const scroll = await page.getByTestId("heatmap-workouts-scroller").evaluate((el) => el.scrollWidth - el.clientWidth);
        expect(scroll).toBeLessThanOrEqual(0);
      }
    });
  }

/**
   * MOTION-2: today's square is ringed in the map's own accent on both maps (an inset 1px line, 3:1 or more on
   * the empty square; the contract pins the ratio), and the selected (hovered) square keeps its muted line.
   */
  for (const width of [390, 1280]) {
    for (const locale of ["ja", "en"] as const) {
      test(`today's square is ringed in each map's accent; the hovered square keeps its line (${width}px ${locale})`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        const { userId } = await signIn(page.context());
        if (locale === "en") await sql`UPDATE profiles SET locale = 'en' WHERE owner_id = ${userId}`;
        await fixContributions(page);
        await page.goto("/progress");
        const TONE = { workouts: "rgb(95, 184, 141)", meals: "rgb(122, 179, 224)" };
        const BG = "rgb(12, 14, 17)";
        for (const kind of ["workouts", "meals"] as const) {
          const marks = map(page, kind).locator(".ui-grid__mark[data-today]");
          await expect(marks).toHaveCount(1);
          const link = map(page, kind).locator("a[data-date]:has(> .ui-grid__mark[data-today])");
          await expect(link).toHaveAttribute("data-date", DAY);
          await expect(link).toBeInViewport();
          // The map's tone on an empty square; the page colour on a filled one, where the tone would vanish.
          const level = await link.getAttribute("data-level");
          // The fixed data leaves today empty on the workout map and at level 2 on the meal map: both rules are seen.
          expect(level).toBe(kind === "workouts" ? "0" : "2");
          const fill = await marks.evaluate((el) => getComputedStyle(el).backgroundColor);
          // Filled: the edge keeps the fill, so the square keeps its size, and the page-colour line runs one pixel inside.
          const ring = level === "0" ? `${TONE[kind]} 0px 0px 0px 1px inset` : `${fill} 0px 0px 0px 1px inset, ${BG} 0px 0px 0px 2px inset`;
          expect(await marks.evaluate((el) => getComputedStyle(el).boxShadow)).toBe(ring);
          // Only today: the day before has no ring.
          const before = cell(page, kind, "2026-06-14").locator(".ui-grid__mark");
          expect(await before.evaluate((el) => getComputedStyle(el).boxShadow)).toBe("none");
          // The hovered square: the muted line, as before the ring.
          await before.hover();
          expect(await before.evaluate((el) => getComputedStyle(el).boxShadow)).toBe("rgb(170, 171, 175) 0px 0px 0px 1px inset");
          // Hovered, today's square takes the same muted line as the others; its ring returns when the pointer leaves.
          await marks.hover();
          expect(await marks.evaluate((el) => getComputedStyle(el).boxShadow)).toBe("rgb(170, 171, 175) 0px 0px 0px 1px inset");
          await page.mouse.move(0, 0);
          await expect.poll(() => marks.evaluate((el) => getComputedStyle(el).boxShadow)).toBe(ring);
        }
      });
    }
  }

  test("loading, then unavailable with a retry that brings the maps back", async ({ page }) => {
    await signIn(page.context());
    let fail = true;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/v1/contributions", async (route) => {
      await held;
      if (fail) await route.fulfill({ status: 500, contentType: "application/json", body: '{"error":{"code":"internal_error","message":"x"}}' });
      else await route.continue();
    });
    await page.goto("/progress");
    await expect(page.getByRole("status").filter({ hasText: "継続マップを読み込み中" })).toBeVisible();
    release();
    // The query retries before giving up; every attempt fails while `fail` is set.
    await expect(page.getByRole("alert").filter({ hasText: "表示できません" })).toBeVisible({ timeout: 20_000 });
    fail = false;
    await page.getByRole("button", { name: "再試行" }).click();
    await expect(map(page, "workouts")).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: "表示できません" })).toHaveCount(0);
  });

  test("empty maps say what to record next; in English too", async ({ page }) => {
    const { userId } = await signIn(page.context());
    await page.goto("/progress");
    await expect(map(page, "workouts").getByRole("link", { name: "ワークアウトを記録する" })).toHaveAttribute("href", "/workouts");
    await expect(map(page, "meals").getByRole("link", { name: "食事を記録する" })).toHaveAttribute("href", "/meals");

    await sql`UPDATE profiles SET locale = 'en' WHERE owner_id = ${userId}`;
    await page.reload();
    await expect(map(page, "workouts").getByRole("heading", { name: "Workout consistency" })).toBeVisible();
    await expect(map(page, "meals").getByRole("link", { name: "Log a meal" })).toBeVisible();
    await expect(map(page, "workouts").getByRole("grid", { name: "Workout consistency (last 53 weeks)" })).toBeVisible();
  });
});
