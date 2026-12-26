import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { dayText } from "../support/day-text";
import { signIn } from "../support/login";

/**
 * The Workouts day screen takes the Meals form of the day navigation (UX-11, one shared component):
 * outlined "← Previous day" / "Next day →" buttons around the day, the today badge, no way past
 * today, and "Go to today" on any other day. Both screens put it at the same place with the same
 * size, at 390px and 1280px, in ja and en.
 */

type Locale = "ja" | "en";

const COPY = {
  ja: {
    nav: "日付の移動",
    previous: "前の日",
    next: "次の日",
    today: "今日",
    toToday: "今日へ",
    noFuture: "今日より先の日には移動できません。",
    workouts: "ワークアウト",
    meals: "食事",
    label: (word: string, date: string) => `${word}(${dayText(date)})`,
  },
  en: {
    nav: "Change day",
    previous: "Previous day",
    next: "Next day",
    today: "Today",
    toToday: "Go to today",
    noFuture: "You cannot move past today.",
    workouts: "Workouts",
    meals: "Meals",
    label: (word: string, date: string) => `${word} (${dayText(date, "en")})`,
  },
} as const;

const shift = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

async function setUp(page: Page, locale: Locale): Promise<string> {
  await signIn(page.context());
  if (locale === "en") {
    const response = await page.request.patch("/api/v1/profile", {
      headers: {
        origin: process.env.E2E_BASE_URL!,
        "Idempotency-Key": randomUUID(),
      },
      data: { version: 1, locale: "en" },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  return (await (await page.request.get("/api/v1/contributions")).json()).today as string;
}

const dayNav = (page: Page, locale: Locale) => page.getByRole("navigation", { name: COPY[locale].nav });

/** Opens `path` and waits until the screen's data-driven content is in (the box is measured after it). */
async function open(page: Page, path: string, locale: Locale) {
  await page.goto(path);
  if (path.startsWith("/meals")) {
    await expect(page.locator("#main .ml-meal").first()).toBeVisible();
  } else {
    await expect(
      page.getByRole("heading", {
        level: 3,
        name: locale === "en" ? "No workouts on this day" : "この日の記録はありません",
      }),
    ).toBeVisible();
  }
  await expect(page.locator("#main .ui-loading")).toHaveCount(0);
}

type Box = { x: number; y: number; width: number; height: number };
async function boxes(nav: Locator): Promise<Box[]> {
  const parts = [nav, nav.getByRole("link").first(), nav.locator(".ui-daynav__date"), nav.locator(".ui-daynav__step").last()];
  return Promise.all(parts.map(async (part) => (await part.boundingBox())!));
}

function expectSameBoxes(actual: Box[], expected: Box[]) {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((box, index) => {
    for (const key of ["x", "y", "width", "height"] as const) expect(Math.abs(box[key] - expected[index]![key]), `part ${index} ${key}: ${box[key]} vs ${expected[index]![key]}`).toBeLessThan(1);
  });
}

/**
 * "Start an empty session": on a PC right below the day navigation and right-aligned with it, above the cards
 * (as the adds of the Meals day); on a phone fixed above the bottom navigation, within thumb reach.
 */
async function expectPrimaryPlaced(page: Page, locale: Locale, nav: Locator, width: number) {
  const start = page.locator(".wk-day-actions").getByRole("button", {
    name: locale === "en" ? "Start an empty session" : "空のセッションを開始",
  });
  await expect(start).toBeVisible();
  const box = (await start.boundingBox())!;
  const navBox = (await nav.boundingBox())!;
  if (width >= 1024) {
    expect(box.y).toBeGreaterThanOrEqual(navBox.y + navBox.height);
    expect(Math.abs(box.x + box.width - (navBox.x + navBox.width))).toBeLessThan(1);
    expect(box.y + box.height).toBeLessThanOrEqual((await page.locator(".wk-day__start").boundingBox())!.y);
  } else {
    expect(box.y + box.height).toBeGreaterThan(844 - 160);
    expect(box.y + box.height).toBeLessThanOrEqual(844);
  }
}

// 1024px is exactly the breakpoint where the PC layout starts (lessons: also check at the breakpoint).
for (const width of [390, 1024, 1280]) {
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: 844 } });

    for (const locale of ["ja", "en"] as const) {
      test(`${locale}: the day navigation sits at the same place with the same size on Meals and Workouts, today and on a past day`, async ({ page }) => {
        const today = await setUp(page, locale);
        const past = shift(today, -3);
        for (const [meals, workouts] of [
          ["/meals", "/workouts"],
          [`/meals/${past}`, `/workouts/${past}`],
        ] as const) {
          await open(page, meals, locale);
          await expect(page.getByRole("heading", { level: 1, name: COPY[locale].meals })).toBeVisible();
          const reference = await boxes(dayNav(page, locale));
          await open(page, workouts, locale);
          await expect(
            page.getByRole("heading", {
              level: 1,
              name: COPY[locale].workouts,
            }),
          ).toBeVisible();
          const nav = dayNav(page, locale);
          await expect(nav).toBeVisible();
          expectSameBoxes(await boxes(nav), reference);
          // The steps keep one line and the tap size (the longest labels are en).
          for (const step of await nav.locator(".ui-daynav__step").all()) {
            const size = await step.evaluate((el) => ({
              scroll: el.scrollWidth,
              client: el.clientWidth,
              height: el.getBoundingClientRect().height,
            }));
            expect(size.scroll).toBeLessThanOrEqual(size.client);
            expect(size.height).toBeGreaterThanOrEqual(44);
          }
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
          if (workouts === "/workouts") await expectPrimaryPlaced(page, locale, nav, width);
        }
      });
    }
  });
}

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width - 0.5 && b.x < a.x + a.width - 0.5 && a.y < b.y + b.height - 0.5 && b.y < a.y + a.height - 0.5;
const inside = (inner: Box, outer: Box) =>
  inner.x >= outer.x - 0.5 && inner.y >= outer.y - 0.5 && inner.x + inner.width <= outer.x + outer.width + 0.5 && inner.y + inner.height <= outer.y + outer.height + 0.5;

