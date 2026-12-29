import type { Locator, Page } from "@playwright/test";
import postgres from "postgres";

import { expect, test } from "../fixtures";
import { addDays, headers, ownerToday } from "../meals/support";
import { waitForLayoutSettled } from "../support/layout";
import { signIn } from "../support/login";
import { fixContributions, NOW, seedOwner } from "../visual/seed";

/**
 * FIX-28: the Today, Progress, Body and Goals polish of design audit A, against the
 * production build and real sessions. Each test signs in as its own user.
 */

type Locale = "ja" | "en";
const LOCALES: Locale[] = ["ja", "en"];
const NBSP = "\u00a0";

let sql: postgres.Sql;

test.beforeAll(() => {
  sql = postgres(process.env.E2E_DATABASE_URL!, { max: 2, onnotice: () => {} });
});

test.afterAll(async () => {
  await sql.end();
});

async function send<T>(page: Page, method: "post" | "patch" | "put", path: string, data: unknown): Promise<T> {
  const response = await page.request[method](path, { headers: headers(), data });
  expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return response.json() as Promise<T>;
}

async function setLocale(page: Page, userId: string, locale: Locale) {
  await sql`UPDATE profiles SET locale = ${locale} WHERE owner_id = ${userId}`;
}

/**
 * Body records whose figures are as long as real ones (「102.35 kg」, 「-2.55 kg」), ending today, a
 * cancelled goal that started without a body fat value (its start reads 「体脂肪率 記録なし」) and an active
 * goal with a target body fat.
 */
async function seedBody(page: Page): Promise<string> {
  const today = await ownerToday(page);
  await send(page, "put", `/api/v1/body-records/${addDays(today, -40)}`, { weightKg: 110.1, bodyFatPercent: null, version: null });
  const old = await send<{ id: string; version: number }>(page, "post", "/api/v1/body-goals", { targetWeightKg: 105 });
  await send(page, "patch", `/api/v1/body-goals/${old.id}`, { version: old.version, status: "cancelled" });
  for (const [offset, weightKg, bodyFatPercent] of [
    [-28, 104.9, 26.7],
    [-14, 103.75, 25.9],
    [0, 102.35, 24.9],
  ] as const) {
    await send(page, "put", `/api/v1/body-records/${addDays(today, offset)}`, { weightKg, bodyFatPercent, version: null });
  }
  await send(page, "post", "/api/v1/body-goals", { targetWeightKg: 95, targetBodyFatPercent: 20, deadline: addDays(today, 120) });
  return today;
}

/** How many lines `phrase` (a part of the element's text) spans: 1 when it never breaks inside. */
async function linesOf(element: Locator, phrase: string): Promise<number> {
  await expect(element).toContainText(phrase);
  return element.evaluate((root, wanted) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
    const text = nodes.map((node) => node.data).join("");
    const start = text.indexOf(wanted);
    if (start < 0) return -1;
    const locate = (offset: number) => {
      let rest = offset;
      for (const node of nodes) {
        if (rest <= node.data.length) return { node, offset: rest };
        rest -= node.data.length;
      }
      return { node: nodes.at(-1)!, offset: nodes.at(-1)!.data.length };
    };
    const from = locate(start);
    const to = locate(start + wanted.length);
    const range = document.createRange();
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset);
    const tops = new Set([...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top)));
    return tops.size;
  }, phrase);
}

