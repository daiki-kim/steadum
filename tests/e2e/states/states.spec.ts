import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";
import postgres from "postgres";

import { expect, test } from "../fixtures";
import { refusedCredential } from "../support/google-credential";
import { signIn } from "../support/login";
import { fixContributions, NOW, seedOwner } from "../visual/seed";

/**
 * States of docs/design/screen-state-inventory.md that no other E2E
 * reproduced (B-062). The table in tests/e2e/states/README.md maps every
 * state of the inventory to the test that reproduces it; the rows that point
 * here are these.
 */

const GIS = "https://accounts.google.com/gsi/client";
const headers = () => ({
  origin: process.env.E2E_BASE_URL!,
  "Idempotency-Key": randomUUID(),
});

let sql: postgres.Sql;

test.beforeAll(() => {
  sql = postgres(process.env.E2E_DATABASE_URL!, { max: 2, onnotice: () => {} });
});

test.afterAll(async () => {
  await sql.end();
});

/**
 * A token whose payload names an account. Google never signed it, and the server refuses it without asking Google for its keys (support/google-credential.ts, FIX-34).
 */
const ACCOUNT = "someone.private@example.com";
const credential = () => refusedCredential({ email: ACCOUNT, name: "Someone Private", sub: "123" });

/** Google's script, served after `delay` resolves; its button hands back {@link credential}. */
async function slowGoogle(page: Page, delay: Promise<void>, requested: () => void = () => {}) {
  await page.route(GIS, async (route) => {
    requested();
    await delay;
    await route.fulfill({
      contentType: "text/javascript",
      body: `window.google = { accounts: { id: {
        initialize(options) { window.__gisCallback = options.callback; },
        renderButton(host) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = "Fake Google";
          button.onclick = () => window.__gisCallback({ credential: ${JSON.stringify(credential())} });
          host.replaceChildren(button);
        },
      } } };`,
    });
  });
}

test.describe("Authentication", () => {
  test("loading: Google's button is announced as loading, then signing in is announced while the server answers", async ({ page }) => {
    let release!: () => void;
    let requested!: () => void;
    const started = new Promise<void>((resolve) => (requested = resolve));
    await slowGoogle(page, new Promise<void>((resolve) => (release = resolve)), requested);
    // FIX-42: the page's font is held until Google's script has been requested, so the script
    // always starts before the load event, and the load event then waits on the held script.
    // The navigation therefore must not wait for "load" (it would time out on a slow machine).
    let fontHeld = false;
    await page.route("**/_next/static/media/*.woff2", async (route) => {
      fontHeld = true;
      await started;
      await route.continue();
    });
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    const google = page.getByRole("group", { name: "Google でログイン" });
    await expect(google).toHaveAttribute("aria-busy", "true");
    await expect(google).toContainText("Google ログインを読み込み中");
    // The hold above is in place (the page still preloads its font under that path).
    expect(fontHeld).toBe(true);
    release();
    await expect(page.getByRole("button", { name: "Fake Google" })).toBeVisible();
    await expect(google).not.toHaveAttribute("aria-busy", "true");

    let answer!: () => void;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    await page.route("**/api/v1/auth/login", async (route) => {
      await answered;
      await route.continue();
    });
    await page.getByRole("button", { name: "Fake Google" }).click();
    const signingIn = page.getByRole("main").getByRole("status");
    await expect(signingIn).toBeVisible();
    await expect(signingIn).toHaveText("ログインしています");
    answer();
    await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toHaveText("Steadum はまもなく公開です");
    await expect(signingIn).toHaveCount(0);
  });

  test("denied: the refusal is the common coming-soon view and does not disclose the account that tried", async ({ page }) => {
    await slowGoogle(page, Promise.resolve());
    await page.goto("/login");
    const replies: { status: number; body: string }[] = [];
    await page.route("**/api/v1/auth/login", async (route) => {
      const response = await route.fetch();
      replies.push({ status: response.status(), body: await response.text() });
      await route.fulfill({ response });
    });
    await page.getByRole("button", { name: "Fake Google" }).click();
    await expect.poll(() => replies.length).toBe(1);
    expect(replies[0]!.status).toBe(403);
    expect(replies[0]!.body).not.toContain(ACCOUNT);
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { level: 1 })).toHaveText("Steadum はまもなく公開です");
    await expect(main.getByText("いまは招待制で、公開に向けて準備を進めています。", { exact: true })).toBeVisible();
    // Neither the address nor the name of the account is shown anywhere on the screen.
    await expect(page.locator("body")).not.toContainText(ACCOUNT);
    await expect(page.locator("body")).not.toContainText("Someone Private");
    // INV-0: not an error; the way out is picking another account.
    await expect(main.getByRole("alert")).toHaveCount(0);
    await expect(main.getByRole("button", { name: "別のアカウントでログイン", exact: true })).toBeVisible();
  });
});

