import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * Per-exercise progress and history (B-015, spec 6.6, 6.7, 14) against the production
 * build and this run's database. Records are made through the real session
 * API and dated into the past with a start-time correction; each test signs
 * in as its own user (Asia/Tokyo).
 */

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

async function send(page: Page, method: "post" | "patch" | "delete", path: string, data: unknown) {
  const response = await page.request[method](path, { headers: headers(), data });
  expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return response.status() === 204 ? null : response.json();
}

async function today(page: Page): Promise<string> {
  return (await (await page.request.get("/api/v1/contributions")).json()).today;
}

const shift = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

async function exerciseId(page: Page, name: string): Promise<string> {
  const catalog = await (await page.request.get("/api/v1/exercises")).json();
  return catalog.items.find((e: { name: string }) => e.name === name).id;
}

type SetValues = { weightKg?: number; reps: number; addedWeightKg?: number; kind?: "warmup" | "working" };

/**
 * A completed session started at `hourUtc` on local date `date` (Tokyo) with
 * the sets of one exercise; returns its id and version.
 */
async function recordSession(page: Page, date: string, exercise: string, sets: SetValues[], hourUtc = 3, name = "") {
  const session = await send(page, "post", "/api/v1/workout-sessions", name ? { name } : {});
  const entry = await send(page, "post", `/api/v1/workout-sessions/${session.id}/exercises`, { exerciseId: exercise });
  for (const set of sets) await send(page, "post", `/api/v1/workout-sessions/${session.id}/exercises/${entry.id}/sets`, set);
  const start = new Date(`${date}T${String(hourUtc).padStart(2, "0")}:00:00Z`);
  const done = await send(page, "patch", `/api/v1/workout-sessions/${session.id}`, {
    version: session.version,
    status: "completed",
    startedAt: start.toISOString(),
    endedAt: new Date(start.getTime() + 75 * 60_000).toISOString(),
  });
  return { id: done.id as string, version: done.version as number };
}

const chart = (page: Page) => page.getByTestId("progress-chart");
const dot = (page: Page, date: string) => chart(page).locator(`a[data-date="${date}"]`);
const progressUrl = (id: string) => `/workouts/exercises/${id}/progress`;

