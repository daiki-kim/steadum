import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * The exercise progress switches fit every width in both locales (FIX-22): at 320px the English period
 * switch cut "30 days" and left "90 days" and "1 year" touching, and the Japanese "トータルボリューム" did not
 * fit half a row. Each switch stays one row of equal options wherever its own labels fit whole; below that
 * it wraps into two columns (the period two by two, the three cardio values two and one), or one per row for
 * a two-option switch, instead of shrinking its labels.
 */

type Switch = "period" | "weighted" | "bodyweight" | "cardio";

const MODES = [
  { exercise: "Barbell Bench Press", value: "weighted", options: 2 },
  { exercise: "Pull-Up", value: "bodyweight", options: 2 },
  { exercise: "Running", value: "cardio", options: 3 },
] as const;

/**
 * Width of the controls (px) from which each switch is one row, per locale: its options times its longest
 * label (selected weight, 8px padding each side) plus the track's gaps and padding, rounded up. Measured:
 * period "90 days" 73.6 / 「全期間」 61; values 「トータルボリューム」 149.2, "Total volume" 107.3,
 * "Top added weight" 144.0, 「最大追加重量」 106, 「平均ペース」 89.1, "Total time" 86.1. Phones lose 74px to
 * the page and card padding (246px of controls at 320).
 */
const ONE_ROW_FROM: Record<"ja" | "en", Record<Switch, number>> = {
  ja: { period: 256, weighted: 306, bodyweight: 220, cardio: 276 },
  en: { period: 306, weighted: 222, bodyweight: 296, cardio: 268 },
};
/** Columns once wrapped. */
const WRAPPED: Record<Switch, number> = { period: 2, weighted: 1, bodyweight: 1, cardio: 2 };
const OPTIONS: Record<Switch, number> = { period: 4, weighted: 2, bodyweight: 2, cardio: 3 };

/** Options per row, top to bottom, for `count` options in `columns` columns. */
const rowsOf = (count: number, columns: number) => Array.from({ length: Math.ceil(count / columns) }, (_, row) => Math.min(columns, count - row * columns));

async function useEnglish(page: Page) {
  const { version } = (await (await page.request.get("/api/v1/profile")).json()) as { version: number };
  const response = await page.request.patch("/api/v1/profile", {
    headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() },
    data: { version, locale: "en" },
  });
  expect(response.ok()).toBe(true);
}

async function exerciseId(page: Page, name: string): Promise<string> {
  const catalog = await (await page.request.get("/api/v1/exercises")).json();
  return catalog.items.find((e: { name: string }) => e.name === name).id;
}

/** The options of one switch as laid out: each whole, inside its track and the screen, in rows of equal count. */
async function layout(group: Locator, viewport: number) {
  const track = (await group.boundingBox())!;
  const rows = new Map<number, number>();
  for (const option of await group.getByRole("radio").all()) {
    const name = await option.innerText();
    await expect(option).toBeVisible();
    const box = (await option.boundingBox())!;
    // The label's own box, padding included, inside the option: a label that only just fits its border
    // (no space left to the next option) counts as cut, which scrollWidth alone does not see.
    const room = await option.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const text = range.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return Math.min(text.left - box.left - parseFloat(style.paddingLeft), box.right - parseFloat(style.paddingRight) - text.right);
    });
    expect(room, `${name} is cut`).toBeGreaterThanOrEqual(-0.5);
    expect(box.x, name).toBeGreaterThanOrEqual(track.x);
    expect(box.x + box.width, name).toBeLessThanOrEqual(track.x + track.width);
    expect(box.x + box.width, name).toBeLessThanOrEqual(viewport);
    // One line of text: never taller than a tap target and its track padding.
    expect(box.height, name).toBeLessThanOrEqual(46);
    const top = Math.round(box.y);
    rows.set(top, (rows.get(top) ?? 0) + 1);
  }
  return [...rows.values()];
}

