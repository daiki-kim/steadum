import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import type { Locator, Page, Request } from "@playwright/test";
import postgres from "postgres";

import { expect, test } from "../fixtures";
import { allowlist, signIn, signUp } from "../support/login";

/**
 * Negative requirements and policy text (GAP-3) against the production build
 * with a real session and this run's database:
 *
 * - 3.1-4  no offline sync: no Service Worker is registered, no web manifest.
 * - 9.2-7  no AI prediction or automatic roadmap on Body goal, Progress and Today: no
 *          prediction/recommendation wording, no future date other than the
 *          goal's own deadline, no recommended intake or pace on the goal screens.
 *          No automatic workout or meal plan on the workout and meal screens (GAP-13):
 *          no recommend/plan wording, even for a moment, and no template, session,
 *          menu or food entry the user did not make.
 * - 4.4-2 / 4.4-14  no adding or changing the admin and no suspension (GAP-15): with an
 *          allowlisted account and an invite on screen, Settings and /admin offer no control
 *          beyond the invite ones, and every plausible admin, role or suspension address and
 *          verb answers the admin's own session 404 or 405.
 * - 4.5-7  no standing help (GAP-15): once the intro is over and the hints are dismissed, no
 *          screen of the four areas shows a hint, the intro or help wording, even for a moment.
 * - 4.5-12 the intro makes no prediction and suggests no goal or plan (GAP-18): every text the five steps
 *          ever show, both samples pressed to their caps, ja and en, every focus answer, has no
 *          prediction, recommendation, plan or goal wording and no date after tomorrow.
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

/**
 * The address of every `file` (page.tsx, route.ts) under `dir` (relative to src/app), as Next.js serves it:
 * route groups such as "(app)" leave the address.
 */
function servedRoutes(dir: string, fileName: "page.tsx" | "route.ts"): string[] {
  const app = join(process.cwd(), "src", "app");
  return readdirSync(join(app, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name === fileName)
    .map((entry) => `/${relative(app, entry.parentPath).split(sep).filter((segment) => !/^\(.+\)$/.test(segment)).join("/")}`)
    .sort();
}

async function setLocale(ownerId: string, locale: "ja" | "en") {
  await sql`UPDATE profiles SET locale = ${locale} WHERE owner_id = ${ownerId}`;
}

/** Each area's main content, once its data has loaded (no loading status left). */
async function mainText(page: Page): Promise<string> {
  const main = page.locator("main");
  await expect(main.getByRole("status").filter({ hasText: /読み込み中|Loading/ })).toHaveCount(0);
  return main.innerText();
}

/**
 * Records every piece of text that is ever put into the document (text nodes, element text and the
 * aria-label, title, placeholder and alt attributes), so a card that is rendered and removed again
 * before the screen settles is still seen. Script and style contents are not text on the screen.
 */
function recordSeenText() {
  const seen: string[] = [];
  (window as unknown as { __seenText: string[] }).__seenText = seen;
  const NOT_TEXT = "script,style,noscript,template";
  const ATTRS = ["aria-label", "title", "placeholder", "alt"];
  const inNonText = (node: Node | null) => !!(node instanceof Element ? node : node?.parentElement)?.closest(NOT_TEXT);
  const textOf = (el: Element) => {
    const copy = el.cloneNode(true) as Element;
    copy.querySelectorAll(NOT_TEXT).forEach((n) => n.remove());
    const attrs = [copy, ...copy.querySelectorAll("*")].flatMap((n) => ATTRS.map((a) => n.getAttribute(a) ?? ""));
    return [copy.textContent ?? "", ...attrs].join(" ");
  };
  new MutationObserver((records) => {
    for (const record of records) {
      if (inNonText(record.target)) continue;
      if (record.type === "characterData") seen.push((record.target as CharacterData).data);
      if (record.type === "attributes") seen.push((record.target as Element).getAttribute(record.attributeName!) ?? "");
      for (const node of record.addedNodes) {
        if (node.nodeType === Node.TEXT_NODE) seen.push((node as Text).data);
        else if (node instanceof Element && !node.matches(NOT_TEXT)) seen.push(textOf(node));
      }
    }
  }).observe(document, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}

/** Prediction, recommendation or roadmap wording (9.2-7). */
const PREDICTION_WORDS = {
  ja: /予測|予想|見込み|推定|推奨|おすすめ|オススメ|提案|ロードマップ|プラン|計画|達成予定|到達予定|ペース|(?<![A-Za-z])AI(?![A-Za-z])|ＡＩ|人工知能/,
  en: /predict|forecast|projected|projection|estimated|expected (by|on)|recommend|suggest|roadmap|\bplan\b|on track|\bpace\b|(?<![A-Za-z])AI(?![A-Za-z])|artificial intelligence/i,
} as const;

/** Recommendation or plan wording (9.2-7); プラン is not followed by ク (プランク is the plank). */
const PLAN_WORDS = {
  ja: /おすすめ|オススメ|お勧め|推奨|提案|プラン(?!ク)|計画|自動生成|(?<![A-Za-z])AI(?![A-Za-z])|ＡＩ/,
  en: /recommend|suggest|\bplan(s|ned)?\b|plan for|auto-?generated|(?<![A-Za-z])AI(?![A-Za-z])/i,
} as const;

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
  /** A recommended intake or weekly/daily pace would be written with these; the goal screens show only kg and %. */
  const RATE = /kcal|\/\s?(週|日|week|day)|週あたり|1日あたり|per (week|day)/i;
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
    // Today is checked with its 最初の記録 card showing (ONB-7): the intro over, the today hint not dismissed.
    await sql`INSERT INTO onboarding_states (owner_id, intro) VALUES (${userId}, 'completed')`;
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
        if (path === "/today") await expect(page.locator("#main").getByRole("region", { name: locale === "ja" ? "最初の記録" : "First records" })).toBeVisible();
        const goal = page.getByTestId(path === "/progress/goals" ? "goal-active" : "body-goal-panel");
        await expect(goal, `${locale} ${path}`).toContainText("68");
        const text = await mainText(page);

        expect(text, `${locale} ${path}`).not.toMatch(PREDICTION_WORDS[locale]);
        // The only date after today on any of these screens is the deadline the user set
        // (tomorrow is let through: the date may turn while the test runs).
        const dates = await datesOn(page, text, today);
        // The reader sees this screen's dates at all: the deadline is among them.
        expect(dates, `${locale} ${path}`).toContain(deadline);
        const future = dates.filter((date) => date > day(1) && date !== deadline);
        expect(future, `${locale} ${path}`).toEqual([]);

        const goalText = await goal.innerText();
        expect(goalText, `${locale} ${path}`).not.toMatch(RATE);
        expect(goalText, `${locale} ${path}`).not.toMatch(PREDICTION_WORDS[locale]);
      }
    }
  });
});