test.describe("種目別プログレス", () => {
  for (const locale of ["ja", "en"] as const) {
    test(`${locale}: each day of the numbers table is written 2026/06/05 and its link's name contains that visible text (UI-1, WCAG 2.5.3)`, async ({ page }) => {
      await signIn(page.context());
      if (locale === "en") {
        const { version } = (await (await page.request.get("/api/v1/profile")).json()) as { version: number };
        await send(page, "patch", "/api/v1/profile", { version, locale: "en" });
      }
      const day = await today(page);
      const bench = await exerciseId(page, "Barbell Bench Press");
      const days = [shift(day, -1), shift(day, -12)];
      for (const date of days) await recordSession(page, date, bench, [{ weightKg: 60, reps: 8 }]);

      await page.goto(progressUrl(bench));
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(locale === "en" ? "Barbell Bench Press progress" : "Barbell Bench Press のプログレス");
      await page.getByText(locale === "en" ? "Show the numbers (2 days)" : "数値で見る(2 日)").click();
      for (const date of days) {
        const link = page.locator(`.wp-table tbody tr[data-date="${date}"] th a`);
        await expect(link).toBeVisible();
        await expect(link).toHaveText(date.replaceAll("-", "/"));
        const name = (await link.getAttribute("aria-label")) ?? "";
        expect(name, `the name "${name}" holds the visible "${await link.innerText()}"`).toContain(await link.innerText());
        await expect(link).toHaveAccessibleName(name);
      }
    });
  }

  test("weighted: one point per day from two sessions, values on the axis, numbers table, metric and range switches kept in the URL", async ({
    page,
  }) => {
    await signIn(page.context());
    const day = await today(page);
    const bench = await exerciseId(page, "Barbell Bench Press");
    const dayA = shift(day, -3);
    const dayB = shift(day, -1);
    const old = shift(day, -120);
    // Day A: two sessions (1,280 + 640 = 1,920 kg; a heavier warm-up is not counted).
    await recordSession(page, dayA, bench, [{ weightKg: 80, reps: 8 }, { weightKg: 80, reps: 8 }, { kind: "warmup", weightKg: 100, reps: 3 }], 1);
    await recordSession(page, dayA, bench, [{ weightKg: 80, reps: 8 }], 9);
    const sessionB = await recordSession(page, dayB, bench, [{ weightKg: 60, reps: 8 }, { weightKg: 60, reps: 8 }]);
    await recordSession(page, old, bench, [{ weightKg: 40, reps: 10 }]);

    await page.goto(progressUrl(bench));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Barbell Bench Press のプログレス");
    await expect(page.getByRole("radio", { name: "90日" })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("radio", { name: "トータルボリューム" })).toHaveAttribute("aria-checked", "true");

    // Two days, scaled to 0–2,000 kg: 1,920 → 96 %, 960 → 48 %.
    await expect(chart(page).locator("a[data-date]")).toHaveCount(2);
    await expect(dot(page, dayA)).toHaveAttribute("data-value", "1920");
    await expect(dot(page, dayA)).toHaveAttribute("style", /bottom: 96%/);
    await expect(dot(page, dayB)).toHaveAttribute("data-value", "960");
    await expect(dot(page, dayB)).toHaveAttribute("style", /bottom: 48%/);
    // The drawn positions follow: A is higher than B and later dates are further right.
    const boxA = (await dot(page, dayA).boundingBox())!;
    const boxB = (await dot(page, dayB).boundingBox())!;
    expect(boxA.y).toBeLessThan(boxB.y);
    expect(boxA.x).toBeLessThan(boxB.x);
    expect(boxA.width).toBeGreaterThanOrEqual(44);
    await expect(chart(page)).toContainText("2,000");
    await expect(page.getByTestId("progress-summary")).toContainText("2 日分");
    await expect(page.getByTestId("progress-summary")).toContainText("960 kg");
    await expect(page.getByTestId("progress-summary")).toContainText("1,920 kg");

    // The numbers, newest first, with both values and the session count.
    await page.getByText("数値で見る(2 日)").click();
    const rows = page.locator(".wp-table tbody tr");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveAttribute("data-date", dayB);
    await expect(rows.nth(1)).toHaveAttribute("data-date", dayA);
    await expect(rows.nth(1).locator("td")).toHaveText(["1,920 kg", "80 kg", "2"]);
    await expect(rows.nth(0).locator("td")).toHaveText(["960 kg", "60 kg", "1"]);
    // The day column in the one full-date form (UI-1), the visible text inside the link's name.
    await expect(rows.nth(0).locator("th")).toHaveText(dayB.replaceAll("-", "/"));
    await expect(rows.nth(1).locator("th")).toHaveText(dayA.replaceAll("-", "/"));

    // Top weight: 80 → 80 %, 60 → 60 % of 100 kg.
    await page.getByRole("radio", { name: "最高重量" }).click();
    await expect(dot(page, dayA)).toHaveAttribute("data-value", "80");
    await expect(dot(page, dayA)).toHaveAttribute("style", /bottom: 80%/);
    await expect(dot(page, dayB)).toHaveAttribute("style", /bottom: 60%/);
    await expect(page).toHaveURL(`${progressUrl(bench)}?range=90d&metric=maxWeight`);

    // All time adds the session of 120 days ago; a reload keeps the choices.
    await page.getByRole("radio", { name: "全期間" }).click();
    await expect(chart(page).locator("a[data-date]")).toHaveCount(3);
    await expect(dot(page, old)).toHaveAttribute("data-value", "40");
    await expect(page).toHaveURL(`${progressUrl(bench)}?range=all&metric=maxWeight`);
    await page.reload();
    await expect(page.getByRole("radio", { name: "全期間" })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("radio", { name: "最高重量" })).toHaveAttribute("aria-checked", "true");
    await expect(chart(page).locator("a[data-date]")).toHaveCount(3);

    // 30 days leaves out nothing recent but the old session.
    await page.getByRole("radio", { name: "30日" }).click();
    await expect(chart(page).locator("a[data-date]")).toHaveCount(2);

    // A point opens that day's record.
    await dot(page, dayA).click();
    await expect(page).toHaveURL(`/workouts/${dayA}`);
    await page.goBack();
    await expect(page).toHaveURL(`${progressUrl(bench)}?range=30d&metric=maxWeight`);

    // Deleting a past session recounts the graph.
    await send(page, "delete", `/api/v1/workout-sessions/${sessionB.id}`, { version: sessionB.version });
    await page.reload();
    await expect(chart(page).locator("a[data-date]")).toHaveCount(1);
    await expect(dot(page, dayB)).toHaveCount(0);
  });

  test("bodyweight: total reps and top added weight; a day without added weight is not drawn as 0 kg", async ({ page }) => {
    await signIn(page.context());
    const day = await today(page);
    const pullUp = await exerciseId(page, "Pull-Up");
    const dayA = shift(day, -2);
    const dayB = shift(day, -1);
    await recordSession(page, dayA, pullUp, [{ reps: 10 }, { reps: 6, addedWeightKg: 10 }]);
    await recordSession(page, dayB, pullUp, [{ reps: 12 }]);

    await page.goto(progressUrl(pullUp));
    await expect(page.getByRole("radio", { name: "総回数" })).toHaveAttribute("aria-checked", "true");
    await expect(dot(page, dayA)).toHaveAttribute("data-value", "16");
    await expect(dot(page, dayB)).toHaveAttribute("data-value", "12");
    await expect(dot(page, dayA)).toHaveAttribute("style", /bottom: 80%/); // of 20

    await page.getByRole("radio", { name: "最大追加重量" }).click();
    await expect(chart(page).locator("a[data-date]")).toHaveCount(1);
    await expect(dot(page, dayA)).toHaveAttribute("data-value", "10");
    await page.getByText("数値で見る(2 日)").click();
    await expect(page.locator(`.wp-table tbody tr[data-date="${dayB}"] td`)).toHaveText(["12 回", "加重なし", "1"]);
    await expect(page.locator(`.wp-table tbody tr[data-date="${dayA}"] td`)).toHaveText(["16 回", "10 kg", "1"]);

    // The table is the keyboard way to each day: the chart's dots are not tab stops.
    await page.locator(".wp-table summary").focus();
    await page.keyboard.press("Tab");
    const first = page.locator(".wp-table tbody a").first();
    await expect(first).toBeFocused();
    const outline = await first.evaluate((el) => `${getComputedStyle(el).outlineStyle} ${getComputedStyle(el).outlineWidth}`);
    expect(outline).not.toMatch(/^none|\b0px$/);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`/workouts/${dayB}`);
  });

  test("the exercise screen links to its progress; empty, not found and unavailable states", async ({ page }) => {
    await signIn(page.context());
    const bench = await exerciseId(page, "Barbell Bench Press");
    await page.goto(`/workouts/exercises/${bench}`);
    await page.getByRole("link", { name: "プログレスを見る" }).click();
    await expect(page).toHaveURL(progressUrl(bench));

    await expect(page.getByRole("heading", { name: "この期間の記録はありません" })).toBeVisible();
    await expect(page.getByText("「全期間」で以前の記録も表示できます")).toBeVisible();
    await expect(page.getByRole("link", { name: "ワークアウトを記録する" })).toHaveAttribute("href", "/workouts");

    await page.goto(progressUrl(randomUUID()));
    await expect(page.getByRole("heading", { name: "種目が見つかりません" })).toBeVisible();

    let fail = true;
    await page.route("**/api/v1/exercises/*/progress*", (route) => (fail ? route.fulfill({ status: 500, body: "{}" }) : route.fallback()));
    await page.goto(progressUrl(bench));
    await expect(page.locator(".ui-unavailable")).toContainText("通信できなかったため、内容を表示できませんでした。");
    fail = false;
    await page.getByRole("button", { name: "再試行" }).click();
    await expect(page.getByRole("heading", { name: "この期間の記録はありません" })).toBeVisible();
  });
});