test.describe("consistency map month labels on a phone", () => {
  /**
   * Scrolled to the latest week, the label of a month that began left of the visible edge showed only its
   * end (「月」 of 「10月」, "t" of "Oct"). It is hidden until it is wholly in view; scrolled back, it shows.
   */
  for (const width of [320, 390]) {
    for (const locale of LOCALES) {
      test(`no label is cut at the left edge (${width}px, ${locale})`, async ({ page }) => {
        test.slow();
        await page.setViewportSize({ width, height: 900 });
        const { userId } = await signIn(page.context());
        await setLocale(page, userId, locale);
        let hiddenSeen = 0;
        for (const day of ["2026-12-29", "2026-12-01", "2027-01-01", "2026-06-15", "2026-11-29"]) {
          await page.unrouteAll();
          await fixContributions(page, day);
          await page.goto("/progress");
          for (const kind of ["workouts", "meals"] as const) {
            const scroller = page.getByTestId(`heatmap-${kind}-scroller`);
            await expect(page.getByTestId(`heatmap-${kind}`).locator(`a[data-date="${day}"]`)).toBeInViewport();
            const read = () =>
              scroller.evaluate((el) => {
                const edge = el.getBoundingClientRect().left;
                return {
                  edge,
                  labels: [...el.querySelectorAll(".hm__month")].map((label) => {
                    const range = document.createRange();
                    range.selectNodeContents(label);
                    const text = range.getBoundingClientRect();
                    return { text: label.textContent, left: text.left, right: text.right, shown: getComputedStyle(label).visibility === "visible" };
                  }),
                };
              });
            const at = `${kind} on ${day}`;
            const latest = await read();
            // Of the labels reaching into view, those wholly in view are shown and the one cut by the edge is not.
            const inView = latest.labels.filter((label) => label.right > latest.edge + 0.5);
            for (const label of inView) {
              expect(label.shown, `${at}: ${label.text} at ${label.left} (edge ${latest.edge})`).toBe(label.left >= latest.edge - 0.5);
            }
            expect(inView.filter((label) => label.shown).length, at).toBeGreaterThanOrEqual(2);
            hiddenSeen += inView.filter((label) => label.left < latest.edge - 0.5).length;
            // Back to the first week: the year's first labels are in view and shown again.
            await scroller.evaluate((el) => el.scrollTo({ left: 0 }));
            await expect.poll(async () => (await read()).labels.slice(0, 2).every((label) => label.shown), at).toBe(true);
          }
        }
        // At 390px the case the rule is for occurs in these days (a label begun just left of the edge).
        if (width === 390) expect(hiddenSeen).toBeGreaterThan(0);
      });
    }
  }
});

test.describe("Today's workout card", () => {
  for (const locale of LOCALES) {
    test(`hides the start actions while a session is in progress, shows them without one (${locale})`, async ({ page, context }) => {
      const words =
        locale === "ja"
          ? { templates: "テンプレートから開始", empty: "空のセッションを開始", resume: "セッションを再開", active: "進行中のセッション" }
          : { templates: "Start from a template", empty: "Start an empty session", resume: "Resume session", active: "Session in progress" };
      await page.clock.setFixedTime(NOW);
      await fixContributions(page);
      const { sessionId } = await seedOwner(page, context, locale);
      await page.goto("/today");
      const card = page.getByTestId("today-workout");
      await expect(card.getByText(words.active, { exact: true })).toBeVisible();
      await expect(card.getByRole("heading", { name: words.templates })).toHaveCount(0);
      await expect(card.getByRole("button")).toHaveCount(0);
      await expect(page.getByRole("link", { name: words.resume })).toBeVisible();

      // Without a session the card offers the templates again.
      const session = (await (await page.request.get(`/api/v1/workout-sessions/${sessionId}`)).json()) as { version: number };
      await send(page, "patch", `/api/v1/workout-sessions/${sessionId}`, { version: session.version, status: "completed" });
      await page.reload();
      await expect(card.getByRole("heading", { name: words.templates })).toBeVisible();
      await expect(card.getByRole("button").first()).toBeVisible();
      await expect(card.getByText(words.active, { exact: true })).toHaveCount(0);
    });
  }
});

test.describe("the recorded-day notice of the body record form", () => {
  for (const locale of LOCALES) {
    test(`is one fixed phrase, not the values again (${locale})`, async ({ page }) => {
      const { userId } = await signIn(page.context());
      await setLocale(page, userId, locale);
      const today = await ownerToday(page);
      await send(page, "put", `/api/v1/body-records/${today}`, { weightKg: 102.35, bodyFatPercent: 24.9, version: null });
      const phrase = locale === "ja" ? "記録済み(上書き前に確認します)" : "Already recorded (you'll confirm before overwriting)";
      for (const path of ["/today", "/progress/body"]) {
        await page.goto(path);
        const notice = page.getByTestId("body-record-form").locator(".body-form__existing");
        await expect(notice).toBeVisible();
        await expect(notice, path).toHaveText(phrase, { useInnerText: true });
      }
    });
  }
});

