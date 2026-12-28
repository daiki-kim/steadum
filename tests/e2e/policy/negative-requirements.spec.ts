import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";
import postgres from "postgres";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * Negative requirements and policy text (GAP-3) against the production build
 * with a real session and this run's database:
 *
 * - 3.1-4  no offline sync: no Service Worker is registered, no web manifest.
 * - 9.2-7  no AI prediction or automatic roadmap on Body goal, Progress and Today: no
 *          prediction/recommendation wording, no future date other than the
 *          goal's own deadline, no recommended intake or pace on the goal screens.
 * - 15-1   the settings privacy note, word for word (ja, en).
 * - 15-5   the meals disclaimer's "no guarantee of completeness or fit" sentence, word for word (ja, en).
 */

let sql: postgres.Sql;

test.beforeAll(() => {
  sql = postgres(process.env.E2E_DATABASE_URL!, { max: 2, onnotice: () => undefined });
});

test.afterAll(async () => {
  await sql.end();
});

const headers = () => ({ Origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

async function setLocale(ownerId: string, locale: "ja" | "en") {
  await sql`UPDATE profiles SET locale = ${locale} WHERE owner_id = ${ownerId}`;
}

/** Each area's main content, once its data has loaded (no loading status left). */
async function mainText(page: Page): Promise<string> {
  const main = page.locator("main");
  await expect(main.getByRole("status").filter({ hasText: /読み込み中|Loading/ })).toHaveCount(0);
  return main.innerText();
}

test.describe("3.1-4 no offline sync: no Service Worker, no manifest", () => {
  test("no page registers a Service Worker or links a web manifest, and the usual SW/manifest addresses do not exist", async ({ page, context }) => {
    // Record any register() call, even one that would fail or be made after load. Patched on the
    // prototype, so a register() reached through another ServiceWorkerContainer reference is seen too.
    await context.addInitScript(() => {
      const calls: string[] = [];
      (window as unknown as { __swRegisterCalls: string[] }).__swRegisterCalls = calls;
      if (typeof ServiceWorkerContainer !== "undefined") {
        const original = ServiceWorkerContainer.prototype.register;
        ServiceWorkerContainer.prototype.register = function (this: ServiceWorkerContainer, url: string | URL, options?: RegistrationOptions) {
          calls.push(String(url));
          return original.call(this, url, options);
        };
      }
    });
    await page.goto("/login");
    await expect(page.locator("body")).toBeVisible();
    await signIn(context);
    for (const path of ["/login", "/today", "/workouts", "/meals", "/progress", "/progress/goals", "/settings"]) {
      await page.goto(path);
      await page.waitForLoadState("load");
      await mainText(page).catch(() => "");
      // The browser supports Service Workers here, so an empty list means none was registered.
      expect(await page.evaluate(() => "serviceWorker" in navigator), path).toBe(true);
      expect(await page.evaluate(() => navigator.serviceWorker.getRegistrations().then((r) => r.length)), path).toBe(0);
      expect(await page.evaluate(() => navigator.serviceWorker.controller), path).toBeNull();
      expect(await page.evaluate(() => (window as unknown as { __swRegisterCalls: string[] }).__swRegisterCalls), path).toEqual([]);
      await expect(page.locator('link[rel="manifest"]'), path).toHaveCount(0);
    }
    for (const path of ["/sw.js", "/service-worker.js", "/serviceWorker.js", "/manifest.json", "/manifest.webmanifest", "/site.webmanifest"]) {
      const response = await page.request.get(path, { maxRedirects: 0 });
      expect(response.status(), path).toBe(404);
    }
  });
});

test.describe("9.2-7 no AI prediction, roadmap or plan on 身体目標・進捗・今日", () => {
  const WORDS = {
    ja: /予測|予想|見込み|推定|推奨|おすすめ|オススメ|提案|ロードマップ|プラン|計画|達成予定|到達予定|ペース|(?<![A-Za-z])AI(?![A-Za-z])|ＡＩ|人工知能/,
    en: /predict|forecast|projected|projection|estimated|expected (by|on)|recommend|suggest|roadmap|\bplan\b|on track|\bpace\b|(?<![A-Za-z])AI(?![A-Za-z])|artificial intelligence/i,
  } as const;
  /** A recommended intake or weekly/daily pace would be written with these; the goal screens show only kg and %. */
  const RATE = /kcal|\/\s?(週|日|week|day)|週あたり|1日あたり|per (week|day)/i;
  const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

  const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

  /**
   * A date written without a year, read as its occurrence nearest to `today` (within half a year either way).
   * Assumes the screens drop the year only for dates within half a year of today (FIX-4):
   * a year-less date further ahead would be read as last year's and slip past the future-date check.
   */
  function nearest(month: number, dayOfMonth: number, today: string): string {
    const year = +today.slice(0, 4);
    const t = Date.parse(`${today}T00:00:00Z`);
    return [year - 1, year, year + 1]
      .map((y) => iso(y, month, dayOfMonth))
      .reduce((best, c) => (Math.abs(Date.parse(`${c}T00:00:00Z`) - t) < Math.abs(Date.parse(`${best}T00:00:00Z`) - t) ? c : best));
  }

  /**
   * Every date written in `text`, in the formats the screens use: ja long form with year/month/day characters,
   * "2026/06/20" and month/day without the year, en "Jun 20, 2026" "6/20/2026" "Jun 20". Year-less ones are read
   * with `nearest`.
   */
  function datesIn(text: string, today: string): string[] {
    const month = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
    const MON = "(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\.?";
    return [
      ...[...text.matchAll(/(\d{4})年(\d{1,2})月(\d{1,2})日/g)].map((m) => iso(+m[1]!, +m[2]!, +m[3]!)),
      ...[...text.matchAll(/(?<!\d)(\d{4})\/(\d{1,2})\/(\d{1,2})(?!\d)/g)].map((m) => iso(+m[1]!, +m[2]!, +m[3]!)),
      ...[...text.matchAll(/(?<![\d年])(\d{1,2})月(\d{1,2})日/g)].map((m) => nearest(+m[1]!, +m[2]!, today)),
      ...[...text.matchAll(new RegExp(`\\b${MON} (\\d{1,2}), (\\d{4})\\b`, "g"))].map((m) => iso(+m[3]!, month(m[1]!), +m[2]!)),
      ...[...text.matchAll(/(?<![\d/])(\d{1,2})\/(\d{1,2})\/(\d{4})(?!\d)/g)].map((m) => iso(+m[3]!, +m[1]!, +m[2]!)),
      ...[...text.matchAll(new RegExp(`\\b${MON} (\\d{1,2})\\b(?!, \\d{4})`, "g"))].map((m) => nearest(month(m[1]!), +m[2]!, today)),
    ];
  }

  /** Every date on the page: `time[datetime]` and the dates written in its text. */
  async function datesOn(page: Page, text: string, today: string): Promise<string[]> {
    const attrs = await page.locator("main time[datetime]").evaluateAll((els) => els.map((el) => el.getAttribute("datetime")!.slice(0, 10)));
    return [...attrs, ...datesIn(text, today)];
  }

  test("the date reader finds a date in each format the screens write (so an empty result is not a blind check)", () => {
    const today = "2026-11-28";
    const cases: [string, string][] = [
      ["期限: 2027年3月28日(あと 120 日)", "2027-03-28"],
      ["2026年11月28日土曜日", "2026-11-28"],
      ["2027/03/28 から有効", "2027-03-28"],
      ["2026/11/28(土)", "2026-11-28"],
      ["2026/11/28 (Sat)", "2026-11-28"],
      ["達成 3月28日", "2027-03-28"],
      ["10月31日", "2026-10-31"],
      ["Deadline: Mar 28, 2027", "2027-03-28"],
      ["Recorded 3/28/2027", "2027-03-28"],
      ["by Mar 28", "2027-03-28"],
      ["Oct 31", "2026-10-31"],
    ];
    for (const [text, date] of cases) expect(datesIn(text, today), text).toEqual([date]);
  });

  test("with a clear weight trend and a goal with a deadline, no screen predicts, recommends or plans (ja and en)", async ({ page, context }) => {
    const { userId } = await signIn(context);
    const view = await page.request.get("/api/v1/body-goals");
    const { today } = (await view.json()) as { today: string };
    const day = (offset: number) => {
      const d = new Date(`${today}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + offset);
      return d.toISOString().slice(0, 10);
    };
    // A steady 0.5 kg/week loss over five weeks: exactly what a predictor would extrapolate from.
    for (let week = 5; week >= 0; week--) {
      await sql`INSERT INTO body_records (owner_id, local_date, weight_kg, body_fat_percent) VALUES (${userId}, ${day(-7 * week)}, ${75 - 0.5 * (5 - week)}, ${22 - 0.2 * (5 - week)})`;
    }
    await sql`INSERT INTO nutrition_targets (owner_id, effective_from, calories, protein_g, fat_g, carb_g) VALUES (${userId}, ${day(-30)}, 2000, 120, 55, 240)`;
    const deadline = day(120);
    const started = await page.request.post("/api/v1/body-goals", { data: { targetWeightKg: 68, targetBodyFatPercent: 16, deadline }, headers: headers() });
    expect(started.status()).toBe(201);

    for (const locale of ["ja", "en"] as const) {
      await setLocale(userId, locale);
      for (const path of ["/today", "/progress", "/progress/goals"]) {
        await page.goto(path);
        await expect(page.getByTestId("goal-deadline").first(), `${locale} ${path}`).toBeVisible();
        const goal = page.getByTestId(path === "/progress/goals" ? "goal-active" : "body-goal-panel");
        await expect(goal, `${locale} ${path}`).toContainText("68");
        const text = await mainText(page);

        expect(text, `${locale} ${path}`).not.toMatch(WORDS[locale]);
        // The only date after today on any of these screens is the deadline the user set
        // (tomorrow is let through: the date may turn while the test runs).
        const dates = await datesOn(page, text, today);
        // The reader sees this screen's dates at all: the deadline is among them.
        expect(dates, `${locale} ${path}`).toContain(deadline);
        const future = dates.filter((date) => date > day(1) && date !== deadline);
        expect(future, `${locale} ${path}`).toEqual([]);

        const goalText = await goal.innerText();
        expect(goalText, `${locale} ${path}`).not.toMatch(RATE);
        expect(goalText, `${locale} ${path}`).not.toMatch(WORDS[locale]);
      }
    }
  });
});

test.describe("15-1 / 15-5 policy text", () => {
  test("settings carries the privacy note word for word (ja, en)", async ({ page, context }) => {
    const { userId } = await signIn(context);
    await page.goto("/settings");
    await expect(page.locator(".settings-privacy")).toHaveText("記録は本人だけが閲覧でき、公開・広告・ランキングには使いません。");
    await setLocale(userId, "en");
    await page.reload();
    await expect(page.locator(".settings-privacy")).toHaveText(
      "Only you can see your records; they're never used for public profiles, ads or rankings.",
    );
  });

  test("the meals day and target screens state that nutrition values are not guaranteed complete or fit (ja, en)", async ({ page, context }) => {
    const { userId } = await signIn(context);
    // One short note (UX-3, copy guidelines 7): not medical advice, and neither complete nor fitted to the person.
    const SENTENCE = {
      ja: "完全性や適合も保証しません)。",
      // FIX-32: the English note within copy guidelines' 80 characters.
      en: "not guaranteed complete or fit.",
    };
    for (const locale of ["ja", "en"] as const) {
      await setLocale(userId, locale);
      for (const path of ["/meals", "/meals/targets"]) {
        await page.goto(path);
        const note = page.locator(".ml-disclaimer");
        await expect(note, `${locale} ${path}`).toBeVisible();
        // The guarantee clause, whole: the note ends with it.
        const text = (await note.innerText()).trim();
        expect(text.endsWith(SENTENCE[locale]), `${locale} ${path}: ${text}`).toBe(true);
      }
    }
  });
});