test.describe("Meals: quantity validation", () => {
  test("the add dialog refuses an empty, zero, too large or too precise amount next to the input, sends nothing, and records a valid one", async ({ page, context }) => {
    await signIn(context);
    const posts: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/api/v1/food-entries")) posts.push(request.url());
    });
    await page.goto("/meals");
    await page.getByRole("region", { name: "朝食" }).getByRole("button", { name: "朝食に追加" }).click();
    const dialog = page.getByRole("dialog", { name: "食品を追加" });
    await dialog.getByLabel("食品を検索").fill("ごはん");
    await dialog.getByRole("button", { name: "ごはん(精白米)を選ぶ" }).click();
    const amount = dialog.getByLabel("摂取量");
    const record = dialog.getByRole("button", { name: "朝食に記録する" });

    for (const [typed, message] of [
      ["", "値を入力してください。"],
      ["0", "0 より大きい値を入力してください。"],
      ["100001", "100000 以下で入力してください。"],
      ["1.2345", "小数は 3 桁までです。"],
    ] as const) {
      await amount.fill(typed);
      await record.click();
      await expect(amount).toHaveAttribute("aria-invalid", "true");
      await expect(amount).toHaveAccessibleDescription(new RegExp(message.replace(/[.()]/g, "\\$&")));
      await expect(dialog.getByText(message)).toBeVisible();
    }
    expect(posts).toEqual([]);

    await amount.fill("150");
    await expect(amount).not.toHaveAttribute("aria-invalid", "true");
    await record.click();
    await expect(dialog).toHaveCount(0);
    expect(posts).toHaveLength(1);
  });
});

test.describe("Progress: a single point", () => {
  /** The browser's today, a past day (lessons: not the day the suite runs). */
  const DAY = "2026-04-20";

  test("one body record and one day of meals each draw one dot inside the chart, with start = latest, no change, and a one-row table", async ({ page, context }) => {
    const me = await signIn(context);
    await sql`INSERT INTO body_records (owner_id, local_date, weight_kg, body_fat_percent) VALUES (${me.userId}, '2026-04-18', 70.4, 18.5)`;
    await sql`
      INSERT INTO food_entries (owner_id, local_date, meal, name_snapshot, unit_snapshot, quantity, calories, protein_g, fat_g, carb_g)
      VALUES (${me.userId}, '2026-04-18', 'lunch', 'food', 'g', 100, 650, 40, 20, 70)`;
    await page.clock.setFixedTime(new Date(`${DAY}T12:00:00+09:00`));
    await page.goto("/progress");

    const body = page.getByTestId("body-trend");
    await expectOneDotInside(page.getByTestId("body-weight-chart"));
    await expect(body.getByTestId("body-weight-start")).toHaveText("70.4 kg");
    await expect(body.getByTestId("body-weight-latest")).toHaveText("70.4 kg");
    await expect(body.getByTestId("body-weight-change")).toBeVisible();
    await expect(body.getByTestId("body-weight-change")).toHaveText("±0 kg");
    await expectOneDotInside(page.getByTestId("body-bodyFat-chart"));
    await body.locator(".pg-table summary").click();
    await expect(body.locator(".pg-table tbody tr")).toHaveCount(1);
    await expect(body.locator(".pg-table tbody tr")).toBeVisible();

    await expectOneDotInside(page.getByTestId("nutrition-chart"));
  });

  async function expectOneDotInside(chart: Locator) {
    await expect(chart).toBeVisible();
    const dots = chart.locator(".pg-chart__dot");
    await expect(dots).toHaveCount(1);
    await expect(dots.first()).toBeVisible();
    const plot = (await chart.locator(".pg-chart__plot").boundingBox())!;
    const dot = (await dots.first().boundingBox())!;
    const cx = dot.x + dot.width / 2;
    const cy = dot.y + dot.height / 2;
    expect(cx).toBeGreaterThanOrEqual(plot.x);
    expect(cx).toBeLessThanOrEqual(plot.x + plot.width);
    // Not on the bottom edge (that would read as 0) and not off the top.
    expect(cy).toBeGreaterThan(plot.y);
    expect(cy).toBeLessThan(plot.y + plot.height);
  }
});

