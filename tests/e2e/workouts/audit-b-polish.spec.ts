import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";
import { NOW, seedOwner, type Locale } from "../visual/seed";
import { splitPieces } from "./line-breaks";

/**
 * FIX-29: the workout screens' polish from design audit B. Grouped per-set volume, one duration text on the
 * day list and in history, summary figures kept whole, the bodyweight load label, the warm-up toggle as an
 * action, record-mode and category switches that show every option, no empty slot in the start card, and the
 * form-level validation state shown once in the submit bar.
 */

const API = "/api/v1/workout-sessions";
const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });
const LOCALES: Locale[] = ["ja", "en"];

async function post<T>(page: Page, path: string, data: unknown): Promise<T> {
  const response = await page.request.post(path, { headers: headers(), data });
  expect(response.ok(), `${path} ${await response.text()}`).toBe(true);
  return response.json() as Promise<T>;
}

async function exerciseId(page: Page, name: string): Promise<string> {
  const { items } = (await (await page.request.get("/api/v1/exercises")).json()) as { items: { id: string; name: string }[] };
  return items.find((item) => item.name === name)!.id;
}

async function asLocale(page: Page, locale: Locale) {
  if (locale === "en") {
    const response = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version: 1, locale: "en" } });
    expect(response.ok()).toBe(true);
  }
}