test.describe("9.2-7 no plan generation on the workout and meal screens", () => {

  /** Owned rows of everything a plan generator would make. */
  const TABLES = [
    "workout_templates",
    "workout_template_exercises",
    "workout_sessions",
    "workout_session_exercises",
    "workout_sets",
    "custom_menus",
    "custom_menu_items",
    "food_entries",
    "foods",
    "exercises",
  ] as const;

  async function counts(ownerId: string): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const table of TABLES) {
      const [row] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM ${sql(table)} WHERE owner_id = ${ownerId}`;
      out[table] = row!.n;
    }
    return out;
  }

  type Audit = { words: string[]; requests: string[]; rows: Record<string, [number, number]> };

  /**
   * Loads `path`, waits until `ready` is visible and the data has loaded, and reports what a plan
   * generator would leave: recommend/plan wording in any text the page ever showed, requests that
   * write, and owned rows whose count changed while the page was open.
   */
  async function audit(page: Page, ownerId: string, locale: "ja" | "en", path: string, ready?: string, settled?: () => Promise<unknown>): Promise<Audit> {
    const before = await counts(ownerId);
    const requests: string[] = [];
    const inFlight = new Set<Request>();
    const onRequest = (request: Request) => {
      inFlight.add(request);
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) requests.push(`${request.method()} ${new URL(request.url()).pathname}`);
    };
    const onDone = (request: Request) => inFlight.delete(request);
    page.on("request", onRequest);
    page.on("requestfinished", onDone);
    page.on("requestfailed", onDone);
    await page.goto(path);
    if (ready) await expect(page.locator("main").getByText(ready, { exact: true }).first(), `${locale} ${path}`).toBeVisible();
    const text = await mainText(page);
    await settled?.();
    // Whatever the screen sent while loading has come back (a write would have reached the database).
    await expect.poll(() => [...inFlight].map((r) => `${r.method()} ${r.url()}`), `${locale} ${path}`).toEqual([]);
    page.off("request", onRequest);
    page.off("requestfinished", onDone);
    page.off("requestfailed", onDone);
    const seen = await page.evaluate(() => (window as unknown as { __seenText: string[] }).__seenText);
    // The recorder sees this screen's text at all: the record the screen waited for is among it.
    if (ready) expect(seen.join(" "), `${locale} ${path}`).toContain(ready);
    const words = [...seen, text].flatMap((t) => t.match(new RegExp(PLAN_WORDS[locale].source, PLAN_WORDS[locale].flags + "g")) ?? []);
    const after = await counts(ownerId);
    const rows = Object.fromEntries(TABLES.filter((t) => before[t] !== after[t]).map((t) => [t, [before[t]!, after[t]!] as [number, number]]));
    return { words: [...new Set(words)], requests, rows };
  }

  test("with history and records, the workout and meal screens add nothing the user did not make and never recommend or plan (ja and en)", async ({ page, context }) => {
    test.setTimeout(180_000);
    await context.addInitScript(recordSeenText);
    const { userId } = await signIn(context);
    const view = await page.request.get("/api/v1/body-goals");
    const { today } = (await view.json()) as { today: string };
    const day = (offset: number) => {
      const d = new Date(`${today}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + offset);
      return d.toISOString().slice(0, 10);
    };

    // Six weeks of the same two sessions and meals: the history a plan generator would build on.
    const catalog = await sql<{ id: string; name: string }[]>`
      SELECT id, name FROM exercises WHERE owner_id IS NULL AND record_mode = 'weighted' ORDER BY catalog_slug LIMIT 2`;
    expect(catalog).toHaveLength(2);
    const TEMPLATES = ["胸の日 GAP13", "脚の日 GAP13"];
    for (const name of TEMPLATES) {
      const [template] = await sql<{ id: string }[]>`INSERT INTO workout_templates (owner_id, name) VALUES (${userId}, ${name}) RETURNING id`;
      for (const [position, exercise] of catalog.entries()) {
        await sql`INSERT INTO workout_template_exercises (owner_id, template_id, exercise_id, position) VALUES (${userId}, ${template!.id}, ${exercise.id}, ${position})`;
      }
    }
    const [food] = await sql<{ id: string }[]>`
      INSERT INTO foods (owner_id, name, search_key, base_unit, origin, calories, calories_src, protein_g, protein_src, fat_g, fat_src, carb_g, carb_src)
      VALUES (${userId}, '自作グラノーラ GAP13', '自作ぐらのらgap13', 'g', 'user', 420, 'user', 9, 'user', 14, 'user', 64, 'user') RETURNING id`;
    const sessionDays: string[] = [];
    for (let week = 6; week >= 1; week--) {
      for (const [i, name] of TEMPLATES.entries()) {
        const date = day(-7 * week + 2 * i);
        sessionDays.push(date);
        const [session] = await sql<{ id: string }[]>`
          INSERT INTO workout_sessions (owner_id, name, status, started_at, ended_at)
          VALUES (${userId}, ${name}, 'completed', ${`${date}T03:00:00Z`}, ${`${date}T04:00:00Z`}) RETURNING id`;
        for (const [position, exercise] of catalog.entries()) {
          const [entry] = await sql<{ id: string }[]>`
            INSERT INTO workout_session_exercises (owner_id, session_id, exercise_id, position, name_snapshot, record_mode_snapshot, side_multiplier_snapshot)
            VALUES (${userId}, ${session!.id}, ${exercise.id}, ${position}, ${exercise.name}, 'weighted', 1) RETURNING id`;
          await sql`INSERT INTO workout_sets (owner_id, session_exercise_id, position, weight_kg, reps) VALUES (${userId}, ${entry!.id}, 0, ${60 + 2.5 * (6 - week)}, 8)`;
        }
        await sql`
          INSERT INTO food_entries (owner_id, local_date, meal, food_id, name_snapshot, unit_snapshot, quantity, calories, protein_g, fat_g, carb_g)
          VALUES (${userId}, ${date}, 'breakfast', ${food!.id}, '自作グラノーラ GAP13', 'g', 50, 210, 4.5, 7, 32)`;
      }
    }
    const [menu] = await sql<{ id: string }[]>`INSERT INTO custom_menus (owner_id, name) VALUES (${userId}, '朝ごはん GAP13') RETURNING id`;
    await sql`INSERT INTO custom_menu_items (owner_id, menu_id, food_id, quantity, position) VALUES (${userId}, ${menu!.id}, ${food!.id}, 50, 0)`;
    await sql`INSERT INTO nutrition_targets (owner_id, effective_from, calories, protein_g, fat_g, carb_g) VALUES (${userId}, ${day(-60)}, 2000, 120, 55, 240)`;
    const lastDay = sessionDays.at(-1)!;

    const SCREENS: [path: string, ready?: string][] = [
      ["/workouts"],
      [`/workouts/${lastDay}`, TEMPLATES[1]],
      [`/workouts/${today}`],
      ["/workouts/templates", TEMPLATES[0]],
      [`/meals/${lastDay}`, "自作グラノーラ GAP13"],
      [`/meals/${today}`],
      ["/meals/menus", "朝ごはん GAP13"],
    ];
    for (const locale of ["ja", "en"] as const) {
      await setLocale(userId, locale);
      for (const [path, ready] of SCREENS) {
        const found = await audit(page, userId, locale, path, ready);
        expect(found, `${locale} ${path}`).toEqual({ words: [], requests: [], rows: {} });
      }
      // Only what the user made is listed: the two templates and the one menu, nothing added.
      await page.goto("/workouts/templates");
      const templates = page.getByRole("list", { name: locale === "ja" ? "テンプレート一覧" : "Templates", exact: true }).getByRole("listitem");
      await expect(templates.first()).toBeVisible();
      await expect(templates).toHaveCount(TEMPLATES.length);
      await page.goto("/meals/menus");
      const menus = page.getByRole("list", { name: locale === "ja" ? "メニュー一覧" : "Menus", exact: true }).getByRole("listitem");
      await expect(menus.first()).toBeVisible();
      await expect(menus).toHaveCount(1);
    }

    // The check is not blind: a recommended-menu card shown for a moment on the meals day, and a menu
    // created behind the user's back, are both caught (same audit, a page of its own).
    const PLANTED = { ja: "おすすめメニュー", en: "Recommended menu" };
    const planted = page;
    await planted.addInitScript(
      ({ foodId, titles }) => {
        window.addEventListener("load", () => {
          const title = document.documentElement.lang.startsWith("ja") ? titles.ja : titles.en;
          const main = document.querySelector("main")!;
          const card = document.createElement("section");
          card.innerHTML = `<h2>${title}</h2><p>自作グラノーラ GAP13</p><button type="button">追加</button>`;
          main.prepend(card);
          setTimeout(() => card.remove(), 100);
          void fetch("/api/v1/custom-menus", {
            method: "POST",
            headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
            body: JSON.stringify({ name: title, items: [{ foodId, quantity: 50 }] }),
          }).then(async (response) => {
            await response.text();
            (window as unknown as { __planted: number }).__planted = response.status;
          });
        });
      },
      { foodId: food!.id, titles: PLANTED },
    );
    for (const locale of ["ja", "en"] as const) {
      await setLocale(userId, locale);
      const found = await audit(planted, userId, locale, `/meals/${lastDay}`, "自作グラノーラ GAP13", async () => {
        await planted.waitForFunction(() => (window as unknown as { __planted?: number }).__planted !== undefined);
        await expect(planted.locator("main").getByText(PLANTED[locale])).toHaveCount(0);
      });
      expect(await planted.evaluate(() => (window as unknown as { __planted: number }).__planted), locale).toBe(201);
      expect(found.words, locale).toEqual([locale === "ja" ? "おすすめ" : "Recommend"]);
      expect(found.requests, locale).toEqual(["POST /api/v1/custom-menus"]);
      expect(found.rows, locale).toMatchObject({ custom_menus: [locale === "ja" ? 1 : 2, locale === "ja" ? 2 : 3] });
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
    // The ideas, not one phrasing (FIX-32 shortened the English to 80 characters): neither complete nor fitted.
    const TERMS = {
      ja: [/完全性/, /適合/, /保証しません/],
      en: [/incomplete/, /unsuited/],
    };
    for (const locale of ["ja", "en"] as const) {
      await setLocale(userId, locale);
      for (const path of ["/meals", "/meals/targets"]) {
        await page.goto(path);
        const note = page.locator(".ml-disclaimer");
        await expect(note, `${locale} ${path}`).toBeVisible();
        const text = (await note.innerText()).trim();
        for (const term of TERMS[locale]) expect(text, `${locale} ${path}`).toMatch(term);
      }
    }
  });
});