test.describe("reduced motion (inventory: all screens)", () => {
  const spinner = (page: Page) => page.locator(".ui-loading__spinner").first();
  const motion = (page: Page) =>
    spinner(page).evaluate((el) => ({
      animation: getComputedStyle(el).animationName,
      transition: getComputedStyle(document.querySelector(".ui-button")!).transitionDuration,
    }));

  test("with prefers-reduced-motion the spinner does not spin and buttons do not animate; without it they do", async ({ page }) => {
    await page.goto("/ui-fixtures");
    await expect(spinner(page)).toBeVisible();
    const normal = await motion(page);
    expect(normal.animation).toBe("ui-spin");
    expect(normal.transition).not.toMatch(/^0s(, 0s)*$/);

    await page.emulateMedia({ reducedMotion: "reduce" });
    const reduced = await motion(page);
    expect(reduced.animation).toBe("none");
    expect(reduced.transition).toMatch(/^0s(, 0s)*$/);
  });

  /** Elements of the page that animate or transition (any non-zero duration). */
  const moving = (page: Page) =>
    page.evaluate(() => {
      const moves = (value: string) => value.split(",").some((part) => parseFloat(part) > 0);
      const found: string[] = [];
      for (const el of Array.from(document.querySelectorAll("body *"))) {
        const style = getComputedStyle(el);
        if ((style.animationName !== "none" && moves(style.animationDuration)) || moves(style.transitionDuration)) {
          found.push(`${el.tagName.toLowerCase()}.${typeof el.className === "string" ? el.className.split(" ")[0] : ""}`);
        }
      }
      return [...new Set(found)];
    });

  test("on every screen with an animation of its own (navigation, buttons, list rows), nothing moves with prefers-reduced-motion", async ({ page, context }) => {
    await signIn(context);
    for (const path of ["/today", "/workouts", "/workouts/exercises", "/workouts/templates", "/meals", "/meals/foods", "/progress", "/settings", "/admin/invites"]) {
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.goto(path);
      await expect(page.locator("#main .ui-loading")).toHaveCount(0);
      // The check finds what moves: without the preference each screen has moving parts.
      expect((await moving(page)).length, path).toBeGreaterThan(0);
      await page.emulateMedia({ reducedMotion: "reduce" });
      expect(await moving(page), path).toEqual([]);
    }
  });
});

