import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

import { splitPieces } from "./line-breaks";

/**
 * Cardio after WK-4 (WK-5, spec 6.7 有酸素, 5.1, 11.2) against the production
 * build and this run's database: the exercise progress of a cardio exercise
 * (total time, total distance and average pace per day, the period switch and
 * the way to each day), the copy that counts cardio entries as 記録 … 件 and
 * never as 本番セット, the cardio time on Today, and the consistency map level
 * of a cardio session. Records are made through the real APIs and dated into
 * the past with a start-time correction; each test signs in as its own user
 * (Asia/Tokyo).
 */

const API = "/api/v1/workout-sessions";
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
  const found = catalog.items.find((e: { name: string }) => e.name === name);
  expect(found, name).toBeDefined();
  return found.id;
}

async function useEnglish(page: Page) {
  const profile = await (await page.request.get("/api/v1/profile")).json();
  await send(page, "patch", "/api/v1/profile", { version: profile.version, locale: "en" });
}

type Values = Record<string, unknown>;
type Part = { exercise: string; sets: Values[] };

/** A session with these exercises and sets; completed at `hourUtc` on local date `date` (Tokyo) unless `active`. */
async function recordSession(page: Page, parts: Part[], options: { date?: string; hourUtc?: number; active?: boolean } = {}) {
  const session = await send(page, "post", API, {});
  for (const part of parts) {
    const entry = await send(page, "post", `${API}/${session.id}/exercises`, { exerciseId: part.exercise });
    for (const set of part.sets) await send(page, "post", `${API}/${session.id}/exercises/${entry.id}/sets`, set);
  }
  if (options.active) return { id: session.id as string };
  const body: Values = { version: session.version, status: "completed" };
  if (options.date) {
    const start = new Date(`${options.date}T${String(options.hourUtc ?? 3).padStart(2, "0")}:00:00Z`);
    body.startedAt = start.toISOString();
    body.endedAt = new Date(start.getTime() + 75 * 60_000).toISOString();
  }
  const done = await send(page, "patch", `${API}/${session.id}`, body);
  return { id: done.id as string };
}

const chart = (page: Page) => page.getByTestId("progress-chart");
const dot = (page: Page, date: string) => chart(page).locator(`a[data-date="${date}"]`);
const progressUrl = (id: string) => `/workouts/exercises/${id}/progress`;
const tableRow = (page: Page, date: string) => page.locator(`.wp-table tbody tr[data-date="${date}"] td`);

/**
 * Running on three days: `dayA` two sessions (30:15 over 5.25 km, 10:00 with
 * no distance; 20:00 over 4 km), `dayB` one entry with no distance, and
 * `old` 40 days back (out of 30 days, in 90 days).
 */
async function seedRuns(page: Page) {
  const day = await today(page);
  const running = await exerciseId(page, "Running");
  const dayA = shift(day, -3);
  const dayB = shift(day, -1);
  const old = shift(day, -40);
  await recordSession(page, [{ exercise: running, sets: [{ durationSeconds: 1815, distanceM: 5250 }, { durationSeconds: 600 }] }], { date: dayA, hourUtc: 1 });
  await recordSession(page, [{ exercise: running, sets: [{ durationSeconds: 1200, distanceM: 4000 }] }], { date: dayA, hourUtc: 9 });
  await recordSession(page, [{ exercise: running, sets: [{ durationSeconds: 900 }] }], { date: dayB });
  await recordSession(page, [{ exercise: running, sets: [{ durationSeconds: 3000, distanceM: 10000 }] }], { date: old });
  return { running, dayA, dayB, old };
}

/**
 * Each " · " part of a meta line stays on one line (WK-5 design review): an
 * inline part split across lines has more than one client rect. Returns the
 * number of lines the whole line takes, so a test can show it did wrap.
 */
async function expectPartsUnbroken(line: Locator, parts: number) {
  const spans = line.locator(".wk-meta-part");
  await expect(spans).toHaveCount(parts);
  for (const span of await spans.all()) {
    expect(await span.evaluate((el) => el.getClientRects().length), await span.innerText()).toBe(1);
  }
  return line.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size;
  });
}

/** Every option of a segmented control fits its row and the screen, checked one included (WK-4 lesson). */
async function expectOptionsInside(group: Locator, width: number) {
  for (const option of await group.getByRole("radio").all()) {
    const box = (await option.boundingBox())!;
    expect(box.x, await option.innerText()).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, await option.innerText()).toBeLessThanOrEqual(width);
    expect(await option.evaluate((el) => el.scrollWidth <= el.clientWidth), await option.innerText()).toBe(true);
  }
}

