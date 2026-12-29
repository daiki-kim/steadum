import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn, signUp } from "../support/login";
import { NOW, seedOwner, type Locale } from "../visual/seed";
import { splitPieces } from "../workouts/line-breaks";

/**
 * FIX-32: the follow-ups of the FIX-28 / FIX-29 reviews and audit C. The confirm tone of an achieved goal,
 * body and meal record rows with their actions at the end of their lines at 1280, figures that keep their
 * units, Today's bar and idle states, the session's target rows, load switch, action bar and exercise removal,
 * focus after a goal starts, the described-only help and the minus sign of signed figures.
 */

const API = "/api/v1/workout-sessions";
const NBSP = String.fromCharCode(0xa0);
const MINUS = String.fromCharCode(0x2212);
const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

async function post<T>(page: Page, path: string, data: unknown): Promise<T> {
  const response = await page.request.post(path, { headers: headers(), data });
  expect(response.ok(), `${path} ${response.status()} ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}

async function exerciseId(page: Page, name: string): Promise<string> {
  const { items } = (await (await page.request.get("/api/v1/exercises")).json()) as { items: { id: string; name: string }[] };
  return items.find((item) => item.name === name)!.id;
}

async function readSession(page: Page, id: string) {
  const response = await page.request.get(`${API}/${id}`);
  expect(response.status()).toBe(200);
  return (await response.json()) as { exercises: { id: string; name: string; sets: { id: string }[] }[] };
}

const box = async (locator: Locator) => (await locator.boundingBox())!;

/** The text of each drawn line of an element (characters grouped by their line box). */
function lineTexts(locator: Locator): Promise<string[]> {
  return locator.evaluate((el) => {
    const lines = new Map<number, string>();
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? "";
      for (let i = 0; i < text.length; i++) {
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const rect = range.getClientRects()[0];
        if (!rect) continue;
        const top = Math.round(rect.top + rect.height / 2);
        const key = [...lines.keys()].find((existing) => Math.abs(existing - top) < 4) ?? top;
        lines.set(key, (lines.get(key) ?? "") + text[i]);
      }
    }
    return [...lines.entries()].sort(([a], [b]) => a - b).map(([, text]) => text.trim());
  });
}

test.describe("goals", () => {
  test("the achieved confirm is the primary, not danger red; the cancel confirm stays danger", async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.setFixedTime(NOW);
    await seedOwner(page, context, "ja");
    await page.goto("/progress/goals");
    const active = page.getByTestId("goal-active");
    await active.getByRole("button", { name: "達成として終了" }).click();
    const achieve = page.getByRole("dialog", { name: "目標を達成として終了しますか" }).getByRole("button", { name: "達成として終了" });
    await expect(achieve).toBeVisible();
    await expect(achieve).toHaveClass(/ui-button--primary/);
    await expect(achieve).not.toHaveClass(/ui-button--danger/);
    const looks = await achieve.evaluate((el) => {
      const probe = document.createElement("button");
      probe.className = "ui-button ui-button--danger";
      el.parentElement!.append(probe);
      const danger = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return { mine: getComputedStyle(el).backgroundColor, danger };
    });
    expect(looks.mine).not.toBe(looks.danger);
    await page.getByRole("dialog", { name: "目標を達成として終了しますか" }).getByRole("button", { name: "キャンセル" }).click();
    await active.getByRole("button", { name: "中止する" }).click();
    await expect(page.getByRole("dialog", { name: "目標を中止しますか" }).getByRole("button", { name: "中止する" })).toHaveClass(/ui-button--danger/);
  });

  for (const locale of ["ja", "en"] as Locale[]) {
    test(`${locale}: when a goal starts and the new-goal card leaves, focus moves to the active goal's heading`, async ({ page, context }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await signUp(context, { locale, introSkipped: true });
      await page.goto("/progress/goals");
      const form = page.getByTestId("goal-new");
      await form.getByLabel(locale === "ja" ? "目標体重" : "Target weight").fill("65");
      await form.locator('button[type="submit"]').click();
      await expect(page.getByTestId("goal-new")).toHaveCount(0);
      const heading = page.getByTestId("goal-active").getByRole("heading", { level: 2 });
      await expect(heading).toBeFocused();
      await expect(heading).toHaveText(locale === "ja" ? "進行中の目標" : "Goal in progress");
    });
  }

  test("focus moved elsewhere while the start is in flight stays where the user put it", async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signUp(context, { locale: "ja", introSkipped: true });
    await page.goto("/progress/goals");
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/v1/body-goals", async (route) => {
      if (route.request().method() === "POST") await held;
      await route.fallback();
    });
    const form = page.getByTestId("goal-new");
    await form.getByLabel("目標体重").fill("65");
    await form.locator('button[type="submit"]').click();
    const back = page.getByRole("link", { name: "進捗へ戻る" });
    await back.focus();
    release();
    await expect(page.getByTestId("goal-new")).toHaveCount(0);
    await expect(page.getByTestId("goal-active").getByRole("heading", { level: 2 })).toHaveText("進行中の目標");
    await expect(back).toBeFocused();
  });

  test("the goal's figures keep value and unit together, and a negative difference is drawn with a minus sign as wide as a plus", async ({ page, context }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await page.clock.setFixedTime(NOW);
    await seedOwner(page, context, "ja");
    await page.goto("/progress/goals");
    const active = page.getByTestId("goal-active");
    const summary = active.locator(".goal-active__target");
    await expect(summary).toBeVisible();
    const text = (await summary.textContent())!;
    expect(text).toMatch(new RegExp(`\\d${NBSP}kg`));
    expect(text).toMatch(new RegExp(`\\d${NBSP}%`));
    const toTarget = active.getByTestId("goal-series-weight").getByTestId("goal-to-target");
    await expect(toTarget).toBeVisible();
    const figure = (await toTarget.textContent())!;
    expect(figure.startsWith(MINUS)).toBe(true);
    expect(figure).not.toContain("-");
    // Drawn as wide as a plus in the same figure's font (the hyphen-minus is a wide, thin dash under tabular figures).
    const widths = await toTarget.evaluate((el) => {
      const measure = (glyph: string) => {
        const span = document.createElement("span");
        span.textContent = glyph;
        el.append(span);
        const width = span.getBoundingClientRect().width;
        span.remove();
        return width;
      };
      return { minus: measure(String.fromCharCode(0x2212)), plus: measure("+") };
    });
    expect(Math.abs(widths.minus - widths.plus)).toBeLessThan(1);
  });
});