test.describe("Workout: set inputs are visible on every row (B-062)", () => {
  test("the weight and reps inputs stand out from both a warm-up and a working set's row", async ({ page, context }) => {
    await signIn(context);
    const session = (await (
      await page.request.post("/api/v1/workout-sessions", {
        headers: headers(),
        data: {},
      })
    ).json()) as { id: string };
    const exercises = (await (await page.request.get("/api/v1/exercises")).json()) as { items: { id: string; name: string }[] };
    const bench = exercises.items.find((item) => item.name === "Barbell Bench Press")!;
    const entry = (await (await page.request.post(`/api/v1/workout-sessions/${session.id}/exercises`, { headers: headers(), data: { exerciseId: bench.id } })).json()) as { id: string };
    for (const set of [
      { kind: "warmup", weightKg: 40, reps: 10 },
      { kind: "working", weightKg: 60, reps: 8 },
    ]) {
      const response = await page.request.post(`/api/v1/workout-sessions/${session.id}/exercises/${entry.id}/sets`, { headers: headers(), data: set });
      expect(response.status()).toBe(201);
    }
    await page.goto(`/workouts/sessions/${session.id}`);
    const rows = page.locator(".wk-set");
    await expect(rows).toHaveCount(2);
    for (const row of [rows.nth(0), rows.nth(1)]) {
      await expect(row).toBeVisible();
      const [rowColor, inputColor] = await row.evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el.querySelector(".ui-field__input")!).backgroundColor]);
      expect(inputColor).not.toBe(rowColor);
    }
  });
});

/** Elements matching `selector` that overflow, or take more than one line of text. */
const broken = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((els) =>
    els.flatMap((el) => {
      const style = getComputedStyle(el);
      const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5;
      const content = el.getBoundingClientRect().height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth);
      const overflow = el.scrollWidth > el.clientWidth;
      // Its box also stays inside the card around it.
      const card = el.closest(".ml-macro, .ml-intake__item, .ml-meal, .ui-list-row, .ui-card")?.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      const outside = card ? box.right > card.right + 0.5 || box.left < card.left - 0.5 : false;
      return overflow || content > line * 1.5 || outside ? [`${el.className} "${el.textContent?.trim()}" ${Math.round(content)}px/${line}px overflow=${overflow} outside=${outside}`] : [];
    }),
  );

for (const width of [390, 1024, 1280])
  test.describe(`${width}px English: marks and buttons stay on one line inside their box (B-062 review)`, () => {
    test.use({ viewport: { width, height: 844 } });
    const DAY = "2026-05-11";

    test("「≈ Known values only」 on every total of Meals and Today, and each meal's two adds", async ({ page, context }) => {
      const me = await signIn(context);
      expect(
        (
          await page.request.patch("/api/v1/profile", {
            headers: headers(),
            data: { version: 1, locale: "en" },
          })
        ).status(),
      ).toBe(200);
      // Every total of the day is partly known: one food with large values, one with none.
      await sql`
      INSERT INTO food_entries (owner_id, local_date, meal, name_snapshot, unit_snapshot, quantity, calories, protein_g, fat_g, carb_g, sugar_g, fiber_g, salt_g)
      VALUES (${me.userId}, ${DAY}, 'breakfast', 'big', 'g', 100, 1234.5, 123.4, 123.4, 1234.5, 123.4, 123.4, 12.3),
             (${me.userId}, ${DAY}, 'lunch', 'unknown', 'g', 100, NULL, NULL, NULL, NULL, NULL, NULL, NULL)`;
      await page.clock.setFixedTime(new Date(`${DAY}T12:00:00+09:00`));

      for (const path of ["/meals", "/today"]) {
        await page.goto(path);
        const marks = page.locator("#main .ml-partial");
        await expect(marks.first()).toBeVisible();
        // Calories, protein, fat, carbohydrate, sugar, fiber and salt.
        await expect(marks).toHaveCount(7);
        await expect(marks.first()).toHaveText("Known values only");
        expect(await broken(page, "#main .ml-partial"), path).toEqual([]);
      }

      await page.goto("/meals");
      const adds = page.locator("#main .ml-meal__add");
      await expect(adds.first()).toBeVisible();
      await expect(adds).toHaveCount(8);
      await expect(page.getByRole("button", { name: "Add to Breakfast", exact: true })).toBeVisible();
      expect(await broken(page, "#main .ml-meal__add")).toEqual([]);
    });
  });