test.describe("cardio exercise progress (spec 6.7 有酸素)", () => {
  test("total time per day, then total distance and average pace; a day without a distance has no point; the table, the period and the way to each day", async ({ page }) => {
    await signIn(page.context());
    const { running, dayA, dayB, old } = await seedRuns(page);

    // The exercise screen links to it now (WK-4 left it out).
    await page.goto(`/workouts/exercises/${running}`);
    await page.getByRole("link", { name: "プログレスを見る" }).click();
    await expect(page).toHaveURL(progressUrl(running));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Running のプログレス");

    const metric = page.getByRole("radiogroup", { name: "表示する値" });
    await expect(metric.getByRole("radio")).toHaveText(["合計時間", "合計距離", "平均ペース"]);
    await expect(metric.getByRole("radio", { name: "合計時間" })).toHaveAttribute("aria-checked", "true");
    await expect(page.locator(".wp-hint")).toHaveText("記録の時間の合計");
    // One point per day: dayA's two sessions are one point, 30:15 + 10:00 + 20:00 = 1:00:15 (in minutes on the chart).
    await expect(chart(page).locator("a[data-date]")).toHaveCount(3);
    await expect(dot(page, dayA)).toHaveAttribute("data-value", "60.25");
    await expect(dot(page, dayA)).toHaveAttribute("title", /: 1:00:15$/);
    await expect(dot(page, dayB)).toHaveAttribute("data-value", "15");
    await expect(dot(page, old)).toHaveAttribute("data-value", "50");
    // The value axis reads as clocks: 0 to 100 minutes.
    await expect(chart(page).locator(".wp-chart__tick")).toHaveText(["0:00", "50:00", "1:40:00"]);
    await expect(dot(page, dayA)).toHaveAttribute("style", /bottom: 60\.25%/);
    await expect(page.getByTestId("progress-summary")).toContainText(/3\s日分\s· 最新\s15:00(.+)· 最大\s1:00:15(.+)/);

    // The numbers, newest first, with each day's link.
    await page.getByText("数値で見る(3 日)").click();
    await expect(page.locator(".wp-table thead th")).toHaveText(["日付", "時間", "距離", "ペース"]);
    await expect(tableRow(page, dayB)).toHaveText(["15:00", "距離なし", "距離なし"]);
    // 9.25 km; pace over the entries with a distance: (30:15 + 20:00) / 9.25 km = 5:26 /km.
    await expect(tableRow(page, dayA)).toHaveText(["1:00:15", "9.25 km", "5:26 /km"]);
    await expect(tableRow(page, old)).toHaveText(["50:00", "10 km", "5:00 /km"]);

    await metric.getByRole("radio", { name: "合計距離" }).click();
    await expect(page).toHaveURL(/metric=distance/);
    await expect(page.locator(".wp-hint")).toHaveText("記録の距離の合計(距離のない日は点がありません)");
    await expect(chart(page).locator("a[data-date]")).toHaveCount(2);
    await expect(dot(page, dayB)).toHaveCount(0);
    await expect(dot(page, dayA)).toHaveAttribute("data-value", "9.25");
    await expect(dot(page, dayA)).toHaveAttribute("title", /: 9\.25\skm$/);

    await metric.getByRole("radio", { name: "平均ペース" }).click();
    await expect(page).toHaveURL(/metric=pace/);
    await expect(chart(page).locator("a[data-date]")).toHaveCount(2);
    await expect(dot(page, dayA)).toHaveAttribute("title", /: 5:26\s\/km$/);
    await expect(dot(page, old)).toHaveAttribute("title", /: 5:00\s\/km$/);
    // Minutes per km on a clock axis; the best pace is the lowest one.
    await expect(chart(page).locator(".wp-chart__tick")).toHaveText(["0:00", "5:00", "10:00"]);
    await expect(page.getByTestId("progress-summary")).toContainText(/2\s日分\s· 最新\s5:26\s\/km(.+)· 最速\s5:00\s\/km(.+)/);

    // The period: 30 days leaves out the run 40 days back, and keeps the chosen value.
    await page.getByRole("radio", { name: "30日" }).click();
    await expect(page).toHaveURL(/range=30d/);
    await expect(page).toHaveURL(/metric=pace/);
    await expect(chart(page).locator("a[data-date]")).toHaveCount(1);
    await expect(dot(page, old)).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("radio", { name: "平均ペース" })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("radio", { name: "30日" })).toHaveAttribute("aria-checked", "true");

    // Each day opens its record, where the day's sessions are (spec 6.7).
    await dot(page, dayA).click();
    await expect(page).toHaveURL(`/workouts/${dayA}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("ワークアウト");
    await expect(page.locator(".ui-daynav time")).toHaveAttribute("datetime", dayA);
    await expect(page.locator(".wk-day__list .ui-list-row")).toHaveCount(2);
  });

  test("a period with entries but none with a distance says so for distance and pace", async ({ page }) => {
    await signIn(page.context());
    const day = await today(page);
    const walking = await exerciseId(page, "Walking");
    await recordSession(page, [{ exercise: walking, sets: [{ durationSeconds: 1500 }] }], { date: shift(day, -1) });
    await page.goto(`${progressUrl(walking)}?metric=pace`);
    await expect(page.getByRole("heading", { name: "距離のある記録はありません" })).toBeVisible();
    await page.getByRole("radio", { name: "合計時間" }).click();
    await expect(chart(page).locator("a[data-date]")).toHaveCount(1);
  });

  for (const width of [320, 390, 1280] as const) {
    test(`English at ${width}px: labels, units and the table; the switches and the table fit`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await signIn(page.context());
      const { running, dayA, dayB } = await seedRuns(page);
      // Japanese first: the longest labels of each locale fit.
      await page.goto(progressUrl(running));
      await expectOptionsInside(page.getByRole("radiogroup", { name: "表示する値" }), width);
      await expectOptionsInside(page.getByRole("radiogroup", { name: "期間" }), width);
      await useEnglish(page);
      await page.goto(progressUrl(running));
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Running progress");
      const metric = page.getByRole("radiogroup", { name: "Value" });
      await expect(metric.getByRole("radio")).toHaveText(["Total time", "Distance", "Avg pace"]);
      await expect(page.locator(".wp-hint")).toHaveText("Sum of the entries' times");
      await expectOptionsInside(metric, width);
      // The longest axis label (1:40:00) is whole, inside the chart.
      const chartBox = (await chart(page).boundingBox())!;
      await expect(chart(page).locator(".wp-chart__tick").last()).toHaveText("1:40:00");
      for (const tick of await chart(page).locator(".wp-chart__tick").all()) expect((await tick.boundingBox())!.x, await tick.innerText()).toBeGreaterThanOrEqual(chartBox.x);
      // The period switch is not WK-5's; its English labels are checked from 390px (progress.spec.ts).
      if (width >= 390) await expectOptionsInside(page.getByRole("radiogroup", { name: "Period" }), width);
      await metric.getByRole("radio", { name: "Avg pace" }).click();
      await expectOptionsInside(metric, width);
      await expect(page.locator(".wp-hint")).toHaveText("Average over the entries with a distance: time ÷ distance (lower is faster)");
      await expect(page.getByTestId("progress-summary")).toContainText(/fastest\s5:00\s\/km/);
      await page.getByText("Show the numbers (3 days)").click();
      await expect(page.locator(".wp-table thead th")).toHaveText(["Date", "Time", "Distance", "Pace"]);
      await expect(tableRow(page, dayB)).toHaveText(["15:00", "None", "None"]);
      await expect(tableRow(page, dayA)).toHaveText(["1:00:15", "9.25 km", "5:26 /km"]);
      for (const header of await page.locator(".wp-table thead th").all()) {
        expect(await header.evaluate((el) => el.getClientRects().length === 1 && el.scrollHeight <= parseFloat(getComputedStyle(el).lineHeight) + 8), await header.innerText()).toBe(true);
      }
      // "None" stays on one line (a short word, WK-5 design review).
      if (width >= 390) for (const none of await page.locator(".wp-table td.wp-table__none").all()) expect(
            await none.evaluate((el) => {
              const range = document.createRange();
              range.selectNodeContents(el);
              return range.getClientRects().length;
            }),
          ).toBe(1);
      // From 390px every column is in view; at 320px the table scrolls inside its own box, never the page.
      const scroll = page.locator(".wp-table__scroll");
      if (width >= 390) expect(await scroll.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
  }
});

test.describe("the cardio summary keeps clocks, units, labels and dates whole (FIX-20)", () => {
  for (const locale of ["ja", "en"] as const) {
    test(`320px ${locale}: total time and average pace`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 844 });
      await signIn(page.context());
      if (locale === "en") await useEnglish(page);
      const { running } = await seedRuns(page);
      await page.goto(progressUrl(running));
      const summary = page.getByTestId("progress-summary");
      await expect(summary).toContainText(locale === "ja" ? /最新\s15:00(.+)· 最大\s1:00:15/ : /latest\s15:00 \(.+\)\s· highest\s1:00:15/);
      let shown = await splitPieces(summary);
      expect(shown.split).toEqual([]);
      expect(shown.lines).toBeGreaterThan(1);

      await page.getByRole("radio", { name: locale === "ja" ? "平均ペース" : "Avg pace" }).click();
      await expect(summary).toContainText(locale === "ja" ? /最新\s5:26\s\/km(.+)· 最速\s5:00\s\/km/ : /latest\s5:26\s\/km \(.+\)\s· fastest\s5:00\s\/km/);
      shown = await splitPieces(summary);
      expect(shown.split).toEqual([]);
      expect(shown.lines).toBeGreaterThan(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    });
  }
});

test.describe("cardio entries are 記録 … 件, never 本番セット (WK-4 review)", () => {
  test("a cardio-only session: the day list, the summary and the delete confirmation count entries", async ({ page }) => {
    await signIn(page.context());
    const running = await exerciseId(page, "Running");
    const { id } = await recordSession(page, [{ exercise: running, sets: [{ durationSeconds: 1815, distanceM: 5250 }, { durationSeconds: 300 }] }]);

    await page.goto("/workouts");
    const row = page.locator(".wk-day__list .ui-list-row").first();
    await expect(row).toBeVisible();
    await expect(row).toContainText("1 種目 · 記録 2 件 · 有酸素 35:15");
    await expect(row).not.toContainText("本番");

    await page.goto(`/workouts/sessions/${id}`);
    const summary = page.locator(".wk-summary");
    await expect(summary.getByRole("term")).toHaveText(["開始", "所要時間", "有酸素の記録", "有酸素の時間", "有酸素の距離"]);
    await expect(summary.getByRole("definition").nth(2)).toHaveText("2");
    await page.getByRole("button", { name: "セッションを削除" }).click();
    const dialog = page.getByRole("dialog", { name: "このセッションを削除しますか" });
    await expect(dialog).toContainText("記録 2 件も削除されます(元に戻せません)");
    await expect(dialog).not.toContainText("本番");
  });

  test("a mixed session names its working sets and its entries apart; so does the discard of a session in progress", async ({ page }) => {
    await signIn(page.context());
    const running = await exerciseId(page, "Running");
    const bench = await exerciseId(page, "Barbell Bench Press");
    const parts = [
      { exercise: bench, sets: [{ weightKg: 60, reps: 8 }] },
      { exercise: running, sets: [{ durationSeconds: 1815, distanceM: 5250 }] },
    ];
    const { id } = await recordSession(page, parts, { active: true });

    await page.goto("/workouts");
    const row = page.locator(".wk-day__list .ui-list-row").first();
    await expect(row).toContainText("2 種目 · 本番 1 セット · 記録 1 件 · 480 kg · 有酸素 30:15");

    await page.goto(`/workouts/sessions/${id}`);
    const summary = page.locator(".wk-summary");
    await expect(summary.getByRole("term")).toHaveText(["開始", "記録済みの本番セット", "有酸素の記録", "ボリューム", "有酸素の時間", "有酸素の距離"]);
    await expect(summary.getByRole("definition").nth(1)).toHaveText("1");
    await expect(summary.getByRole("definition").nth(2)).toHaveText("1");
    await page.getByRole("button", { name: "セッションを破棄" }).click();
    const dialog = page.getByRole("dialog", { name: "このセッションを破棄しますか" });
    await expect(dialog).toContainText("本番セット 1 件と記録 1 件も削除されます(元に戻せません)");
    await dialog.getByRole("button", { name: "キャンセル" }).click();

    // Starting another while it is in progress: the discard names both too.
    await page.goto("/workouts");
    await page.getByRole("button", { name: "空のセッションを開始" }).click();
    const conflict = page.getByRole("dialog", { name: "進行中のセッションがあります" });
    await expect(conflict.getByRole("term")).toHaveText(["名称", "開始", "記録済みの本番セット", "有酸素の記録"]);
    await expect(conflict).toContainText("本番セット 1 件と記録 1 件も削除されます(元に戻せません)");
  });

  test("a cardio-only session in progress: the discard on starting another counts entries; with nothing recorded, completing asks about entries", async ({ page }) => {
    await signIn(page.context());
    const running = await exerciseId(page, "Running");
    const { id } = await recordSession(page, [{ exercise: running, sets: [{ durationSeconds: 600 }] }], { active: true });
    await page.goto("/workouts");
    await page.getByRole("button", { name: "空のセッションを開始" }).click();
    const conflict = page.getByRole("dialog", { name: "進行中のセッションがあります" });
    await expect(conflict.getByRole("term")).toHaveText(["名称", "開始", "有酸素の記録"]);
    await expect(conflict).toContainText("記録 1 件も削除されます(元に戻せません)");
    await conflict.getByRole("button", { name: "キャンセル" }).click();

    // Its only entry deleted: nothing recorded, and the ask speaks of entries.
    const session = await (await page.request.get(`${API}/${id}`)).json();
    const entry = session.exercises[0];
    await send(page, "delete", `${API}/${id}/exercises/${entry.id}/sets/${entry.sets[0].id}`, { version: entry.sets[0].version });
    await page.goto(`/workouts/sessions/${id}`);
    await expect(page.locator(".wk-summary").getByRole("term")).toHaveText(["開始", "有酸素の記録"]);
    await page.locator(".ui-action-bar").getByRole("button", { name: "完了する" }).click();
    const ask = page.getByRole("dialog", { name: "有酸素の記録がありません" });
    await expect(ask).toBeVisible();
  });

  test("English: entries in the day list and the delete confirmation", async ({ page }) => {
    await signIn(page.context());
    await useEnglish(page);
    const running = await exerciseId(page, "Running");
    const { id } = await recordSession(page, [{ exercise: running, sets: [{ durationSeconds: 1815 }] }]);
    await page.goto("/workouts");
    await expect(page.locator(".wk-day__list .ui-list-row").first()).toContainText("1 exercise · 1 entry · cardio 30:15");
    await page.goto(`/workouts/sessions/${id}`);
    await expect(page.locator(".wk-summary").getByRole("term")).toHaveText(["Started", "Duration", "Cardio entries", "Cardio time"]);
    await page.getByRole("button", { name: "Delete session" }).click();
    await expect(page.getByRole("dialog", { name: "Delete this session?" })).toContainText("Its 1 entry is deleted too (this can't be undone)");
  });

  test("history: a cardio exercise links to its progress, and one without an entry reads 記録なし", async ({ page }) => {
    await signIn(page.context());
    const running = await exerciseId(page, "Running");
    const bench = await exerciseId(page, "Barbell Bench Press");
    await recordSession(page, [
      { exercise: bench, sets: [{ weightKg: 60, reps: 8 }] },
      { exercise: running, sets: [] },
    ]);
    await recordSession(page, [{ exercise: running, sets: [{ durationSeconds: 1815, distanceM: 5250 }] }]);
    await page.goto("/workouts/history");
    const lines = page.locator(".wh-exercise").filter({ hasText: "Running" });
    await expect(lines).toHaveCount(2);
    await expect(lines.nth(0)).toContainText("記録 1 件 · 30:15 · 5.25 km");
    await expect(lines.nth(1)).toContainText("記録なし");
    await lines.nth(0).getByRole("link", { name: "Running のプログレス" }).click();
    await expect(page).toHaveURL(progressUrl(running));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Running のプログレス");
  });

  for (const width of [320, 390] as const) {
    test(`history at ${width}px: a cardio line that wraps keeps its amount clear of the row's bottom edge`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await signIn(page.context());
      const running = await exerciseId(page, "Running");
      await recordSession(page, [{ exercise: running, sets: Array.from({ length: 12 }, () => ({ durationSeconds: 3725, distanceM: 12340 })) }]);
      await page.goto("/workouts/history");
      const line = page.locator(".wh-exercise").first();
      const amount = line.locator(".wh-exercise__amount");
      await expect(amount).toHaveText("記録 12 件 · 12:25:00 · 148.08 km");
      const [lineBox, nameBox, amountBox] = await Promise.all([line.boundingBox(), line.locator(".wh-exercise__name").boundingBox(), amount.boundingBox()]);
      // Wrapped under the name, its text sits 8px or more above the row's bottom edge,
      // and the space above it (below the name's text) is the same within 3px.
      expect(amountBox!.y).toBeGreaterThanOrEqual(nameBox!.y + nameBox!.height - 1);
      const textRect = (locator: typeof amount) =>
        locator.evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          const rect = range.getBoundingClientRect();
          return { top: rect.top, bottom: rect.bottom };
        });
      const [nameText, amountText] = await Promise.all([textRect(line.locator(".wh-exercise__name")), textRect(amount)]);
      const below = lineBox!.y + lineBox!.height - amountText.bottom;
      const above = amountText.top - nameText.bottom;
      expect(below).toBeGreaterThanOrEqual(8);
      expect(Math.abs(above - below), `above ${above}, below ${below}`).toBeLessThanOrEqual(3);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
  }
});