/**
 * Narrow phones (FIX-12): the steps, the day and the today badge never run into each other, nothing
 * is clipped, the steps keep the tap size and the page does not scroll sideways, on both screens.
 */
for (const width of [320, 344, 360]) {
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: 700 } });

    for (const locale of ["ja", "en"] as const) {
      test(`${locale}: the day navigation parts do not overlap or clip on Meals and Workouts, today and on a past day`, async ({ page }) => {
        const today = await setUp(page, locale);
        const past = shift(today, -3);
        for (const path of ["/meals", "/workouts", `/meals/${past}`, `/workouts/${past}`]) {
          await open(page, path, locale);
          const nav = dayNav(page, locale);
          await expect(nav).toBeVisible();
          const navBox = (await nav.boundingBox())!;
          const parts: [string, Locator][] = [
            ["previous", nav.locator(".ui-daynav__step").first()],
            ["day", nav.locator("time")],
            ["next", nav.locator(".ui-daynav__step").last()],
          ];
          if (!path.includes(past)) parts.push(["badge", nav.locator(".ui-daynav__badge")]);
          const measured: [string, Box][] = [];
          for (const [name, part] of parts) {
            await expect(part, `${path} ${name}`).toBeVisible();
            const box = (await part.boundingBox())!;
            expect(inside(box, navBox), `${path} ${name} inside the bar: ${JSON.stringify(box)} in ${JSON.stringify(navBox)}`).toBe(true);
            const size = await part.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
            expect(size.scroll, `${path} ${name} not clipped`).toBeLessThanOrEqual(size.client);
            measured.push([name, box]);
          }
          for (let i = 0; i < measured.length; i++)
            for (let j = i + 1; j < measured.length; j++)
              expect(overlaps(measured[i]![1], measured[j]![1]), `${path}: ${measured[i]![0]} ${JSON.stringify(measured[i]![1])} vs ${measured[j]![0]} ${JSON.stringify(measured[j]![1])}`).toBe(false);
          // The day text itself stays inside its own block (it ran into the previous step, FIX-12).
          const date = (await nav.locator(".ui-daynav__date").boundingBox())!;
          expect(inside(measured[1]![1], date), `${path} day inside its block`).toBe(true);
          for (const step of [measured[0]![1], measured[2]![1]]) expect(step.height).toBeGreaterThanOrEqual(44);
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        }
      });
    }
  });
}