/** The text a sighted user reads (screen-reader-only text left out). */
function visibleText(element: Locator) {
  return element.evaluate((el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => (node.parentElement?.closest(".sr-only") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    let text = "";
    for (let node = walker.nextNode(); node; node = walker.nextNode()) text += node.textContent;
    return text.trim();
  });
}

/** Every option of a segmented control lies whole inside its visible track, and no label is cut inside its option. */
async function expectEveryOptionShown(group: Locator) {
  await expect(group).toBeVisible();
  const problems = await group.evaluate((track) => {
    const box = track.getBoundingClientRect();
    const out: string[] = [];
    if (track.scrollWidth > track.clientWidth + 0.5) out.push(`track scrolls ${track.scrollWidth} > ${track.clientWidth}`);
    for (const option of track.querySelectorAll<HTMLElement>('[role="radio"]')) {
      const rect = option.getBoundingClientRect();
      if (rect.left < box.left - 0.5 || rect.right > box.right + 0.5) out.push(`${option.textContent} ${Math.round(rect.left)}-${Math.round(rect.right)} outside ${Math.round(box.left)}-${Math.round(box.right)}`);
      if (option.scrollWidth > option.clientWidth + 0.5) out.push(`${option.textContent} cut`);
    }
    return out;
  });
  expect(problems).toEqual([]);
}

/** The in-progress session of seedOwner, with two heavy working sets and a Pull-Up entry of one set. */
async function heavySession(page: Page, context: Parameters<typeof seedOwner>[1], locale: Locale) {
  const { sessionId } = await seedOwner(page, context, locale);
  const session = (await (await page.request.get(`${API}/${sessionId}`)).json()) as { exercises: { id: string }[] };
  const bench = session.exercises[0]!.id;
  for (let i = 0; i < 2; i++) await post(page, `${API}/${sessionId}/exercises/${bench}/sets`, { kind: "working", weightKg: 1000, reps: 999 });
  const pullUp = await post<{ id: string }>(page, `${API}/${sessionId}/exercises`, { exerciseId: await exerciseId(page, "Pull-Up") });
  await post(page, `${API}/${sessionId}/exercises/${pullUp.id}/sets`, { kind: "working", reps: 12 });
  return sessionId;
}

for (const locale of LOCALES) {
  test.describe(`${locale}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.clock.setFixedTime(NOW);
    });

    for (const width of [320, 390]) {
      test(`${width}px: per-set volume is grouped and no summary figure breaks from its unit`, async ({ page, context }) => {
        await page.setViewportSize({ width, height: 844 });
        const sessionId = await heavySession(page, context, locale);
        await page.goto(`/workouts/sessions/${sessionId}`);
        await expect(page.getByRole("article")).toHaveCount(3);
        await expect(page.locator(".wk-set__volume").filter({ hasText: "999,000 kg" })).toHaveCount(2);
        await page.evaluate(() => document.fonts.ready);
        const summary = page.locator(".wk-summary");
        await expect(summary.locator("dd").filter({ hasText: "1,998,480 kg" })).toBeVisible();
        for (const value of await summary.locator("dd").all()) {
          const { split, text } = await splitPieces(value);
          expect(split, text).toEqual([]);
        }
        // Each figure stays inside the summary, and none overlaps the next.
        const boxes = await summary.locator("dd").evaluateAll((values) => values.map((value) => {
          const rect = value.getBoundingClientRect();
          return { left: rect.left, right: rect.right, top: rect.top, scroll: value.scrollWidth - value.clientWidth };
        }));
        const outer = (await summary.boundingBox())!;
        for (const box of boxes) {
          expect(box.right).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
          expect(box.scroll).toBeLessThanOrEqual(0);
        }
        for (const [a, b] of boxes.slice(0, -1).map((box, index) => [box, boxes[index + 1]!] as const)) {
          if (Math.abs(a.top - b.top) < 1) expect(a.right).toBeLessThanOrEqual(b.left);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      });
    }

    test("the day list and history show the same duration text", async ({ page, context }) => {
      await seedOwner(page, context, locale);
      const duration = locale === "en" ? "1 h 5 min" : "1 時間 5 分";
      await page.goto("/workouts/history");
      await expect(page.locator(".ui-list-row").first()).toContainText(duration);
      await page.goto(`/workouts/2026-06-12`);
      const row = page.locator(".wk-day__list .ui-list-row");
      await expect(row).toHaveCount(1);
      await expect(row).toContainText(duration);
      await row.getByRole("link").first().click();
      await expect(page.locator(".wk-summary")).toContainText(duration);
    });

    test("the bodyweight load label reads 負荷 / Load, with the set in its accessible name; an unset warm-up toggle reads as an action", async ({ page, context }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      const sessionId = await heavySession(page, context, locale);
      await page.goto(`/workouts/sessions/${sessionId}`);
      // The whole name given at once (FIX-32): no space added between the set and 負荷.
      const group = page.getByRole("radiogroup", { name: locale === "en" ? "Pull-Up set 1 Load" : "Pull-Up セット1の負荷", exact: true });
      await expect(group).toHaveAccessibleName(locale === "en" ? "Pull-Up set 1 Load" : "Pull-Up セット1の負荷");
      await expect(group).toBeVisible();
      const label = page.locator(".wk-set__load .ui-field__label");
      await expect(label).toBeVisible();
      expect(await visibleText(label)).toBe(locale === "en" ? "Load" : "負荷");
      // Off: "+ ウォームアップ" (make it one); on: "✓ ウォームアップ".
      const off = page.locator(".wk-set .ui-chip[aria-pressed='false']").first();
      await expect(off.locator(".ui-chip__mark")).toHaveText("+");
      await expect(off.locator(".ui-chip__mark")).toBeVisible();
      await expect(page.locator(".wk-set .ui-chip[aria-pressed='true'] .ui-chip__mark")).toHaveText("✓");
    });

    for (const width of [320, 344, 360, 390, 1280]) {
      test(`${width}px: the record-mode switch and the catalog's category switch show every option`, async ({ page, context }) => {
        await page.setViewportSize({ width, height: 844 });
        await signIn(context);
        await asLocale(page, locale);
        await page.goto("/workouts/exercises/new");
        await page.evaluate(() => document.fonts.ready);
        await expectEveryOptionShown(page.getByRole("radiogroup", { name: locale === "en" ? "Record mode" : "記録形式" }));
        await page.goto("/workouts/exercises");
        if (width < 1024) await page.getByRole("button", { name: locale === "en" ? "Filters" : "絞り込み" }).click();
        await expectEveryOptionShown(page.getByRole("radiogroup", { name: locale === "en" ? "Category" : "大分類" }));
      });
    }

    for (const width of [390, 1280]) {
      test(`${width}px: the start card has no empty slot when the empty-session start is the page's primary`, async ({ page, context }) => {
        await page.setViewportSize({ width, height: 844 });
        await signIn(context);
        await asLocale(page, locale);
        await page.goto("/workouts");
        const card = page.getByRole("region", { name: locale === "en" ? "Start a session" : "セッションを開始" });
        await expect(card.getByText(locale === "en" ? "No templates yet" : "テンプレートはまだありません")).toBeVisible();
        const title = card.getByRole("heading", { level: 2 });
        const subtitle = card.getByRole("heading", { level: 3 });
        const gap = (await subtitle.boundingBox())!.y - ((await title.boundingBox())!.y + (await title.boundingBox())!.height);
        // The card's own spacing under its title (the title's margin and the card's gap) and nothing else: no
        // row for a start that floats (it was 52px more).
        const spacing = await title.evaluate((el) => parseFloat(getComputedStyle(el).marginBottom) + parseFloat(getComputedStyle(el.parentElement!).rowGap));
        expect(spacing).toBeGreaterThan(0);
        expect(gap).toBeLessThanOrEqual(spacing + 1);
      });

      for (const form of ["exercise", "template"] as const) {
        // FIX-32's shared rule: drawn once with "!", by the sticky bar on a phone and by the status line above the inline bar from 1024px.
        test(`${width}px: the ${form} form shows its form-level validation once, with "!" (in the submit bar on a phone)`, async ({ page, context }) => {
          await page.setViewportSize({ width, height: 844 });
          await signIn(context);
          await asLocale(page, locale);
          await page.goto(form === "exercise" ? "/workouts/exercises/new" : "/workouts/templates/new");
          const bar = page.locator("#main .ui-submit-bar");
          await bar.getByRole("button", { name: locale === "en" ? "Create" : "作成する", exact: true }).click();
          const message = locale === "en" ? "Check your input" : "入力内容を確認してください";
          const shown = page.locator("#main").getByText(message, { exact: true });
          await expect(shown.first()).toBeVisible();
          // Drawn once (the announced live region is screen-reader-only meanwhile).
          const drawn = [];
          for (const item of await shown.all()) {
            // Out of sight: not rendered (the bar's copy from 1024px), screen-reader-only, or clipped away (the status
            // line's phrase while the bar draws it).
            const seen = await item.evaluate((el) => {
              if (!el.checkVisibility()) return false;
              for (let node: Element | null = el; node; node = node.parentElement) {
                if (node.classList.contains("sr-only") || getComputedStyle(node).clip === "rect(0px, 0px, 0px, 0px)") return false;
              }
              return true;
            });
            if (seen) drawn.push(item);
          }
          expect(drawn).toHaveLength(1);
          const holder = width < 1024 ? bar : page.locator("#main .ui-submit-status");
          await expect(holder.getByText(message, { exact: true })).toBeVisible();
          await expect(holder.locator(".ui-save-status__glyph")).toHaveText("!");
          await expect(holder.locator(".ui-save-status__glyph")).toBeVisible();
          // Announced once: one live region of the form holds it.
          await expect(page.getByRole("form").getByRole("status").filter({ hasText: message })).toHaveCount(1);
        });
      }
    }
  });
}