test.describe("継続マップ on a phone (B-062 review)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("scrolled to the latest week, no cell is cut at either edge of the scroller", async ({ page, context }) => {
    await signIn(context);
    // The maps end on the server's today: fixed to a day whose month begins in the
    // last week column, which cut a cell before FIX-10 (and to no run date, lesson 54).
    await fixContributions(page, "2026-12-01");
    for (const path of ["/today", "/progress"]) {
      await page.goto(path);
      const scrollers = page.locator(".hm__scroller");
      await expect(scrollers).toHaveCount(2);
      await expect(scrollers.first()).toBeVisible();
      for (const scroller of await scrollers.all()) {
        const cut = await scroller.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          const left = box.left + parseFloat(style.paddingLeft);
          const right = box.right - parseFloat(style.paddingRight);
          // Cells of the first row that are only partly inside the visible area.
          return Array.from(el.querySelectorAll(".hm__row:first-child .hm__cell"))
            .map((cell) => cell.getBoundingClientRect())
            .filter((cell) => (cell.left < left - 0.5 && cell.right > left + 0.5) || (cell.left < right - 0.5 && cell.right > right + 0.5))
            .map((cell) => Math.round(cell.left));
        });
        expect(cut, path).toEqual([]);
        // The latest week is in view.
        expect(await scroller.evaluate((el) => Math.abs(el.scrollWidth - el.clientWidth - el.scrollLeft) <= 1)).toBe(true);
      }
    }
  });
});

for (const width of [1024, 1280]) {
  test.describe(`Meals at ${width}px (B-062 review)`, () => {
    test.use({ viewport: { width, height: 800 } });

    test("scrolled to the end, the adds cover none of the page's text", async ({ page, context }) => {
      await signIn(context);
      expect(
        (
          await page.request.patch("/api/v1/profile", {
            headers: headers(),
            data: { version: 1, locale: "en" },
          })
        ).status(),
      ).toBe(200);
      await page.goto("/meals");
      // The copy shown at this width (the page has one for a phone and one for a PC, QA-5).
      const bar = page.locator(".ml-add-bar:visible");
      await expect(bar).toBeVisible();
      await expect(page.locator("#main .ui-loading")).toHaveCount(0);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await expect.poll(() => page.evaluate(() => Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight)).toBe(true);
      // No text of the page lies under the bar (QA-3: on a PC the bar sits in the page, so this holds at any scroll position).
      const covered = await page.evaluate(() => {
        const bar = Array.from(document.querySelectorAll(".ml-add-bar")).find((el) => el.checkVisibility())!;
        const box = bar.getBoundingClientRect();
        const hits: string[] = [];
        const walker = document.createTreeWalker(document.querySelector("#main")!, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!node.textContent?.trim() || bar.contains(node)) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const rect of Array.from(range.getClientRects())) {
            if (rect.left < box.right && box.left < rect.right && rect.top < box.bottom && box.top < rect.bottom) hits.push(node.textContent.trim());
          }
        }
        return hits;
      });
      expect(covered).toEqual([]);
    });
  });
}

for (const locale of ["ja", "en"] as const) {
  test.describe(`390px ${locale}: every button label stays on one line inside its box (B-062 review)`, () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test("Today, the session, Meals, Progress and Settings with records", async ({ page, context }) => {
      const { sessionId } = await seedOwner(page, context, locale);
      await page.clock.setFixedTime(NOW);
      for (const path of ["/today", `/workouts/sessions/${sessionId}`, "/meals", "/progress", "/settings/account", "/settings/export"]) {
        await page.goto(path);
        await expect(page.locator("#main .ui-button").first()).toBeVisible();
        await expect(page.locator("#main .ui-loading")).toHaveCount(0);
        expect(await broken(page, "#main .ui-button"), path).toEqual([]);
      }
    });
  });
}