test.describe("record rows at 1280 put their actions at the end of their lines (ListRow inlineActions)", () => {
  for (const locale of ["ja", "en"] as Locale[]) {
    test(`${locale}: body records and meal entries are about half as tall at 1280, and keep the actions under the lines at 390`, async ({ page, context }) => {
      await page.clock.setFixedTime(NOW);
      await seedOwner(page, context, locale);
      for (const [path, rows] of [
        ["/progress/body", ".body-records > .ui-list-row"],
        ["/meals/2026-06-15", ".ml-entry"],
      ] as const) {
        for (const width of [1280, 390]) {
          await page.setViewportSize({ width, height: 900 });
          await page.goto(path);
          const row = page.locator(rows).first();
          await expect(row).toBeVisible();
          const main = await box(row.locator(".ui-list-row__main"));
          const actions = await box(row.locator(".ui-list-row__actions"));
          const whole = await box(row);
          if (width === 1280) {
            // Beside the name and meta lines, at the row's end, not under them.
            expect(actions.y).toBeLessThan(main.y + main.height);
            expect(actions.x).toBeGreaterThanOrEqual(main.x + main.width);
            expect(whole.x + whole.width - (actions.x + actions.width)).toBeLessThanOrEqual(17);
            if (path === "/progress/body") expect(whole.height).toBeLessThan(90);
            if (path === "/meals/2026-06-15") {
              // Name, meta and the details line, with no empty band under 「栄養値の詳細」 (was 129px, FIX-32 r1).
              expect(whole.height).toBeLessThan(110);
              const details = await box(row.locator(".ml-nutrients > summary"));
              expect(whole.y + whole.height - (details.y + details.height)).toBeLessThanOrEqual(15);
              // Its tap target is still 44px tall.
              const target = await row.locator(".ml-nutrients > summary").evaluate((el) => {
                const before = getComputedStyle(el, "::before");
                return el.getBoundingClientRect().height - parseFloat(before.top) - parseFloat(before.bottom);
              });
              expect(target).toBeGreaterThanOrEqual(44);
            }
          } else {
            expect(actions.y).toBeGreaterThanOrEqual(main.y + main.height);
          }
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        }
      }
    });
  }

  test("ja 320px: a body record's figures never part from their units", async ({ page, context }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await page.clock.setFixedTime(NOW);
    await seedOwner(page, context, "ja");
    await page.goto("/progress/body");
    const values = page.locator(".body-values").first();
    await expect(values).toBeVisible();
    const text = (await values.textContent())!;
    expect(text).toMatch(new RegExp(`\\d${NBSP}kg`));
    expect(text).toMatch(new RegExp(`\\d${NBSP}%`));
    for (const figure of await page.locator(".body-figure").all()) expect(await figure.evaluate((el) => getComputedStyle(el).whiteSpace)).toBe("nowrap");
  });
});