test.describe("one body fat form", () => {
  test("Progress, Today, Body and Goals write 24.9 % the same way in English", async ({ page }) => {
    const { userId } = await signIn(page.context());
    await setLocale(page, userId, "en");
    await seedBody(page);
    const text = (locator: Locator) => locator.evaluate((el) => el.textContent!.trim());
    await page.goto("/today");
    const shown = [await text(page.getByTestId("today-body-fat"))];
    await page.goto("/progress");
    shown.push(await text(page.getByTestId("body-bodyFat-latest")));
    await page.goto("/progress/goals");
    shown.push(await text(page.getByTestId("goal-series-body-fat").getByTestId("goal-current")));
    await page.goto("/progress/body");
    const row = page.locator(".body-records > li").first();
    shown.push(await text(row.locator(".body-values > span").nth(1)));
    expect(shown).toEqual(Array(4).fill(`24.9${NBSP}%`));
  });
});

test.describe("Progress figure tiles", () => {
  for (const width of [320, 390, 1024, 1280]) {
    for (const locale of LOCALES) {
      test(`each value keeps its unit and each date its day, inside its tile (${width}px, ${locale})`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        const { userId } = await signIn(page.context());
        await setLocale(page, userId, locale);
        await seedBody(page);
        await page.goto("/progress");
        for (const series of ["weight", "bodyFat"]) {
          const figures = page.getByTestId(`body-${series}-figures`);
          await expect(figures).toBeVisible();
          await waitForLayoutSettled(page);
          const items = await figures.locator(".pg-figures__item").evaluateAll((list) =>
            list.map((item) => {
              const box = item.getBoundingClientRect();
              return [...item.querySelectorAll("dd")].map((dd) => {
                const range = document.createRange();
                range.selectNodeContents(dd);
                const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
                return { text: dd.textContent, lines: new Set(rects.map((rect) => Math.round(rect.top))).size, right: Math.max(...rects.map((rect) => rect.right)), limit: box.right };
              });
            }),
          );
          expect(items).toHaveLength(3);
          for (const dd of items.flat()) {
            expect(dd.lines, `${series}: ${dd.text}`).toBe(1);
            expect(dd.right, `${series}: ${dd.text}`).toBeLessThanOrEqual(dd.limit + 0.5);
          }
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      });
    }
  }
});

test.describe("Japanese phrases keep together at 320px", () => {
  test("goal dates, past goal start values and the selected day of the map", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    await signIn(page.context());
    const today = await seedBody(page);
    await page.goto("/progress/goals");
    const weight = page.getByTestId("goal-active").getByTestId("goal-series-weight");
    expect(await linesOf(weight.getByTestId("goal-current-date"), "の記録")).toBe(1);
    expect(await linesOf(weight.getByTestId("goal-start-date"), "開始時点")).toBe(1);
    const past = page.getByTestId("goal-past").locator(".goal-past__meta").first();
    expect(await linesOf(past, "記録なし")).toBe(1);
    expect(await linesOf(past, "体脂肪率")).toBe(1);

    await page.route("**/api/v1/contributions", async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      await route.fulfill({ json: { ...json, workouts: [{ date: today, count: 10, level: 3 }] } });
    });
    await page.goto("/progress");
    const detail = page.getByTestId("heatmap-workouts-detail");
    expect(await linesOf(detail, "本番セット")).toBe(1);
    const meals = page.getByTestId("heatmap-meals-detail");
    expect(await linesOf(meals, "記録なし")).toBe(1);
  });
});