test.describe("Today and the consistency map", () => {
  test("Today's session in progress counts its sets and entries apart and adds the cardio time (spec 5.1)", async ({ page }) => {
    await signIn(page.context());
    const running = await exerciseId(page, "Running");
    const bench = await exerciseId(page, "Barbell Bench Press");
    await recordSession(
      page,
      [
        { exercise: bench, sets: [{ weightKg: 60, reps: 8 }, { weightKg: 60, reps: 8 }] },
        { exercise: running, sets: [{ durationSeconds: 1815, distanceM: 5250 }, { durationSeconds: 600 }] },
      ],
      { active: true },
    );
    await page.goto("/today");
    const workout = page.getByTestId("today-workout");
    await expect(workout).toContainText("進行中のセッション");
    await expect(workout.locator(".td-muted").first()).toHaveText(/^\d{1,2}:\d{2} 開始\s· 本番\s2\sセット\s· 記録\s2\s件\s· 有酸素\s40:15$/);

    await useEnglish(page);
    await page.reload();
    await expect(page.getByTestId("today-workout").locator(".td-muted").first()).toHaveText(/^Started .+\s· 2\sworking sets\s· 2\sentries\s· cardio\s40:15$/);
  });

  test("a cardio-only session in progress on Today names only its entries", async ({ page }) => {
    await signIn(page.context());
    const running = await exerciseId(page, "Running");
    await recordSession(page, [{ exercise: running, sets: [{ durationSeconds: 1815 }] }], { active: true });
    await page.goto("/today");
    await expect(page.getByTestId("today-workout").locator(".td-muted").first()).toHaveText(/^\d{1,2}:\d{2} 開始\s· 記録\s1\s件\s· 有酸素\s30:15$/);
  });

  for (const locale of ["ja", "en"] as const) {
    test(`320px ${locale}: the Today meta line and the day list row break only between their parts`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 800 });
      await signIn(page.context());
      if (locale === "en") await useEnglish(page);
      const running = await exerciseId(page, "Running");
      const bench = await exerciseId(page, "Barbell Bench Press");
      const parts = [
        { exercise: bench, sets: [{ weightKg: 60, reps: 8 }, { weightKg: 60, reps: 8 }] },
        { exercise: running, sets: [{ durationSeconds: 1815, distanceM: 5250 }, { durationSeconds: 600 }] },
      ];
      await recordSession(page, parts);
      await recordSession(page, parts, { active: true });

      await page.goto("/today");
      const meta = page.getByTestId("today-workout-meta");
      await expect(meta).toBeVisible();
      // Started · sets · entries · cardio time: wrapped, never inside a part.
      expect(await expectPartsUnbroken(meta, 4)).toBeGreaterThan(1);

      await page.goto("/workouts");
      const row = page.locator(".wk-day__list .ui-list-row").first();
      await expect(row).toBeVisible();
      const stats = row.locator(".ui-list-row__meta").nth(1);
      // Exercises · sets · entries · volume · cardio time.
      expect(await expectPartsUnbroken(stats, 5)).toBeGreaterThan(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    });
  }

  for (const locale of ["ja", "en"] as const) {
    test(`390px ${locale}: a heatmap table cell with sets and cardio keeps each part on one line`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await signIn(page.context());
      if (locale === "en") await useEnglish(page);
      const day = await today(page);
      const running = await exerciseId(page, "Running");
      const bench = await exerciseId(page, "Barbell Bench Press");
      await recordSession(page, [{ exercise: bench, sets: [{ weightKg: 60, reps: 8 }, { weightKg: 60, reps: 8 }] }, { exercise: running, sets: [{ durationSeconds: 1500 }] }], { date: shift(day, -1) });
      await page.goto("/progress");
      await page.getByTestId("heatmap-workouts").locator(".hm__table summary").click();
      const cell = page.getByTestId("heatmap-workouts").getByRole("table").getByRole("row").nth(1).getByRole("cell").last();
      await expect(cell).toHaveText(locale === "ja" ? "本番セット 2 件 · 有酸素 25 分" : "2 working sets · 25 min cardio");
      // At 390 each part fits on one line: a break, if any, comes between them.
      const parts = cell.locator(".hm__part");
      await expect(parts).toHaveCount(2);
      for (const part of await parts.all()) {
        expect(await part.evaluate((el) => el.getClientRects().length), await part.innerText()).toBe(1);
      }
    });
  }

  for (const locale of ["ja", "en"] as const) {
    test(`320px ${locale}: the open heatmap table with a two-digit set count and cardio stays inside its card; a number keeps its unit`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 800 });
      await signIn(page.context());
      if (locale === "en") await useEnglish(page);
      const day = await today(page);
      const running = await exerciseId(page, "Running");
      const bench = await exerciseId(page, "Barbell Bench Press");
      const sets = Array.from({ length: 12 }, () => ({ weightKg: 60, reps: 8 }));
      await recordSession(page, [{ exercise: bench, sets }, { exercise: running, sets: [{ durationSeconds: 7500 }] }], { date: shift(day, -1) });
      await page.goto("/progress");
      const map = page.getByTestId("heatmap-workouts");
      await map.locator(".hm__table summary").click();
      const cell = map.getByRole("table").getByRole("row").nth(1).getByRole("cell").last();
      await expect(cell).toHaveText(locale === "ja" ? "本番セット 12 件 · 有酸素 125 分" : "12 working sets · 125 min cardio");
      // The selected-day line under the map reads the same day.
      await map.locator(`a[data-date="${shift(day, -1)}"]`).hover();
      await expect(page.getByTestId("heatmap-workouts-detail")).toContainText(locale === "ja" ? "本番セット 12 件" : "12 working sets");

      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
      const [mapBox, tableBox, detailBox] = await Promise.all([map.boundingBox(), map.getByRole("table").boundingBox(), page.getByTestId("heatmap-workouts-detail").boundingBox()]);
      for (const box of [tableBox!, detailBox!]) {
        expect(box.x).toBeGreaterThanOrEqual(mapBox!.x - 0.5);
        expect(box.x + box.width).toBeLessThanOrEqual(mapBox!.x + mapBox!.width + 0.5);
      }
      // Wherever the cell wraps, "12 件" / "125 分" (en "12 working", "125 min") stay on one line.
      const splitNumbers = await cell.evaluate((el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const split: string[] = [];
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          for (const match of node.textContent!.matchAll(/\d+\s(件|分|working|min)/g)) {
            const range = document.createRange();
            range.setStart(node, match.index!);
            range.setEnd(node, match.index! + match[0].length);
            if (new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size > 1) split.push(match[0]);
          }
        }
        return split;
      });
      expect(splitNumbers).toEqual([]);
    });
  }

  test("the map shades a cardio session by its time: one set per 10 minutes, rounded up (spec 11.2)", async ({ page }) => {
    await signIn(page.context());
    const day = await today(page);
    const running = await exerciseId(page, "Running");
    // 61 minutes = 7 sets (level 2) the day before; 10 minutes = 1 set (level 1) two days before.
    await recordSession(page, [{ exercise: running, sets: [{ durationSeconds: 3660 }] }], { date: shift(day, -1) });
    await recordSession(page, [{ exercise: running, sets: [{ durationSeconds: 600 }] }], { date: shift(day, -2) });
    await page.goto("/progress");
    const map = page.getByTestId("heatmap-workouts");
    await expect(map.locator(`a[data-date="${shift(day, -1)}"]`)).toHaveAttribute("data-level", "2");
    await expect(map.locator(`a[data-date="${shift(day, -1)}"]`)).toHaveAccessibleName(/: 有酸素\s61\s分$/);
    await expect(map.locator(`a[data-date="${shift(day, -2)}"]`)).toHaveAttribute("data-level", "1");
  });
});