test.describe("Today", () => {
  test("ja 320px: the bar's 「セッションを再開」 keeps one line inside its button", async ({ page, context }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await page.clock.setFixedTime(NOW);
    await seedOwner(page, context, "ja");
    await page.goto("/");
    const resume = page.locator(".td-actions").getByRole("link", { name: "セッションを再開" });
    await expect(resume).toBeVisible();
    const lines = await resume.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size;
    });
    expect(lines).toBe(1);
    expect(await resume.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const meal = page.locator(".td-actions").getByRole("link", { name: "食事を記録" });
    expect((await box(meal)).width).toBeGreaterThanOrEqual(44);
  });

  test("the start's idle status takes no room only as the card's last part under a session in progress; with none it keeps its line", async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.setFixedTime(NOW);
    await seedOwner(page, context, "ja");
    await page.goto("/");
    const card = page.getByTestId("today-workout");
    await expect(card.locator(".td-active")).toBeVisible();
    const status = card.locator(".ui-save-status");
    await expect(status).toHaveAttribute("data-state", "idle");
    expect(await status.evaluate((el) => el.getBoundingClientRect().height)).toBe(0);

    await signUp(context, { locale: "ja", introSkipped: true });
    await page.goto("/");
    // With no session the card opens with the empty state's heading (FIX-27: it was a .td-workout__none line).
    await expect(card.locator(".ui-empty").getByRole("heading", { name: "進行中のセッションはありません", level: 4 })).toBeVisible();
    const empty = card.locator(".ui-save-status");
    expect(await empty.evaluate((el) => parseFloat(getComputedStyle(el).minHeight))).toBeGreaterThan(0);
  });
});