test.describe("履歴", () => {
  test("lists completed sessions newest first; dates open the day, exercises open their progress; the in-progress session is not listed", async ({
    page,
  }) => {
    await signIn(page.context());
    const day = await today(page);
    const bench = await exerciseId(page, "Barbell Bench Press");
    const pullUp = await exerciseId(page, "Pull-Up");
    await recordSession(page, shift(day, -5), bench, [{ weightKg: 80, reps: 8 }, { weightKg: 80, reps: 8 }], 3, "胸の日");
    await recordSession(page, shift(day, -1), pullUp, [{ reps: 10 }, { reps: 8, addedWeightKg: 5 }]);
    await send(page, "post", "/api/v1/workout-sessions", { name: "進行中" });

    await page.goto("/workouts");
    await page.getByRole("link", { name: "履歴" }).click();
    await expect(page).toHaveURL("/workouts/history");
    const sessions = page.locator("li[data-session-id]");
    await expect(sessions).toHaveCount(2);
    await expect(sessions.nth(0)).toContainText("名称未設定のセッション");
    await expect(sessions.nth(0)).toContainText("本番 2 セット · 18 回");
    await expect(sessions.nth(1)).toContainText("胸の日");
    await expect(sessions.nth(1)).toContainText("1 時間 15 分");
    await expect(sessions.nth(1)).toContainText("本番 2 セット · 1,280 kg");
    await expect(sessions.nth(1)).toContainText("合計ボリューム 1,280 kg");
    await expect(page.getByText("進行中")).toHaveCount(0);

    await sessions.nth(1).getByRole("link", { name: /の記録を開く$/ }).click();
    await expect(page).toHaveURL(`/workouts/${shift(day, -5)}`);
    await page.goBack();
    await page.locator("li[data-session-id]").nth(1).getByRole("link", { name: "Barbell Bench Press のプログレス" }).click();
    await expect(page).toHaveURL(progressUrl(bench));
  });

  test("pages 20 at a time with a button; empty and unavailable states", async ({ page }) => {
    await signIn(page.context());
    await page.goto("/workouts/history");
    await expect(page.getByRole("heading", { name: "完了したセッションはまだありません" })).toBeVisible();
    await expect(page.getByRole("link", { name: "ワークアウトを記録する" })).toHaveAttribute("href", "/workouts");

    const day = await today(page);
    const bench = await exerciseId(page, "Barbell Bench Press");
    for (let i = 1; i <= 21; i++) await recordSession(page, shift(day, -i), bench, [{ weightKg: 20, reps: i }]);
    await page.reload();
    await expect(page.locator("li[data-session-id]")).toHaveCount(20);
    await page.getByRole("button", { name: "さらに表示" }).click();
    await expect(page.locator("li[data-session-id]")).toHaveCount(21);
    await expect(page.locator("li[data-session-id]").last()).toContainText("420 kg");
    await expect(page.getByRole("button", { name: "さらに表示" })).toHaveCount(0);

    let fail = true;
    await page.route("**/api/v1/workout-history*", (route) => (fail ? route.fulfill({ status: 500, body: "{}" }) : route.fallback()));
    await page.reload();
    await expect(page.locator(".ui-unavailable")).toContainText("通信できなかったため、内容を表示できませんでした。");
    fail = false;
    await page.getByRole("button", { name: "再試行" }).click();
    await expect(page.locator("li[data-session-id]")).toHaveCount(20);
  });
});