/**
 * The form of the bar (FIX-12): below 420px of bar content the day sits on its own row above the two steps,
 * which share the row; from 420px the steps flank the day on one row. Pinned on both sides of the
 * breakpoint (467/468px viewports: 16px page padding and 8px bar padding each side) and on PC.
 */
for (const [width, stacked] of [
  [320, true],
  [390, true],
  [467, true],
  [468, false],
  [1024, false],
  [1280, false],
] as const) {
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: 844 } });

    for (const locale of ["ja", "en"] as const) {
      test(`${locale}: the bar is ${stacked ? "stacked (day above the steps)" : "one row"}`, async ({ page }) => {
        await setUp(page, locale);
        await open(page, "/workouts", locale);
        const nav = dayNav(page, locale);
        const content = await nav.evaluate((el) => el.clientWidth - 16);
        if (width === 467 || width === 468) expect(content).toBe(width === 467 ? 419 : 420);
        const [, previous, date, next] = await boxes(nav);
        const time = (await nav.locator("time").boundingBox())!;
        expect(Math.abs(previous!.y - next!.y)).toBeLessThan(1);
        if (stacked) {
          expect(time.y + time.height).toBeLessThanOrEqual(previous!.y);
          expect(date!.y + date!.height).toBeLessThanOrEqual(previous!.y);
          // The two steps share the row edge to edge.
          const bar = (await nav.locator(".ui-daynav__bar").boundingBox())!;
          expect(Math.abs(previous!.x - bar.x)).toBeLessThan(1);
          expect(Math.abs(next!.x + next!.width - (bar.x + bar.width))).toBeLessThan(1);
          expect(Math.abs(previous!.width - next!.width)).toBeLessThan(1);
        } else {
          expect(time.x).toBeGreaterThanOrEqual(previous!.x + previous!.width);
          expect(time.x + time.width).toBeLessThanOrEqual(next!.x);
          expect(time.y).toBeLessThan(previous!.y + previous!.height);
          expect(time.y + time.height).toBeGreaterThan(previous!.y);
        }
      });
    }
  });
}