test.describe("the live session", () => {
  test("Workouts day: the start's idle status keeps its line beside the inline start, and takes no room when it is the row's only part", async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signUp(context, { locale: "ja", introSkipped: true });
    await page.goto("/workouts");
    const floating = page.locator(".wk-start > .ui-save-status");
    await expect(floating).toHaveAttribute("data-state", "idle");
    expect(await floating.evaluate((el) => parseFloat(getComputedStyle(el).minHeight))).toBe(0);
    await post(page, API, {});
    await page.reload();
    const inline = page.locator(".wk-start > .ui-save-status");
    await expect(page.locator(".wk-start > button")).toBeVisible();
    expect(await inline.evaluate((el) => parseFloat(getComputedStyle(el).minHeight))).toBeGreaterThan(0);
  });

  for (const locale of ["ja", "en"] as Locale[]) {
    test(`${locale} 320px: target rows keep each figure with its unit, and the load switch's options share the row`, async ({ page, context }) => {
      await page.setViewportSize({ width: 320, height: 844 });
      await page.clock.setFixedTime(NOW);
      const { sessionId } = await seedOwner(page, context, locale);
      const pullUp = await post<{ id: string }>(page, `${API}/${sessionId}/exercises`, { exerciseId: await exerciseId(page, "Pull-Up") });
      await post(page, `${API}/${sessionId}/exercises/${pullUp.id}/sets`, { kind: "working", reps: 12 });
      await page.goto(`/workouts/sessions/${sessionId}`);
      const values = page.locator(".wk-target__value");
      await expect(values.first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      for (const value of await values.all()) {
        const { split, text } = await splitPieces(value);
        expect(split, text).toEqual([]);
        expect(text).toMatch(new RegExp(`\\d${NBSP}kg`));
      }
      // The targets' heading breaks between phrases (「目標(前回の本番セット)」 at 320 ja, FIX-32 r2).
      const heading = page.getByRole("article", { name: "Barbell Bench Press" }).locator(".wk-targets__head > .wk-subtitle");
      expect(await heading.evaluate((el) => getComputedStyle(el).wordBreak)).toBe("auto-phrase");
      // A weighted target that wraps breaks before the ×: "60 kg" / "× 8 reps" (FIX-32 r1).
      for (const value of await page.getByRole("article", { name: "Barbell Bench Press" }).locator(".wk-target__value").all()) {
        const lines = await lineTexts(value);
        for (const line of lines) expect(line.endsWith("×"), lines.join(" / ")).toBe(false);
        if (lines.length > 1) expect(lines[1]!.startsWith("×"), lines.join(" / ")).toBe(true);
      }
      // The three load modes fill the switch's track, as the exercise form's record modes do (fill).
      const group = page.getByRole("radiogroup", { name: locale === "en" ? "Pull-Up set 1 Load" : "Pull-Up セット1の負荷", exact: true });
      await expect(group).toBeVisible();
      const fit = await group.evaluate((track) => {
        const rect = track.getBoundingClientRect();
        const options = Array.from(track.querySelectorAll<HTMLElement>('[role="radio"]'), (option) => option.getBoundingClientRect());
        const rows = new Map<number, { left: number; right: number }>();
        for (const option of options) {
          const row = rows.get(Math.round(option.top)) ?? { left: Infinity, right: -Infinity };
          rows.set(Math.round(option.top), { left: Math.min(row.left, option.left), right: Math.max(row.right, option.right) });
        }
        return { trackLeft: rect.left, trackRight: rect.right, rows: [...rows.values()], cut: Array.from(track.querySelectorAll<HTMLElement>('[role="radio"]')).some((o) => o.scrollWidth > o.clientWidth + 0.5) };
      });
      expect(fit.cut).toBe(false);
      for (const row of fit.rows) {
        expect(row.left - fit.trackLeft).toBeLessThanOrEqual(3);
        expect(fit.trackRight - row.right).toBeLessThanOrEqual(3);
      }
      expect(await group.evaluate((el) => el.closest(".ui-segment")!.classList.contains("ui-segment--fill"))).toBe(true);
    });
  }

  for (const locale of ["en", "ja"] as Locale[]) {
    test(`${locale} 320px: the action bar's unsent count is shown whole between its buttons`, async ({ page, context }) => {
      await page.setViewportSize({ width: 320, height: 844 });
      await signUp(context, { locale, introSkipped: true });
      await page.goto("/workouts");
      const session = await post<{ id: string }>(page, API, {});
      const entry = await post<{ id: string }>(page, `${API}/${session.id}/exercises`, { exerciseId: await exerciseId(page, "Barbell Bench Press") });
      await post(page, `${API}/${session.id}/exercises/${entry.id}/sets`, { kind: "working", weightKg: 60, reps: 8 });
      await page.goto(`/workouts/sessions/${session.id}`);
      const weight = page.getByLabel(locale === "en" ? "Barbell Bench Press set 1 Weight" : "Barbell Bench Press セット1の重量");
      await expect(weight).toHaveValue("60");
      await context.setOffline(true);
      await weight.fill("70");
      await weight.blur();
      const state = page.locator(".ui-action-bar .ui-action-bar__state");
      await expect(state).toHaveText(locale === "en" ? "1 unsent" : "未送信 1 件");
      const fit = await state.evaluate((el) => ({ width: el.scrollWidth <= el.clientWidth + 0.5, height: el.scrollHeight <= el.clientHeight + 0.5 }));
      expect(fit).toEqual({ width: true, height: true });
      // The bar still holds its buttons on one row.
      const bar = await box(page.locator(".ui-action-bar"));
      expect(bar.height).toBeLessThan(80);
      await context.setOffline(false);
    });
  }

  test("a removed exercise leaves as soon as the server deletes it, before the session is read again: its card is inert and nothing more is sent for it", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const session = await post<{ id: string }>(page, API, {});
    const bench = await post<{ id: string }>(page, `${API}/${session.id}/exercises`, { exerciseId: await exerciseId(page, "Barbell Bench Press") });
    await post(page, `${API}/${session.id}/exercises/${bench.id}/sets`, { kind: "working", weightKg: 60, reps: 8 });
    const curl = await post<{ id: string }>(page, `${API}/${session.id}/exercises`, { exerciseId: await exerciseId(page, "Dumbbell Biceps Curl") });
    await page.goto(`/workouts/sessions/${session.id}`);
    const card = page.getByRole("article", { name: "Barbell Bench Press" });
    await expect(card).toBeVisible();
    const doomed = await card.locator("xpath=ancestor::li[1]").elementHandle();

    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const sessionRead = `**${API}/${session.id}`;
    await page.route(sessionRead, async (route) => {
      if (route.request().method() === "GET") await held;
      await route.fallback();
    });
    const sentForDoomed: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes(`/exercises/${bench.id}`)) sentForDoomed.push(request.method());
    });

    await card.getByRole("button", { name: "Barbell Bench Pressを削除" }).click();
    const deleted = page.waitForResponse((response) => response.url().endsWith(`/exercises/${bench.id}`) && response.request().method() === "DELETE");
    await page.getByRole("dialog").getByRole("button", { name: /削除/ }).last().click();
    expect((await deleted).status()).toBe(204);

    // While the re-read is held: the removed card cannot be typed into (inert while it fades, then gone).
    await expect.poll(() => doomed!.evaluate((el) => !el.isConnected || el.closest("[inert]") !== null)).toBe(true);
    await expect(page.getByRole("article")).toHaveCount(1);
    await expect(page.getByRole("article", { name: "Dumbbell Biceps Curl" })).toBeVisible();
    expect(sentForDoomed).toEqual(["DELETE"]);

    release();
    await page.unroute(sessionRead);
    await page.reload();
    await expect(page.getByRole("article")).toHaveCount(1);
    expect((await readSession(page, session.id)).exercises.map(({ id }) => id)).toEqual([curl.id]);
  });
});