test.describe("mobile (390px)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the chart, the switches and the history fit the width without a horizontal scroll", async ({ page }) => {
    await signIn(page.context());
    const day = await today(page);
    const bench = await exerciseId(page, "Barbell Bench Press");
    await recordSession(page, shift(day, -2), bench, [{ weightKg: 100, reps: 10 }]);
    await recordSession(page, shift(day, -1), bench, [{ weightKg: 100, reps: 12 }]);

    await page.goto(progressUrl(bench));
    await expect(chart(page).locator("a[data-date]")).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const plot = (await chart(page).boundingBox())!;
    expect(plot.x + plot.width).toBeLessThanOrEqual(390);
    // The chart is in the first screen, under the switches.
    expect(plot.y).toBeLessThan(844);
    await page.getByRole("radio", { name: "全期間" }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    // The numbers table fits its card: no column is cut off behind a scroll.
    await page.getByText(/数値で見る/).click();
    const scroll = page.locator(".wp-table__scroll");
    expect(await scroll.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

    await page.goto("/workouts/history");
    await expect(page.locator("li[data-session-id]")).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    const profile = await (await page.request.get("/api/v1/profile")).json();
    await send(page, "patch", "/api/v1/profile", { version: profile.version, locale: "en" });
    await page.goto(progressUrl(bench));
    await expect(page.getByRole("radio", { name: "All time" })).toBeVisible();
    // In English each switch stays one row: every option on the same line, none taller than one line.
    for (const group of [["30 days", "90 days", "1 year", "All time"], ["Total volume", "Top weight"]]) {
      const boxes = await Promise.all(group.map(async (name) => (await page.getByRole("radio", { name }).boundingBox())!));
      for (const [index, box] of boxes.entries()) {
        expect(box.y, group[index]).toBe(boxes[0]!.y);
        expect(box.height, group[index]).toBeLessThanOrEqual(46);
        expect(box.x + box.width, group[index]).toBeLessThanOrEqual(390);
      }
    }
    await page.getByText("Show the numbers (2 days)").click();
    expect(await scroll.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});

/**
 * A figure keeps its unit on the same line wherever the summary wraps (FIX-20,
 * DESIGN.md Copy; WK-5 design review: 「最新 1,430 / kg」 at 320px ja). Returns
 * each "figure unit" whose characters lie on more than one line, and how many
 * lines the whole text takes. A " · " separator stays at the end of a line,
 * never the start of the next (as MetaParts, WK-5): each dot with the
 * character before it is returned when split too, and so is a split 最新,
 * 最大 or 最速 (Japanese may break between any two kanji).
 */
async function splitFigures(line: Locator) {
  return line.evaluate((el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const split: string[] = [];
    const tops = (range: Range) => new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top)));
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const match of node.textContent!.matchAll(/\d[\d,.:]*\s(kg|回|reps?|日分|日|days?|km|\/km)/g)) {
        const range = document.createRange();
        range.setStart(node, match.index!);
        range.setEnd(node, match.index! + match[0].length);
        if (tops(range).size > 1) split.push(match[0]);
      }
      for (const match of node.textContent!.matchAll(/\S\s?·|最新|最大|最速/g)) {
        const range = document.createRange();
        range.setStart(node, match.index!);
        range.setEnd(node, match.index! + match[0].length);
        if (tops(range).size > 1) split.push(match[0]);
      }
    }
    const whole = document.createRange();
    whole.selectNodeContents(el);
    return { split, lines: tops(whole).size };
  });
}