for (const locale of ["ja", "en"] as const) {
  const copy = COPY[locale];

  test(`${locale}: on today next is disabled with the reason and there is no "Go to today"; a past day leads forward and back to today`, async ({ page }) => {
    const today = await setUp(page, locale);
    const yesterday = shift(today, -1);
    await open(page, "/workouts", locale);
    const nav = dayNav(page, locale);
    await expect(nav.locator("time")).toHaveAttribute("datetime", today);
    await expect(nav.locator("time")).toHaveText(dayText(today, locale));
    await expect(nav.getByText(copy.today, { exact: true })).toBeVisible();
    const next = nav.getByRole("button", { name: copy.next });
    await expect(next).toBeVisible();
    await expect(next).toBeDisabled();
    await expect(next).toHaveAccessibleDescription(copy.noFuture);
    await expect(nav.getByRole("link", { name: new RegExp(`^${copy.next}`) })).toHaveCount(0);
    await expect(page.locator("#main").getByRole("link", { name: copy.toToday, exact: true })).toHaveCount(0);
    const previous = nav.getByRole("link", {
      name: copy.label(copy.previous, yesterday),
      exact: true,
    });
    await expect(previous).toHaveAttribute("href", `/workouts/${yesterday}`);

    await previous.click();
    await expect(page).toHaveURL(new RegExp(`/workouts/${yesterday}$`));
    await expect(page.getByRole("heading", { level: 1, name: copy.workouts })).toBeVisible();
    await expect(nav.locator("time")).toHaveAttribute("datetime", yesterday);
    await expect(
      page.getByRole("heading", {
        level: 3,
        name: locale === "en" ? "No workouts on this day" : "この日の記録はありません",
      }),
    ).toBeVisible();
    await expect(nav.getByText(copy.today, { exact: true })).toHaveCount(0);
    await expect(
      nav.getByRole("link", {
        name: copy.label(copy.next, today),
        exact: true,
      }),
    ).toHaveAttribute("href", `/workouts/${today}`);
    await expect(
      nav.getByRole("link", {
        name: copy.label(copy.previous, shift(today, -2)),
        exact: true,
      }),
    ).toHaveAttribute("href", `/workouts/${shift(today, -2)}`);

    // "Go to today" leads to today's own URL, which offers the start again.
    const toToday = page.getByRole("link", { name: copy.toToday, exact: true });
    await expect(toToday).toBeVisible();
    await expect(toToday).toHaveAttribute("href", "/workouts");
    await toToday.click();
    await expect(page).toHaveURL(/\/workouts$/);
    await expect(page.getByRole("heading", { level: 1, name: copy.workouts })).toBeVisible();
    await expect(nav.locator("time")).toHaveAttribute("datetime", today);
    await expect(nav.getByText(copy.today, { exact: true })).toBeVisible();
    await expect(
      page.getByRole("region", {
        name: locale === "en" ? "Start a session" : "セッションを開始",
      }),
    ).toBeVisible();
  });
}

for (const locale of ["ja", "en"] as const) {
  const copy = COPY[locale];

  test(`${locale}: a future day (typed into the URL) has no way further forward and leads back to today`, async ({ page }) => {
    const today = await setUp(page, locale);
    const future = shift(today, 2);
    await open(page, `/workouts/${future}`, locale);
    const nav = dayNav(page, locale);
    await expect(nav.locator("time")).toHaveAttribute("datetime", future);
    await expect(nav.locator("time")).toHaveText(dayText(future, locale));
    await expect(nav.getByText(copy.today, { exact: true })).toHaveCount(0);
    const next = nav.getByRole("button", { name: copy.next });
    await expect(next).toBeVisible();
    await expect(next).toBeDisabled();
    await expect(next).toHaveAccessibleDescription(copy.noFuture);
    await expect(nav.getByRole("link", { name: new RegExp(`^${copy.next}`) })).toHaveCount(0);
    await expect(nav.getByRole("link", { name: copy.label(copy.previous, shift(today, 1)), exact: true })).toHaveAttribute("href", `/workouts/${shift(today, 1)}`);
    const toToday = page.getByRole("link", { name: copy.toToday, exact: true });
    await expect(toToday).toBeVisible();
    await expect(toToday).toHaveAttribute("href", "/workouts");
    await toToday.click();
    await expect(page).toHaveURL(/\/workouts$/);
    await expect(nav.locator("time")).toHaveAttribute("datetime", today);
    await expect(nav.getByText(copy.today, { exact: true })).toBeVisible();
  });
}

test("the today badge is in each area's accent: green in Workouts, sky blue in Meals", async ({ page }) => {
  await setUp(page, "ja");
  const accentOf = async () => page.locator(".ui-daynav__badge").evaluate((el) => getComputedStyle(el).color);
  const token = async (name: string) =>
    page.evaluate((variable) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${variable})`;
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    }, name);
  await open(page, "/workouts", "ja");
  expect(await accentOf()).toBe(await token("--color-workout"));
  await open(page, "/meals", "ja");
  expect(await accentOf()).toBe(await token("--color-meal"));
  expect(await token("--color-workout")).not.toBe(await token("--color-meal"));
});