test.describe("meals (audit C)", () => {
  // Already met on the base (FIX-26 set word-break: auto-phrase on .fd-portion__name); kept as a regression pin
  // for audit C's item, not as proof of a FIX-32 change.
  test("ja 390px (regression pin, met since FIX-26): the correction dialog's chosen food name breaks between phrases", async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.setFixedTime(NOW);
    await seedOwner(page, context, "ja");
    await page.goto("/meals/2026-06-15");
    const row = page.locator(".ml-entry").first();
    await row.getByRole("button", { name: /を訂正$/ }).click();
    const name = page.getByRole("dialog").locator(".fd-portion__name");
    await expect(name).toBeVisible();
    expect(await name.evaluate((el) => getComputedStyle(el).wordBreak)).toBe("auto-phrase");
    expect(await name.evaluate((el) => el.closest("[lang]")?.getAttribute("lang"))).toBe("ja");
  });
});

test.describe("the phone submit bar's phrase (FIX-32 r1)", () => {
  const FORMS = ["/progress/goals", "/meals/targets", "/meals/foods/new", "/workouts/exercises/new", "/workouts/templates/new", "/meals/menus/new"];
  for (const width of [320, 360, 390]) {
    test(`ja ${width}px: 「入力内容を確認してください」 breaks only between its phrases, never leaving a lone kana`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      await signUp(context, { locale: "ja", introSkipped: true });
      for (const path of FORMS) {
        await page.goto(path);
        const bar = page.locator("#main .ui-submit-bar");
        await bar.locator('button[type="submit"]').click();
        const text = bar.locator(".ui-submit-bar__text");
        await expect(text).toHaveText("入力内容を確認してください");
        await page.evaluate(() => document.fonts.ready);
        const lines = await lineTexts(text);
        expect(lines.length, path).toBeLessThanOrEqual(2);
        if (lines.length === 2) expect(lines, path).toEqual(["入力内容を", "確認してください"]);
        // Beside the button from a 17rem bar (360px and up); under it in a narrower bar (a card's form at 320px).
        const button = await box(bar.locator('button[type="submit"]'));
        const state = await box(bar.locator(".ui-submit-bar__state"));
        const barWidth = await bar.evaluate((el) => el.clientWidth - parseFloat(getComputedStyle(el).paddingLeft) - parseFloat(getComputedStyle(el).paddingRight));
        const rem = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
        if (barWidth < 17 * rem) expect(state.y, path).toBeGreaterThanOrEqual(button.y + button.height);
        else expect(Math.abs(state.y + state.height / 2 - (button.y + button.height / 2)), path).toBeLessThan(2);
      }
    });
  }
});