test.describe("a figure keeps its unit on one line, a separator ends a line (FIX-20)", () => {
  for (const locale of ["ja", "en"] as const) {
    for (const width of [320, 390]) {
      test(`${width}px ${locale}: the strength summary and the numbers toggle never split a 4-digit value from kg or a count from its days`, async ({ page }) => {
        await page.setViewportSize({ width, height: 844 });
        await signIn(page.context());
        if (locale === "en") {
          const { version } = (await (await page.request.get("/api/v1/profile")).json()) as { version: number };
          await send(page, "patch", "/api/v1/profile", { version, locale: "en" });
        }
        const day = await today(page);
        const bench = await exerciseId(page, "Barbell Bench Press");
        // Latest 1,430 kg (71.5 × 20), highest 2,000 kg (100 × 10 × 2) twelve days back.
        await recordSession(page, shift(day, -12), bench, [{ weightKg: 100, reps: 10 }, { weightKg: 100, reps: 10 }]);
        await recordSession(page, shift(day, -1), bench, [{ weightKg: 71.5, reps: 20 }]);

        await page.goto(progressUrl(bench));
        const summary = page.getByTestId("progress-summary");
        await expect(summary).toBeVisible();
        await expect(summary).toContainText(locale === "ja" ? /2\s日分\s· 最新 1,430\skg(.+)· 最大 2,000\skg/ : /2\sdays\s· latest 1,430\skg \(.+\)\s· highest 2,000\skg/);
        const shown = await splitFigures(summary);
        expect(shown.split).toEqual([]);
        // At 320px the summary does wrap, so the check above is about a real break.
        if (width === 320) expect(shown.lines).toBeGreaterThan(1);

        await page.getByRole("radio", { name: locale === "ja" ? "最高重量" : "Top weight" }).click();
        await expect(summary).toContainText(locale === "ja" ? /最新 71.5\skg/ : /latest 71.5\skg/);
        expect((await splitFigures(summary)).split).toEqual([]);

        const toggle = page.locator(".wp-table summary");
        await expect(toggle).toHaveText(locale === "ja" ? /数値で見る\(2\s日\)/ : /Show the numbers \(2\sdays\)/);
        expect((await splitFigures(toggle)).split).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      });
    }
  }
});