test.describe("Goals screen", () => {
  for (const locale of LOCALES) {
    test(`"Check your input" once; no new-goal card while a goal is active; one inner edge (${locale})`, async ({ page }) => {
      const { userId } = await signIn(page.context());
      await setLocale(page, userId, locale);
      await page.goto("/progress/goals");
      const form = page.getByTestId("goal-new");
      await expect(form).toBeVisible();
      await form.getByLabel(locale === "ja" ? "目標体重" : "Target weight").fill("abc");
      await form.getByRole("button", { name: locale === "ja" ? "目標を始める" : "Start goal" }).click();
      const check = locale === "ja" ? "入力内容を確認してください" : "Check your input";
      // Drawn once (FIX-32's shared rule: the status line's copy is announced, not drawn, while the phone bar draws it).
      await expect(form.getByText(check, { exact: true }).first()).toBeVisible();
      const drawn = await form.getByText(check, { exact: true }).evaluateAll((items) =>
        items.filter((el) => {
          if (!el.checkVisibility()) return false;
          for (let node: Element | null = el; node; node = node.parentElement) if (getComputedStyle(node).clip === "rect(0px, 0px, 0px, 0px)") return false;
          return true;
        }).length,
      );
      expect(drawn).toBe(1);

      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await waitForLayoutSettled(page);
        const insets = await page.locator(".ui-card").evaluateAll((cards) =>
          cards.map((card) => card.querySelector(".ui-card__title")!.getBoundingClientRect().left - card.getBoundingClientRect().left),
        );
        expect(insets.length, `${width}px`).toBe(3);
        expect(new Set(insets.map(Math.round)).size, `${width}px: ${insets.join(", ")}`).toBe(1);
      }

      await send(page, "post", "/api/v1/body-goals", { targetWeightKg: 68 });
      await page.reload();
      await expect(page.getByTestId("goal-active").getByRole("button", { name: locale === "ja" ? "達成として終了" : "End as achieved" })).toBeVisible();
      await expect(page.getByTestId("goal-new")).toHaveCount(0);
      // The series' names read in sentence case, as the rest of the panel.
      await expect(page.getByTestId("goal-series-weight").getByRole("heading")).toHaveCSS("text-transform", "none");
    });
  }
});

test.describe("Body screen", () => {
  for (const width of [390, 1280]) {
    test(`the entry and list cards share one inner edge (${width}px)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await signIn(page.context());
      await seedBody(page);
      await page.goto("/progress/body");
      await expect(page.locator(".body-records > li").first()).toBeVisible();
      const insets = await page.locator(".ui-card").evaluateAll((cards) =>
        cards.map((card) => card.querySelector(".ui-card__title")!.getBoundingClientRect().left - card.getBoundingClientRect().left),
      );
      expect(insets).toHaveLength(2);
      expect(Math.round(insets[0]!)).toBe(Math.round(insets[1]!));
    });
  }
});

test.describe("Progress groups", () => {
  for (const width of [1024, 1280]) {
    for (const locale of LOCALES) {
      test(`the 推移 title is 32px under the maps, the period beside its label (${width}px, ${locale})`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        const { userId } = await signIn(page.context());
        await setLocale(page, userId, locale);
        await page.goto("/progress");
        await expect(page.getByTestId("heatmap-meals")).toBeVisible();
        await waitForLayoutSettled(page);
        const m = await page.evaluate(() => {
          const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
          return {
            maps: box(".pg-maps"),
            title: box(".pg-trends .ui-section__title"),
            segment: box(".pg-trends .ui-segment"),
            label: box(".pg-trends .ui-segment > .ui-field__label"),
            options: box(".pg-trends .ui-segment__options"),
            cards: box(".pg-trends__cards"),
            mapsTitle: box(".pg-maps .ui-section__title"),
            pageTitle: box(".pg-title"),
          };
        });
        expect(m.title.top - m.maps.bottom).toBeGreaterThanOrEqual(31);
        expect(m.title.top - m.maps.bottom).toBeLessThanOrEqual(33);
        // The label is beside the options, centred on the title's line, and clear of the maps and the cards.
        expect(m.label.right).toBeLessThanOrEqual(m.options.left);
        expect(Math.abs(m.segment.top + m.segment.height / 2 - (m.title.top + m.title.height / 2))).toBeLessThanOrEqual(2);
        expect(m.segment.top - m.maps.bottom).toBeGreaterThanOrEqual(16);
        expect(m.cards.top - m.segment.bottom).toBeGreaterThanOrEqual(16);
      });
    }
  }
});