test.describe("the phone submit bar in English and its scroll room (FIX-32 r2)", () => {
  const FORMS = ["/progress/goals", "/meals/targets", "/meals/foods/new", "/workouts/exercises/new", "/workouts/templates/new", "/meals/menus/new"];
  test("en 320px: \"Check your input\" is drawn whole, never splitting a word, at most two lines", async ({ page, context }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await signUp(context, { locale: "en", introSkipped: true });
    for (const path of FORMS) {
      await page.goto(path);
      const bar = page.locator("#main .ui-submit-bar");
      await bar.locator('button[type="submit"]').click();
      const text = bar.locator(".ui-submit-bar__text");
      await expect(text).toHaveText("Check your input");
      await page.evaluate(() => document.fonts.ready);
      const lines = await lineTexts(text);
      expect(lines.length, path).toBeLessThanOrEqual(2);
      for (const line of lines) expect(["Check your input", "Check your", "input", "Check", "your input"], path).toContain(line);
      expect(await text.evaluate((el) => el.scrollHeight <= el.clientHeight + 0.5), path).toBe(true);
    }
  });

  for (const locale of ["ja", "en"] as Locale[]) {
    test(`${locale} 320px: with the state under the button, a field reached with Tab is not hidden by the bar`, async ({ page, context }) => {
      await page.setViewportSize({ width: 320, height: 640 });
      await signUp(context, { locale, introSkipped: true });
      await page.goto("/progress/goals");
      const bar = page.locator("#main .ui-submit-bar");
      await bar.locator('button[type="submit"]').click();
      const state = await box(bar.locator(".ui-submit-bar__state"));
      const button = await box(bar.locator('button[type="submit"]'));
      // The narrow bar: its state is on its own line.
      expect(state.y).toBeGreaterThanOrEqual(button.y + button.height);
      // From the top, Tab through the form's fields: each lands clear of the bar.
      await page.evaluate(() => window.scrollTo(0, 0));
      const fields = page.getByTestId("goal-new").locator("input");
      await fields.first().focus();
      for (let i = 0; i < (await fields.count()); i++) {
        const field = await box(page.locator(":focus"));
        const barTop = (await box(bar)).y;
        expect(field.y + field.height, `field ${i}`).toBeLessThanOrEqual(barTop);
        await page.keyboard.press("Tab");
      }
    });
  }
});
