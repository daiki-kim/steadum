import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { signIn } from "./support/login";

/**
 * FIX-13: one select arrow. Every select (the exercise form and catalog filter, the food form,
 * Settings' time zone) is the shared SelectField: the native arrow is dropped, no gradient is
 * painted, and one chevron icon sits within the select's right padding (where the option text,
 * clipped to the content box, never reaches) and lets a tap through to the select. The small marks are square: the
 * contribution-map cells and the bottom navigation's current bar.
 */

type Locale = "ja" | "en";

async function useLocale(page: Page, locale: Locale) {
  if (locale === "ja") return;
  const profile = (await (await page.request.get("/api/v1/profile")).json()) as { version: number };
  const switched = await page.request.patch("/api/v1/profile", {
    data: { version: profile.version, locale },
    headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() },
  });
  expect(switched.status()).toBe(200);
}

/** The select's look and where its arrow sits, measured in the page. */
async function selectLook(select: Locator) {
  return select.evaluate((el) => {
    const style = getComputedStyle(el);
    const arrow = el.nextElementSibling;
    const box = el.getBoundingClientRect();
    const mark = arrow?.getBoundingClientRect();
    const hit = mark ? document.elementFromPoint(mark.x + mark.width / 2, mark.y + mark.height / 2) : null;
    return {
      appearance: style.appearance,
      backgroundImage: style.backgroundImage,
      arrows: el.parentElement!.querySelectorAll(".ui-field__arrow").length,
      arrowTag: arrow?.tagName.toLowerCase() ?? null,
      arrowHidden: arrow?.getAttribute("aria-hidden") ?? null,
      arrowColor: arrow ? getComputedStyle(arrow).color : null,
      mutedColor: getComputedStyle(document.documentElement).getPropertyValue("--color-text-muted").trim(),
      paddingRight: Number.parseFloat(style.paddingRight),
      box: { x: box.x, y: box.y, width: box.width, height: box.height },
      mark: mark ? { x: mark.x, y: mark.y, width: mark.width, height: mark.height } : null,
      hitIsSelect: hit === el,
      overflows: el.scrollWidth > el.clientWidth,
    };
  });
}

/** `#rrggbb` as the browser's computed `rgb(r, g, b)`. */
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;

async function expectOneArrow(select: Locator, where: string) {
  await expect(select, where).toBeVisible();
  // Mid-screen, clear of the sticky bars, so the hit test below reads the select's own spot.
  await select.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const look = await selectLook(select);
  expect(look.appearance, where).toBe("none");
  expect(look.backgroundImage, where).toBe("none");
  expect(look.arrows, where).toBe(1);
  expect(look.arrowTag, where).toBe("svg");
  expect(look.arrowHidden, where).toBe("true");
  expect(look.arrowColor, where).toBe(rgb(look.mutedColor));
  const { box, mark } = look;
  expect(mark, where).not.toBeNull();
  // Inside the select's right padding, 12px from its edge, centred on its height.
  expect(mark!.width, where).toBe(16);
  expect(box.x + box.width - (mark!.x + mark!.width), where).toBeCloseTo(12, 0);
  expect(Math.abs(mark!.y + mark!.height / 2 - (box.y + box.height / 2)), where).toBeLessThanOrEqual(1);
  expect(mark!.x, where).toBeGreaterThanOrEqual(box.x + box.width - look.paddingRight);
  // A tap on the arrow reaches the select.
  expect(look.hitIsSelect, where).toBe(true);
  expect(look.overflows, where).toBe(false);
}

for (const viewport of [
  { width: 320, height: 640 },
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
]) {
  for (const locale of ["ja", "en"] as const) {
    test.describe(`${viewport.width}px ${locale}`, () => {
      test.use({ viewport });

      test("every select of the exercise and food forms has the one shared arrow", async ({ page, context }) => {
        await signIn(context);
        await useLocale(page, locale);

        await page.goto("/workouts/exercises/new");
        const exerciseSelects = page.locator("#main select");
        await expect(exerciseSelects.first()).toBeVisible();
        const exerciseCount = await exerciseSelects.count();
        expect(exerciseCount).toBeGreaterThan(0);
        for (let i = 0; i < exerciseCount; i++) await expectOneArrow(exerciseSelects.nth(i), `exercise form select ${i}`);
        // Picking still works through the native control.
        const equipment = page.getByRole("combobox", { name: locale === "ja" ? "器具" : "Equipment" });
        await equipment.selectOption({ index: 1 });
        await expect(equipment).not.toHaveValue("");

        await page.goto("/meals/foods/new");
        await page.getByRole("button", { name: locale === "ja" ? "候補を追加" : "Add a conversion" }).click();
        const kind = page.locator("#main select");
        await expect(kind).toHaveCount(1);
        await expectOneArrow(kind, "food serving kind");

        // The catalog's equipment filter, behind the filters toggle on a phone.
        await page.goto("/workouts/exercises");
        const filter = page.getByRole("combobox", { name: locale === "ja" ? "器具" : "Equipment" });
        if (!(await filter.isVisible())) await page.getByRole("button", { name: locale === "ja" ? "絞り込み" : "Filters" }).click();
        await expectOneArrow(filter, "catalog equipment filter");

        // Settings' time zone, with today's date in that zone as its description.
        await page.goto("/settings/locale");
        const zone = page.locator("#settings-time-zone");
        await expectOneArrow(zone, "settings time zone");
        await expect(zone).toHaveAccessibleDescription(/2\d{3}/);
      });

      test("the contribution-map cells are square", async ({ page, context }) => {
        await signIn(context);
        await useLocale(page, locale);
        await page.goto("/today");
        const mark = page.locator(".ui-grid__mark").first();
        await expect(mark).toBeVisible();
        expect(await mark.evaluate((el) => getComputedStyle(el).borderRadius)).toBe("0px");
      });
    });
  }
}

test("a disabled select dims its arrow with it, and an invalid one keeps the arrow beside the error ring", async ({ page }) => {
  await page.goto("/ui-fixtures");
  const disabled = page.getByRole("combobox", { name: "変更できない単位" });
  await expect(disabled).toBeDisabled();
  const look = await disabled.evaluate((el) => ({ select: getComputedStyle(el).opacity, arrow: getComputedStyle(el.nextElementSibling!).opacity, cursor: getComputedStyle(el).cursor }));
  expect(look).toEqual({ select: "0.5", arrow: "0.5", cursor: "not-allowed" });
  const enabled = page.getByRole("combobox", { name: "単位", exact: true });
  expect(await enabled.evaluate((el) => getComputedStyle(el.nextElementSibling!).opacity)).toBe("1");
  const invalid = page.getByRole("combobox", { name: "区分" });
  await expect(invalid).toHaveAttribute("aria-invalid", "true");
  await expect(invalid).toHaveAccessibleDescription("区分を選んでください");
  await expectOneArrow(invalid, "invalid select");
});

test("390px: the bottom navigation's current bar is square", async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(context);
  await page.goto("/today");
  const current = page.locator('.ui-bottom-nav .ui-nav__link[aria-current="page"]');
  await expect(current).toBeVisible();
  const bar = await current.evaluate((el) => {
    const style = getComputedStyle(el, "::before");
    return { content: style.content, height: style.height, radius: style.borderRadius };
  });
  expect(bar).toEqual({ content: '""', height: "2px", radius: "0px" });
});