/** The width one row of equal options needs: the longest label (selected weight, padding included) per option, plus gaps and track padding. */
async function oneRowNeed(group: Locator) {
  return group.evaluate((track) => {
    const options = Array.from(track.querySelectorAll<HTMLElement>("[role=radio]"));
    const widest = Math.max(
      ...options.map((option) => {
        const copy = option.cloneNode(true) as HTMLElement;
        copy.classList.add("is-selected");
        Object.assign(copy.style, { position: "absolute", width: "max-content" });
        track.append(copy);
        const width = copy.getBoundingClientRect().width;
        copy.remove();
        return width;
      }),
    );
    const style = getComputedStyle(track);
    return options.length * widest + (options.length - 1) * parseFloat(style.columnGap) + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
  });
}

for (const locale of ["ja", "en"] as const) {
  for (const width of [320, 344, 360, 375, 390, 768, 1024, 1280]) {
    test(`${width}px ${locale}: every period and value option is shown whole, one row wherever it fits`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await signIn(page.context());
      if (locale === "en") await useEnglish(page);
      for (const mode of MODES) {
        await page.goto(`/workouts/exercises/${await exerciseId(page, mode.exercise)}/progress`);
        const period = page.getByRole("radiogroup", { name: locale === "ja" ? "期間" : "Period" });
        const value = page.getByRole("radiogroup", { name: locale === "ja" ? "表示する値" : "Value" });
        await expect(value.getByRole("radio")).toHaveCount(mode.options);
        await page.evaluate(() => document.fonts.ready);
        const controls = await page.locator(".wp-controls").evaluate((element) => element.getBoundingClientRect().width);

        for (const [name, group] of [["period", period], [mode.value, value]] as [Switch, Locator][]) {
          const oneRow = controls >= ONE_ROW_FROM[locale][name];
          const columns = oneRow ? OPTIONS[name] : WRAPPED[name];
          expect(await layout(group, width), `${mode.exercise} ${name} at ${controls}px of controls`).toEqual(rowsOf(OPTIONS[name], columns));
          // Never wrapped where one row would hold every label whole (2px for rounding the switch point up).
          if (!oneRow) expect(await oneRowNeed(group), `${name} wraps although one row fits`).toBeGreaterThan(controls - 2);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
    });
  }
}

/*
 * DESIGN-4 (FIX-22 review): the switch points are in rem, so with the text enlarged (the root at 125%) every
 * label still fits whole and the rows stay balanced: each point moves with the labels it was measured from.
 */
for (const locale of ["ja", "en"] as const) {
  for (const width of [320, 390, 1280]) {
    test(`${width}px ${locale}, text at 125%: every option is shown whole and the switch points scale with the text`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await signIn(page.context());
      if (locale === "en") await useEnglish(page);
      for (const mode of MODES) {
        await page.goto(`/workouts/exercises/${await exerciseId(page, mode.exercise)}/progress`);
        await page.evaluate(() => (document.documentElement.style.fontSize = "125%"));
        const period = page.getByRole("radiogroup", { name: locale === "ja" ? "期間" : "Period" });
        const value = page.getByRole("radiogroup", { name: locale === "ja" ? "表示する値" : "Value" });
        await expect(value.getByRole("radio")).toHaveCount(mode.options);
        await page.evaluate(() => document.fonts.ready);
        expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe("20px");
        const controls = await page.locator(".wp-controls").evaluate((element) => element.getBoundingClientRect().width);
        for (const [name, group] of [["period", period], [mode.value, value]] as [Switch, Locator][]) {
          const oneRow = controls >= ONE_ROW_FROM[locale][name] * 1.25;
          expect(await layout(group, width), `${mode.exercise} ${name} at ${controls}px of controls`).toEqual(rowsOf(OPTIONS[name], oneRow ? OPTIONS[name] : WRAPPED[name]));
        }
      }
    });
  }
}