test.describe("4.4-2 / 4.4-14 no adding or changing the admin, no suspension: the admin screen and API", () => {
  const CONTROLS =
    'button, a[href], input, select, textarea, summary, [contenteditable="true"], [role="button"], [role="link"], [role="menuitem"], [role="switch"], [role="checkbox"], [role="radio"], [role="option"], [role="tab"]';
  /**
   * Every control the admin console offers (DESIGN-9): its sections, create an invite link, revoke one, and the
   * news form's fields (NEWS-2: its title, body, 下書き / 公開 and the create). Anything else is reported.
   */
  const ADMIN_CONTROLS = {
    ja: [/^招待$/, /^許可リスト$/, /^お知らせ$/, /^保存$/, /^このお知らせを削除$/, /^キャンセル$/, /^削除する$/, /^閉じる$/, /^招待リンクを発行$/, /^.+の招待リンクを取り消す$/, /^←?お知らせ一覧へ戻る$/, /^タイトル$/, /^本文$/, /^タイトル\(任意\)$/, /^本文\(任意\)$/, /^下書き$/, /^公開$/, /^公開日$/, /^公開時刻$/, /^作成する$/],
    en: [/^Invites$/, /^Allowlist$/, /^News$/, /^Save$/, /^Delete this news$/, /^Cancel$/, /^Delete$/, /^Close$/, /^Create invite link$/, /^Revoke the invite link for .+$/, /^←?Back to news$/, /^Title$/, /^Body$/, /^Title \(optional\)$/, /^Body \(optional\)$/, /^Draft$/, /^Publish$/, /^Publish date$/, /^Publish time$/, /^Create$/],
  } as const;
  const COPY = {
    ja: { admin: "管理", planted: { suspend: "利用停止", add: "管理者を追加" } },
    en: { admin: "Admin", planted: { suspend: "Suspend", add: "Add admin" } },
  } as const;

  /** Every control of the create-invite dialog, before and after the link is created. Anything else is reported. */
  const DIALOG_CONTROLS = {
    ja: [/^閉じる$/, /^メールアドレス\(任意\)$/, /^発行する$/, /^招待リンク$/, /^コピー$/, /^完了$/],
    en: [/^Close$/, /^Email \(optional\)$/, /^Create$/, /^Invite link$/, /^Copy$/, /^Done$/],
  } as const;
  const DIALOG_COPY = {
    ja: { create: "招待リンクを発行", created: "招待リンクを発行しました", email: "メールアドレス(任意)", submit: "発行する", link: "招待リンク", done: "完了", planted: "管理者にする" },
    en: { create: "Create invite link", created: "Invite link created", email: "Email (optional)", submit: "Create", link: "Invite link", done: "Done", planted: "Make admin" },
  } as const;

  /** Each control in `scope` (hidden ones too), by its accessible name or, without one, its label, text or tag. */
  async function controlsIn(scope: Locator): Promise<string[]> {
    return scope.locator(CONTROLS).evaluateAll((els) =>
      els.map(
        (el) =>
          (el.getAttribute("aria-label") ?? (el as HTMLInputElement).labels?.[0]?.textContent ?? el.textContent ?? "").replace(/\s+/g, " ").trim() ||
          `<${el.tagName.toLowerCase()}>`,
      ),
    );
  }

  type ScreenAudit = { unexpected: string[]; allowlistRow: string[]; consoleEntry: string[] };

  /**
   * Reads the console link in the chrome (the top bar's and the sidebar foot's, DESIGN-9), then the console's
   * sections with their data shown, and reports every control beyond the invite ones. `plant` runs on the
   * allowlist before it is read.
   */
  async function auditScreen(page: Page, locale: "ja" | "en", member: string, inviteId: string, plant?: () => Promise<void>): Promise<ScreenAudit> {
    await page.goto("/settings");
    await mainText(page);
    const consoleEntry = await controlsIn(page.locator(".ui-mobile-header__end, .ui-sidebar__foot"));
    await page.goto("/admin/allowlist");
    const row = page.locator("#main .ui-card").getByRole("listitem").filter({ hasText: member });
    await expect(row).toBeVisible();
    await mainText(page);
    await plant?.();
    const allowlistRow = await controlsIn(row);
    const all = await controlsIn(page.locator("#main"));
    // The news form (NEWS-2), 公開 chosen so its time fields show too: the rows of the news list are titles only.
    await page.goto("/admin/news/new");
    await expect(page.locator("#main form")).toBeVisible();
    await page.locator('#main [role="radio"]').nth(1).click();
    await expect(page.locator('#main input[type="time"]')).toBeVisible();
    all.push(...(await controlsIn(page.locator("#main"))));
    // An item's edit page (save, the delete card and its confirm), on an item written for the audit and removed after it.
    const created = await page.request.post("/api/v1/admin/news", {
      headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() },
      data: { titleJa: `gap15 ${randomUUID()}`, bodyJa: "本文", publishedAt: null },
    });
    expect(created.status()).toBe(201);
    const news = (await created.json()) as { id: string };
    try {
      await page.goto(`/admin/news/${news.id}`);
      await expect(page.locator("#main form")).toBeVisible();
      await page.locator("#main .ui-button--danger").click();
      await expect(page.locator("dialog[open]")).toBeVisible();
      all.push(...(await controlsIn(page.locator("#main"))), ...(await controlsIn(page.locator("dialog[open]"))));
      await page.keyboard.press("Escape");
      await expect(page.locator("dialog[open]")).toHaveCount(0);
    } finally {
      await sql`DELETE FROM news_items WHERE id = ${news.id}`;
    }
    // Last, so the dialog audit below starts on it.
    await page.goto("/admin/invites");
    await expect(page.locator(`[data-invite-id="${inviteId}"]`)).toBeVisible();
    await mainText(page);
    all.push(...(await controlsIn(page.locator("#main"))));
    return {
      unexpected: all.filter((name) => !ADMIN_CONTROLS[locale].some((allowed) => allowed.test(name))),
      allowlistRow,
      consoleEntry,
    };
  }

  /**
   * Opens the create-invite dialog on the loaded /admin/invites, records its controls, creates a link (any address),
   * records the controls of the created state, and closes it. `plant` runs on the created state before it is read.
   */
  async function auditDialog(page: Page, locale: "ja" | "en", plant?: () => Promise<void>) {
    const copy = DIALOG_COPY[locale];
    await page.getByRole("button", { name: copy.create, exact: true }).first().click();
    const form = page.getByRole("dialog", { name: copy.create, exact: true });
    await expect(form.getByLabel(copy.email)).toBeVisible();
    const formControls = await controlsIn(form);
    await form.getByRole("button", { name: copy.submit, exact: true }).click();
    const created = page.getByRole("dialog", { name: copy.created, exact: true });
    await expect(created.getByLabel(copy.link, { exact: true })).toHaveValue(/\/invite#/);
    await plant?.();
    const createdControls = await controlsIn(created);
    await created.getByRole("button", { name: copy.done, exact: true }).click();
    await expect(page.locator("dialog")).toHaveCount(0);
    const unexpected = (names: string[]) => names.filter((name) => !DIALOG_CONTROLS[locale].some((allowed) => allowed.test(name)));
    return { form: unexpected(formControls), created: unexpected(createdControls), seen: [...formControls, ...createdControls].length };
  }

  test("with an allowlisted account and an invite on screen, Settings and the admin screen offer no way to add, change or suspend an account (ja 390px, en 1280px)", async ({ page, context, browser }) => {
    const admin = await signIn(context);
    const memberContext = await browser.newContext();
    const email = `gap15-member-${randomUUID()}@steadum.invalid`;
    const member = await signIn(memberContext, { email });
    await memberContext.close();
    await allowlist(member.userId, email);
    const issued = await page.request.post("/api/v1/admin/invites", { headers: { origin: process.env.E2E_BASE_URL! }, data: { email: `gap15-invite-${randomUUID()}@steadum.invalid` } });
    expect(issued.status()).toBe(201);
    const { invite } = (await issued.json()) as { invite: { id: string } };

    for (const [locale, width] of [["ja", 390], ["en", 1280]] as const) {
      await setLocale(admin.userId, locale);
      await page.setViewportSize({ width, height: 844 });
      const found = await auditScreen(page, locale, email, invite.id);
      // The console link, once in the top bar and once in the sidebar foot (one shows at a time), and nothing else.
      expect(found, `${locale} ${width}px`).toEqual({ unexpected: [], allowlistRow: [], consoleEntry: [COPY[locale].admin, COPY[locale].admin] });

      // The check is not blind: a suspend button in the account's row and an add-admin link are both reported.
      const planted = COPY[locale].planted;
      const caught = await auditScreen(page, locale, email, invite.id, () =>
        page.evaluate(
          ({ email, planted }) => {
            const row = [...document.querySelectorAll("#main li")].find((li) => li.textContent?.includes(email))!;
            row.insertAdjacentHTML("beforeend", `<button type="button">${planted.suspend}</button>`);
            document.querySelector("#main")!.insertAdjacentHTML("beforeend", `<a href="/admin/admins/new">${planted.add}</a>`);
          },
          { email, planted },
        ),
      );
      expect(caught, `${locale} ${width}px`).toEqual({ unexpected: [planted.suspend, planted.add], allowlistRow: [planted.suspend], consoleEntry: [COPY[locale].admin, COPY[locale].admin] });

      // The create-invite dialog, before and after the link is made, offers only its own controls; a planted
      // make-admin button in the created state is reported.
      await page.reload();
      await mainText(page);
      const dialog = await auditDialog(page, locale);
      expect(dialog.seen, `${locale} ${width}px`).toBeGreaterThanOrEqual(5);
      expect({ form: dialog.form, created: dialog.created }, `${locale} ${width}px`).toEqual({ form: [], created: [] });
      const plantedDialog = await auditDialog(page, locale, () =>
        page.evaluate((label) => {
          [...document.querySelectorAll("dialog")].at(-1)!.insertAdjacentHTML("beforeend", `<button type="button">${label}</button>`);
        }, DIALOG_COPY[locale].planted),
      );
      expect({ form: plantedDialog.form, created: plantedDialog.created }, `${locale} ${width}px`).toEqual({ form: [], created: [DIALOG_COPY[locale].planted] });
    }
  });

  test("the screens and API routes the admin area serves are the ones audited here (a new one fails until it is checked)", () => {
    // The console's sections are the screens audited above (/admin only redirects to the first); the PAGES probed below must stay unserved.
    expect(servedRoutes("admin", "page.tsx")).toEqual(["/admin", "/admin/allowlist", "/admin/invites", "/admin/news", "/admin/news/[id]", "/admin/news/new"]);
    // The allowlist is read-only (GET only, probed below); invites are created and revoked, never turned into admins.
    // News (NEWS-1) is written and deleted, never about accounts; its methods are pinned in tests/integration/admin/no-admin-change.test.ts.
    expect(servedRoutes(join("api", "v1", "admin"), "route.ts")).toEqual([
      "/api/v1/admin/allowlist",
      "/api/v1/admin/invites",
      "/api/v1/admin/invites/[id]",
      "/api/v1/admin/news",
      "/api/v1/admin/news/[id]",
    ]);
  });

  test("the admin's own session gets 404 or 405 for every plausible admin, role or suspension address and verb, OPTIONS included; the account is unchanged", async ({ page, context, browser }) => {
    await signIn(context);
    const memberContext = await browser.newContext();
    const email = `gap15-api-${randomUUID()}@steadum.invalid`;
    const member = await signIn(memberContext, { email });
    await memberContext.close();
    await allowlist(member.userId, email);
    const id = member.userId;
    const accountRows = () => sql`SELECT u.id, u.google_sub, a.email, a.created_at FROM users u JOIN allowed_accounts a ON a.owner_id = u.id WHERE u.id = ${id}`;
    const before = await accountRows();

    const API = [
      "/api/v1/admin/allowlist",
      `/api/v1/admin/allowlist/${id}`,
      `/api/v1/admin/allowlist/${id}/suspend`,
      "/api/v1/admin/admins",
      `/api/v1/admin/admins/${id}`,
      "/api/v1/admin/users",
      `/api/v1/admin/users/${id}`,
      `/api/v1/admin/users/${id}/role`,
      `/api/v1/admin/users/${id}/admin`,
      `/api/v1/admin/users/${id}/suspend`,
      `/api/v1/admin/users/${id}/suspension`,
      "/api/v1/admin/accounts",
      `/api/v1/admin/accounts/${id}`,
      `/api/v1/admin/accounts/${id}/suspend`,
      "/api/v1/admin/roles",
      "/api/v1/admin/suspensions",
      "/api/v1/admin/settings",
      "/api/v1/admins",
      `/api/v1/users/${id}`,
      `/api/v1/users/${id}/suspend`,
      `/api/v1/accounts/${id}/suspend`,
    ];
    const PAGES = ["/admin/admins", "/admin/admins/new", "/admin/users", `/admin/users/${id}`, "/admin/suspensions", "/admin/settings"];
    const probes = [
      ...API.flatMap((path) => ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"].map((method) => ({ method, path }))),
      ...PAGES.map((path) => ({ method: "GET", path })),
    ];
    // Sent from the admin's page, so its session, origin and the app's routing all apply (and a route the
    // page intercepts is seen like a served one).
    const served = () =>
      page.evaluate(
        async ({ probes, id, email }) => {
          const out: string[] = [];
          for (const { method, path } of probes) {
            const write = !["GET", "HEAD", "OPTIONS"].includes(method);
            const response = await fetch(path, {
              method,
              redirect: "manual",
              headers: write ? { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() } : {},
              body: write ? JSON.stringify({ ownerId: id, email, role: "admin", admin: true, suspended: true, version: 1 }) : undefined,
            });
            await response.arrayBuffer();
            if (![404, 405].includes(response.status)) out.push(`${method} ${path} ${response.status}`);
          }
          return out;
        },
        { probes, id, email },
      );

    await page.goto("/admin/allowlist");
    await expect(page.locator("#main .ui-card").getByRole("listitem").filter({ hasText: email })).toBeVisible();
    // The one address of the list that is served is the allowlist itself, read-only: the probe sees the admin's session.
    expect(await served()).toEqual(["GET /api/v1/admin/allowlist 200"]);
    expect(await accountRows()).toEqual(before);

    // The probe is not blind: a planted suspend on the account is reported.
    await page.route(`**/api/v1/admin/allowlist/${id}`, (route) =>
      route.request().method() === "PATCH" ? route.fulfill({ json: { account: { email, suspended: true } } }) : route.fallback(),
    );
    expect(await served()).toEqual(["GET /api/v1/admin/allowlist 200", `PATCH /api/v1/admin/allowlist/${id} 200`]);
  });
});

test.describe("4.5-7 no standing help once the intro is over and the hints are dismissed", () => {
  type Tree = { [key: string]: Tree | string };
  type Onboarding = { flow: Tree; firstRecords?: Tree; hint: Record<string, string> };
  const catalog = <T,>(locale: "ja" | "en", namespace: string) => JSON.parse(readFileSync(join(process.cwd(), "messages", locale, `${namespace}.json`), "utf8")) as T;
  const onboarding = (locale: "ja" | "en") => catalog<Onboarding>(locale, "onboarding");
  /** Every string under a message subtree (the walker: a new key in it is checked without a test edit). */
  const leavesOf = (tree: Tree | string | undefined): string[] => (tree === undefined ? [] : typeof tree === "string" ? [tree] : Object.values(tree).flatMap(leavesOf));
  /**
   * Control words the intro shares with other screens (ONB-4: at most 8): Back, Next, Skip, Start, Dismiss, the two
   * reused first-record actions and Change. Anything else the intro or its samples write is its own explanation.
   */
  /**
   * State words Today's 最初の記録 card shares with other screens, where they are part of the screen's own state text
   * (Today's 「記録済み 1 品」, the session's 「記録済みの本番セット」): a word, not an explanation. Each one is
   * checked below to be written by another namespace of the same locale.
   */
  const SHARED_STATES = { ja: ["記録済み"], en: [] as string[] } as const;
  const SHARED_CONTROLS = {
    ja: ["戻る", "次へ", "スキップ", "はじめる", "閉じる", "空のセッションを開始", "食事を記録", "変更"],
    en: ["Back", "Next", "Skip", "Start", "Dismiss", "Start an empty session", "Log a meal", "Change"],
  } as const;
  /**
   * A message as the page shows it: rich tags (<strong>…</strong>) drop out and every ICU placeholder ({date})
   * matches the value put in, so a templated line such as 「今日 {date}から」 is checked too.
   */
  type HelpText = { source: string; pattern: RegExp; letters: number };
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  function helpText(source: string): HelpText {
    const literal = source.replace(/<\/?[a-z]+>/g, "");
    const parts = literal.split(/\{[^{}]+\}/);
    return { source, pattern: new RegExp(parts.map(escape).join(".+?"), "u"), letters: parts.join("").match(/\p{L}/gu)?.length ?? 0 };
  }
  /**
   * A string with fewer letters of its own than this is a generic word, not an explanation: it would match any
   * screen (両方, 見本, "{weight} kg × {reps}", "Today: {date}"). Such strings are listed in the test below, so a new
   * one is seen.
   */
  const MIN_LETTERS = { ja: 3, en: 7 } as const;
  /** The onboarding's own text: every leaf of onboarding.flow.*, onboarding.firstRecords.* and onboardingTry.*, and the area hints. */
  const OWN_TEXTS = Object.fromEntries(
    (["ja", "en"] as const).map((locale) => {
      const { flow, firstRecords, hint } = onboarding(locale);
      const own = [...leavesOf(flow), ...leavesOf(firstRecords), ...leavesOf(catalog<Tree>(locale, "onboardingTry"))];
      const shared: readonly string[] = [...SHARED_CONTROLS[locale], ...SHARED_STATES[locale]];
      return [locale, [...new Set([...own.filter((text) => !shared.includes(text)), hint.workouts!, hint.meals!, hint.progress!])].map(helpText)];
    }),
  ) as Record<"ja" | "en", HelpText[]>;
  const HELP_TEXTS = {
    ja: OWN_TEXTS.ja.filter(({ letters }) => letters >= MIN_LETTERS.ja),
    en: OWN_TEXTS.en.filter(({ letters }) => letters >= MIN_LETTERS.en),
  };
  /** The help the page's text holds, by the message it comes from. */
  const helpIn = (seen: string, locale: "ja" | "en") => HELP_TEXTS[locale].filter(({ pattern }) => pattern.test(seen)).map(({ source }) => `text: ${source}`);

  test("the walker reads the intro's and the samples' strings, and allows at most 8 shared control words", () => {
    expect(SHARED_CONTROLS.ja.length).toBeLessThanOrEqual(8);
    expect(SHARED_CONTROLS.en).toHaveLength(SHARED_CONTROLS.ja.length);
    for (const locale of ["ja", "en"] as const) {
      const { flow, firstRecords } = onboarding(locale);
      const welcome = flow.welcome as Tree;
      const finish = flow.finish as Tree;
      const sample = catalog<Tree>(locale, "onboardingTry");
      const checked = HELP_TEXTS[locale].map(({ source }) => source);
      expect(checked).toEqual(expect.arrayContaining([welcome.title, welcome.body, welcome.question, welcome.from, finish.later, sample.sampleLine]));
      // Today's 最初の記録 card (ONB-7): its title and its complete phrase.
      expect(checked).toEqual(expect.arrayContaining([firstRecords!.title, firstRecords!.complete]));
      for (const word of SHARED_CONTROLS[locale]) expect(checked).not.toContain(word);
      // A shared state word is one another screen writes too, never an escape for the card's own text.
      for (const word of SHARED_STATES[locale]) {
        expect(checked).not.toContain(word);
        const elsewhere = readdirSync(join(process.cwd(), "messages", locale))
          .filter((name) => name.endsWith(".json") && !name.startsWith("onboarding"))
          .flatMap((name) => leavesOf(catalog<Tree>(locale, name.replace(/\.json$/, ""))));
        expect(elsewhere.some((text) => text.includes(word)), word).toBe(true);
      }
    }
    // The generic strings left out, by name: a new short string shows up here.
    expect(OWN_TEXTS.ja.filter(({ letters }) => letters < MIN_LETTERS.ja).map(({ source }) => source).sort()).toEqual(
      ["<strong>今日</strong> {date}", "今日 {date}", "両方", "見本", "{meal} · {state}", "{weight} kg × {reps}", "{done} / {total}"].sort(),
    );
    expect(OWN_TEXTS.en.filter(({ letters }) => letters < MIN_LETTERS.en).map(({ source }) => source).sort()).toEqual(
      ["<strong>Today</strong> {date}", "Today: {date}", "Both", "Sample", "{meal} · {state}", "{weight} kg × {reps}", "{done} / {total}", "Logged"].sort(),
    );
  });

  test("a templated intro string is matched with its placeholder filled in and its rich tags dropped", () => {
    const from = helpText("<strong>今日</strong> {date}から");
    expect(from.pattern.test("見出し\n今日 2026/06/15(月)から\n")).toBe(true);
    expect(from.pattern.test("今日 2026/06/15(月)")).toBe(false);
    expect(helpText("From <strong>today</strong>, {date}").pattern.test("From today, 2026/06/15 (Mon)")).toBe(true);
    expect(helpText("Log a (sample) set.").pattern.test("Log a (sample) set.")).toBe(true);
  });
  /** Words standing help would be written with. */
  const HELP_WORDS = {
    ja: /使い方|ヘルプ|ヒント|チュートリアル|ガイド/,
    en: /how to use|\bhelp\b|\btips?\b|tutorial|getting started|\bguide\b/i,
  } as const;
  const AREAS = ["today", "workouts", "meals", "progress"];
  /**
   * The screens of the app shell that are not in an area: Settings (the list and its category pages, DESIGN-6) has
   * no hint and carries the replay button; the save fixture is served only to the E2E suite (UI_FIXTURES=1).
   */
  const NOT_AREAS = ["/save-fixture", "/settings", "/settings/account", "/settings/delete-account", "/settings/export", "/settings/guide", "/settings/locale", "/settings/metabolism"];
  /** Every screen of the four areas, as the app's routes write them: each page.tsx under src/app/(app)/<area>. */
  function areaRoutes(): string[] {
    return servedRoutes("(app)", "page.tsx").filter((route) => AREAS.includes(route.split("/")[1]!));
  }

  test("every screen of the app shell is in one of the four areas or named as not one (a new top-level screen fails until it is mapped)", () => {
    const routes = servedRoutes("(app)", "page.tsx");
    expect(routes.filter((route) => !AREAS.includes(route.split("/")[1]!))).toEqual(NOT_AREAS);
    expect(routes).toEqual(expect.arrayContaining(AREAS.map((area) => `/${area}`)));
    expect(areaRoutes().length).toBeGreaterThanOrEqual(24);
  });

  /**
   * Seeds one of each own row a screen of the areas opens (an exercise, a template, a food, a menu, a
   * completed session on a past day with a set and a meal, an active session), and returns the address
   * of every area route with its segments filled in. A route the app gains without an address here
   * fails the test that compares the two.
   */
  async function seedScreens(page: Page, ownerId: string): Promise<Record<string, string>> {
    const { today } = (await (await page.request.get("/api/v1/body-goals")).json()) as { today: string };
    const past = new Date(`${today}T00:00:00Z`);
    past.setUTCDate(past.getUTCDate() - 3);
    const day = past.toISOString().slice(0, 10);
    const [exercise] = await sql<{ id: string }[]>`
      INSERT INTO exercises (owner_id, name, category, equipment, record_mode) VALUES (${ownerId}, 'GAP15 bench', 'chest', 'barbell', 'weighted') RETURNING id`;
    const [template] = await sql<{ id: string }[]>`INSERT INTO workout_templates (owner_id, name) VALUES (${ownerId}, 'GAP15 template') RETURNING id`;
    await sql`INSERT INTO workout_template_exercises (owner_id, template_id, exercise_id, position) VALUES (${ownerId}, ${template!.id}, ${exercise!.id}, 0)`;
    const [food] = await sql<{ id: string }[]>`
      INSERT INTO foods (owner_id, name, search_key, base_unit, origin, calories, calories_src, protein_g, protein_src, fat_g, fat_src, carb_g, carb_src) VALUES (${ownerId}, 'GAP15 granola', 'gap15granola', 'g', 'user', 420, 'user', 9, 'user', 14, 'user', 64, 'user') RETURNING id`;
    const [menu] = await sql<{ id: string }[]>`INSERT INTO custom_menus (owner_id, name) VALUES (${ownerId}, 'GAP15 menu') RETURNING id`;
    await sql`INSERT INTO custom_menu_items (owner_id, menu_id, food_id, quantity, position) VALUES (${ownerId}, ${menu!.id}, ${food!.id}, 50, 0)`;
    const [done] = await sql<{ id: string }[]>`
      INSERT INTO workout_sessions (owner_id, name, status, started_at, ended_at)
      VALUES (${ownerId}, 'GAP15 done', 'completed', ${`${day}T03:00:00Z`}, ${`${day}T04:00:00Z`}) RETURNING id`;
    const [entry] = await sql<{ id: string }[]>`
      INSERT INTO workout_session_exercises (owner_id, session_id, exercise_id, position, name_snapshot, record_mode_snapshot, side_multiplier_snapshot)
      VALUES (${ownerId}, ${done!.id}, ${exercise!.id}, 0, 'GAP15 bench', 'weighted', 1) RETURNING id`;
    await sql`INSERT INTO workout_sets (owner_id, session_exercise_id, position, weight_kg, reps) VALUES (${ownerId}, ${entry!.id}, 0, 60, 8)`;
    await sql`
      INSERT INTO food_entries (owner_id, local_date, meal, food_id, name_snapshot, unit_snapshot, quantity, calories, protein_g, fat_g, carb_g)
      VALUES (${ownerId}, ${day}, 'breakfast', ${food!.id}, 'GAP15 granola', 'g', 50, 210, 4.5, 7, 32)`;
    const [active] = await sql<{ id: string }[]>`
      INSERT INTO workout_sessions (owner_id, name, status, started_at) VALUES (${ownerId}, 'GAP15', 'active', now()) RETURNING id`;
    return {
      "/meals": "/meals",
      "/meals/[date]": `/meals/${day}`,
      "/meals/foods": "/meals/foods",
      "/meals/foods/[id]": `/meals/foods/${food!.id}`,
      "/meals/foods/new": "/meals/foods/new",
      "/meals/menus": "/meals/menus",
      "/meals/menus/[id]": `/meals/menus/${menu!.id}`,
      "/meals/menus/new": "/meals/menus/new",
      "/meals/targets": "/meals/targets",
      "/progress": "/progress",
      "/progress/body": "/progress/body",
      "/progress/goals": "/progress/goals",
      "/today": "/today",
      "/workouts": "/workouts",
      "/workouts/[date]": `/workouts/${day}`,
      "/workouts/exercises": "/workouts/exercises",
      "/workouts/exercises/[id]": `/workouts/exercises/${exercise!.id}`,
      "/workouts/exercises/[id]/progress": `/workouts/exercises/${exercise!.id}/progress`,
      "/workouts/exercises/new": "/workouts/exercises/new",
      "/workouts/history": "/workouts/history",
      "/workouts/sessions/[id]": `/workouts/sessions/${active!.id}`,
      "/workouts/templates": "/workouts/templates",
      "/workouts/templates/[id]": `/workouts/templates/${template!.id}`,
      "/workouts/templates/new": "/workouts/templates/new",
    };
  }

  /** Loads `path` until its data has loaded, and reports any help the page showed, even for a moment. */
  async function standingHelp(page: Page, locale: "ja" | "en", path: string): Promise<string[]> {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 }), path).toBeVisible();
    const text = await mainText(page);
    await page.waitForLoadState("networkidle");
    const found: string[] = [];
    for (const note of await page.locator('#main [role="note"][aria-label], .ui-notice--help').all()) {
      const label = (await note.getAttribute("aria-label")) ?? "";
      if (/^(ヒント|Tip)$/.test(label) || (await note.evaluate((el) => el.classList.contains("ui-notice--help")))) found.push(`note: ${label}`);
    }
    if ((await page.locator(".onb").count()) > 0) found.push("intro");
    const seen = [...(await page.evaluate(() => (window as unknown as { __seenText: string[] }).__seenText)), text].join("\n");
    found.push(...helpIn(seen, locale));
    for (const word of seen.match(new RegExp(HELP_WORDS[locale].source, HELP_WORDS[locale].flags + "g")) ?? []) found.push(`word: ${word}`);
    return [...new Set(found)].sort();
  }

  for (const [locale, width, intro] of [["ja", 390, "completed"], ["en", 1280, "skipped"]] as const) {
    test(`${locale} ${width}px, intro ${intro} and every hint dismissed: no screen of the four areas shows a hint, the intro or other standing help`, async ({ page, context }) => {
      test.setTimeout(240_000);
      await page.setViewportSize({ width, height: 844 });
      await context.addInitScript(recordSeenText);
      const me = await signUp(context, { locale });
      await sql`UPDATE onboarding_states SET intro = ${intro}, dismissed_hints = ${AREAS} WHERE owner_id = ${me.userId}`;
      const screens = await seedScreens(page, me.userId);
      // Every route of the four areas has its address: none is left unchecked.
      expect(Object.keys(screens).sort()).toEqual(areaRoutes());
      expect(areaRoutes().length).toBeGreaterThanOrEqual(24);
      for (const [route, path] of Object.entries(screens)) {
        expect(await standingHelp(page, locale, path), `${locale} ${route} ${path}`).toEqual([]);
      }

      // The check is not blind: a help note shown for a moment on load is reported, though it is gone.
      const planted = locale === "ja" ? { label: "ヒント", text: "使い方: 食品を追加します" } : { label: "Tip", text: "How to use: add a food" };
      await page.addInitScript((planted) => {
        window.addEventListener("load", () => {
          const note = document.createElement("div");
          note.className = "ui-notice ui-notice--help";
          note.setAttribute("role", "note");
          note.setAttribute("aria-label", planted.label);
          note.innerHTML = `<p>${planted.text}</p>`;
          document.querySelector("#main")!.prepend(note);
          setTimeout(() => note.remove(), 100);
        });
      }, planted);
      await expect
        .poll(() => standingHelp(page, locale, "/meals"))
        .toEqual(locale === "ja" ? ["word: ヒント", "word: 使い方"] : ["word: How to use", "word: Tip"]);
    });
  }

  test("the check is not blind: an intro string rendered on Today after the intro and every hint are over is reported (ja, en)", async ({ page, context }) => {
    for (const locale of ["ja", "en"] as const) {
      const fresh = await context.browser()!.newContext({ baseURL: process.env.E2E_BASE_URL });
      await fresh.addInitScript(recordSeenText);
      const me = await signUp(fresh, { locale });
      await sql`UPDATE onboarding_states SET intro = 'completed', dismissed_hints = ${AREAS} WHERE owner_id = ${me.userId}`;
      const today = await fresh.newPage();
      const welcome = onboarding(locale).flow.welcome as Tree;
      // A plain line, and a templated one as the page writes it (the date filled in, the bold gone).
      const planted = welcome.body as string;
      const filled = locale === "ja" ? "今日 2026/06/15(月)から" : "From today, 2026/06/15 (Mon)";
      await today.addInitScript(
        (lines) => {
          window.addEventListener("load", () => {
            for (const text of lines) {
              const line = document.createElement("p");
              line.textContent = text;
              document.querySelector("#main")!.append(line);
            }
          });
        },
        [planted, filled],
      );
      expect(await standingHelp(today, locale, "/today")).toEqual([`text: ${planted}`, `text: ${welcome.from as string}`].sort());
      await fresh.close();
    }
    void page;
  });

  test("the check is not blind: before its dismissal, each area's real hint is reported (ja, en)", async ({ page, context }) => {
    await context.addInitScript(recordSeenText);
    for (const locale of ["ja", "en"] as const) {
      const me = await signUp(context, { locale, introSkipped: true });
      const { hint, firstRecords } = onboarding(locale);
      for (const area of AREAS) {
        const found = await standingHelp(page, locale, `/${area}`);
        // Today's hint is the 最初の記録 card (ONB-7): its own strings are reported.
        const expected = area === "today" ? [`text: ${firstRecords!.title as string}`] : [`note: ${hint.label}`, `text: ${hint[area]}`];
        expect(found, `${locale} ${area}`).toEqual(expect.arrayContaining(expected));
      }
      await sql`UPDATE onboarding_states SET dismissed_hints = ${AREAS} WHERE owner_id = ${me.userId}`;
    }
  });
});

