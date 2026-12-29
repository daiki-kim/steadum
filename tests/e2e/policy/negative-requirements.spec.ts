import { randomUUID } from "node:crypto";

import type { Page, Request } from "@playwright/test";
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
 *          No automatic workout or meal plan on the workout and meal screens (GAP-13):
 *          no recommend/plan wording, even for a moment, and no template, session,
 *          menu or food entry the user did not make.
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

test.describe("9.2-7 no plan generation on the workout and meal screens", () => {
  /** Recommendation or plan wording; プラン is not followed by ク (プランク is the plank). */
  const PLAN_WORDS = {
    ja: /おすすめ|オススメ|お勧め|推奨|提案|プラン(?!ク)|計画|自動生成|(?<![A-Za-z])AI(?![A-Za-z])|ＡＩ/,
    en: /recommend|suggest|\bplan(s|ned)?\b|plan for|auto-?generated|(?<![A-Za-z])AI(?![A-Za-z])/i,
  } as const;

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
      INSERT INTO foods (owner_id, name, base_unit, calories, protein_g, fat_g, carb_g)
      VALUES (${userId}, '自作グラノーラ GAP13', 'g', 420, 9, 14, 64) RETURNING id`;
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