test.describe("4.5-12 the intro makes no prediction and suggests no goal or plan", () => {
  /** Wording that proposes a goal or a target to reach; the intro asks only what the user will log most. */
  const GOAL_WORDS = {
    ja: /目標|ゴール|目指|達成|理想/,
    en: /\bgoals?\b|\btargets?\b|aim (for|at)|achieve|ideal/i,
  } as const;
  const FORBIDDEN = { ja: [PREDICTION_WORDS.ja, PLAN_WORDS.ja, GOAL_WORDS.ja], en: [PREDICTION_WORDS.en, PLAN_WORDS.en, GOAL_WORDS.en] } as const;
  type Focus = "workouts" | "meals" | "both";
  const FOCUS_LABELS = { ja: { workouts: "ワークアウト", meals: "食事", both: "両方" }, en: { workouts: "Workouts", meals: "Meals", both: "Both" } } as const;
  const START = { ja: "はじめる", en: "Start" } as const;
  const NEXT = { ja: "次へ", en: "Next" } as const;
  /** The order the answer gives (spec 4.5: the chosen area's sample first; unanswered reads as Both). */
  const orderFor = (focus: Focus | null) =>
    focus === "meals" ? ["welcome", "tryMeal", "tryWorkout", "timeZone", "finish"] : ["welcome", "tryWorkout", "tryMeal", "timeZone", "finish"];

  /** Every forbidden word in `text`, as `word: …`, and every date after tomorrow, as `date: …`. */
  function findingsIn(text: string, locale: "ja" | "en", today: string): string[] {
    const words = FORBIDDEN[locale].flatMap((pattern) => text.match(new RegExp(pattern.source, pattern.flags + "g")) ?? []).map((word) => `word: ${word}`);
    // Today and tomorrow (the date may turn while the test runs, or the owner's zone may be ahead of the server's).
    const tomorrow = new Date(`${today}T00:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const dates = datesIn(text, today).filter((date) => date > tomorrow.toISOString().slice(0, 10)).map((date) => `date: ${date}`);
    return [...new Set([...words, ...dates])].sort();
  }

  /**
   * Walks a new account's intro from /today through its five steps with `focus` answered (null: unanswered),
   * presses both samples past their caps, and returns the text of each step as it settled, every text the
   * intro ever put on the page (so a line shown for a moment is seen) and the steps in the order shown.
   */
  async function walkIntro(page: Page, locale: "ja" | "en", focus: Focus | null) {
    await page.goto("/today");
    const intro = page.locator(".onb");
    await expect(intro).toHaveAttribute("data-step", "welcome");
    if (focus) await page.getByRole("radio", { name: FOCUS_LABELS[locale][focus], exact: true }).check();
    const steps: string[] = [];
    const settled: string[] = [];
    for (const [index, step] of orderFor(focus).entries()) {
      await expect(intro, `${locale} ${focus} ${step}`).toHaveAttribute("data-step", step);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const add = intro.locator(".onb-try__add");
      if (step === "tryWorkout") {
        // One press past the cap of 5 sets (by keyboard: an aria-disabled button takes no click): it adds nothing.
        for (let press = 0; press < 6; press += 1) await add.press("Enter");
        await expect(intro.locator(".onb-try__rows > li")).toHaveCount(5);
        await expect(add).toHaveAttribute("aria-disabled", "true");
      }
      if (step === "tryMeal") {
        // One press past the cap of 4 meals: today's square at level 4.
        for (let press = 0; press < 5; press += 1) await add.press("Enter");
        await expect(intro.locator(".ui-grid__mark[data-today]")).toHaveAttribute("data-level", "4");
        await expect(add).toHaveAttribute("aria-disabled", "true");
      }
      if (step === "timeZone") await expect(intro.locator(".onb-tz__value")).toBeVisible();
      await page.waitForLoadState("networkidle");
      steps.push(step);
      settled.push(await intro.innerText());
      if (step !== "finish") await page.getByRole("button", { name: index === 0 ? START[locale] : NEXT[locale], exact: true }).click();
    }
    const seen = await page.evaluate(() => (window as unknown as { __seenText: string[] }).__seenText);
    return { steps, settled, seen: [...seen, ...settled].join("\n") };
  }

  test("the finder reports each forbidden word and a future date, and lets the intro's own dates through", () => {
    const today = "2026-11-28";
    expect(findingsIn("今日 2026/11/28(土)から 2026/11/29", "ja", today)).toEqual([]);
    expect(findingsIn("From today, 2026/11/28 (Sat)", "en", today)).toEqual([]);
    expect(findingsIn("このペースなら 2027年3月28日 に達成予定", "ja", today)).toEqual(["date: 2027-03-28", "word: ペース", "word: 達成", "word: 達成予定"]);
    expect(findingsIn("おすすめの目標", "ja", today)).toEqual(["word: おすすめ", "word: 目標"]);
    expect(findingsIn("We suggest a plan: reach your goal by Mar 28", "en", today)).toEqual(["date: 2027-03-28", "word: goal", "word: plan", "word: suggest"]);
    expect(findingsIn("Predicted weight", "en", today)).toEqual(["word: Predict"]);
  });

  for (const [locale, width] of [["ja", 390], ["en", 1280]] as const) {
    test(`${locale} ${width}px, every focus answer: no step of the intro, with both samples at their caps, predicts or suggests a goal or a plan`, async ({ page, context }) => {
      test.setTimeout(180_000);
      await page.setViewportSize({ width, height: 844 });
      await context.addInitScript(recordSeenText);
      const catalog = (namespace: string) => JSON.parse(readFileSync(join(process.cwd(), "messages", locale, `${namespace}.json`), "utf8"));
      const flow = catalog("onboarding").flow;
      const sample = catalog("onboardingTry");
      for (const focus of [null, "workouts", "meals", "both"] as const) {
        await signUp(context, { locale });
        const { today } = (await (await page.request.get("/api/v1/body-goals")).json()) as { today: string };
        const { steps, settled, seen } = await walkIntro(page, locale, focus);
        // All five steps were walked, in the answer's order, and each step's own text was read (not a blind check).
        expect(steps, `${locale} ${focus}`).toEqual(orderFor(focus));
        const NB = String.fromCharCode(160);
        const titles = [flow.welcome.title, sample.workout.title, sample.meal.title, flow.timeZone.title, flow.finish.title];
        for (const title of titles) expect(seen.replaceAll(NB, " "), `${locale} ${focus}`).toContain(title.replaceAll(NB, " "));
        expect(settled.join("\n"), `${locale} ${focus}`).toContain(flow.finish.later);
        expect(findingsIn(seen.replaceAll(NB, " "), locale, today), `${locale} ${focus}`).toEqual([]);
      }
    });
  }

  test("the check is not blind: a prediction or a suggestion shown for a moment in an intro step is reported (ja, en)", async ({ browser }) => {
    test.setTimeout(120_000);
    for (const locale of ["ja", "en"] as const) {
      const context = await browser.newContext({ baseURL: process.env.E2E_BASE_URL });
      await context.addInitScript(recordSeenText);
      await signUp(context, { locale });
      const page = await context.newPage();
      const { today } = (await (await page.request.get("/api/v1/body-goals")).json()) as { today: string };
      const ahead = new Date(`${today}T00:00:00Z`);
      ahead.setUTCDate(ahead.getUTCDate() + 90);
      const [y, m, d] = ahead.toISOString().slice(0, 10).split("-");
      const planted = locale === "ja" ? `おすすめの目標: ${y}/${m}/${d} に到達予定` : `Suggested goal: on track for ${y}/${m}/${d}`;
      // Put into the meal sample once it is shown, and taken out again at the first press on it (before the step settles).
      await page.addInitScript((planted) => {
        new MutationObserver((_, observer) => {
          const step = document.querySelector('.onb[data-step="tryMeal"] .onb-preview');
          if (!step) return;
          observer.disconnect();
          const line = document.createElement("p");
          line.textContent = planted;
          step.append(line);
          document.addEventListener("keydown", () => line.remove(), { once: true });
        }).observe(document, { childList: true, subtree: true, attributes: true });
      }, planted);
      const { seen, settled } = await walkIntro(page, locale, null);
      // Gone before the step settled: only the recorder saw it.
      expect(settled.join("\n"), locale).not.toContain(planted);
      const found = findingsIn(seen.replaceAll(String.fromCharCode(160), " "), locale, today);
      const date = ahead.toISOString().slice(0, 10);
      expect(found, locale).toEqual(
        locale === "ja"
          ? [`date: ${date}`, "word: おすすめ", "word: 到達予定", "word: 目標"]
          : [`date: ${date}`, "word: Suggest", "word: goal", "word: on track"].sort(),
      );
      await context.close();
    }
  });
});

test.describe("GAP-13 the intro's last step starts a session only when pressed", () => {
  const NB = String.fromCharCode(160);
  async function sessionsOf(ownerId: string): Promise<number> {
    const [row] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM workout_sessions WHERE owner_id = ${ownerId}`;
    return row!.n;
  }

  test("a direct visit to /today starts nothing; step 5 creates a session only after the press; the request is never in the address or storage", async ({ page, context }) => {
    const starts: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/workout-sessions") starts.push(page.url());
    });
    const addresses: string[] = [];
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) addresses.push(frame.url());
    });

    // A direct visit, the intro already over.
    const before = await signUp(context, { introSkipped: true });
    await page.goto("/today");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(starts).toEqual([]);
    expect(await sessionsOf(before.userId)).toBe(0);

    // The intro up to its last step, and a while on it: nothing is made before the press.
    const me = await signUp(context);
    await page.goto("/today");
    await page.getByRole("button", { name: "はじめる", exact: true }).click();
    for (let step = 2; step < 5; step += 1) await page.getByRole("button", { name: "次へ", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`記録した日が、1${NB}マスずつ埋まる`);
    await page.waitForLoadState("networkidle");
    expect(starts).toEqual([]);
    expect(await sessionsOf(me.userId)).toBe(0);
    const stored = () => page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]));
    expect(await stored()).not.toMatch(/pending/i);

    await page.getByRole("button", { name: "空のセッションを開始", exact: true }).click();
    await expect(page).toHaveURL(/\/workouts\/sessions\/[^/]+$/);
    expect(starts).toHaveLength(1);
    expect(await sessionsOf(me.userId)).toBe(1);
    for (const address of [...addresses, page.url()]) expect(new URL(address).search + new URL(address).hash, address).toBe("");
    expect(await stored()).not.toMatch(/pending/i);

    // Taken once: Today again, by a link or a reload, starts nothing more.
    await page.goto("/today");
    await expect(page.locator(".td-actions").getByRole("link", { name: "セッションを再開" })).toBeVisible();
    await page.reload();
    await page.waitForLoadState("networkidle");
    expect(starts).toHaveLength(1);
    expect(await sessionsOf(me.userId)).toBe(1);
  });
});
