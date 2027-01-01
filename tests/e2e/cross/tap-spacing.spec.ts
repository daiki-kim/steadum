import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { addDays, logFood, ownerToday } from "../meals/support";
import { signIn } from "../support/login";
import { tapSpacingViolations } from "../support/tap-targets";

/**
 * Spec 14-2 (spacing between tap targets) on a phone (390px) and at the sidebar's first
 * width (1024px), in Japanese and English, measured on the main screens with
 * records on them, so every row, toggle and link of a filled-in day is laid
 * out: Today, Meals, the session screen and Progress. The criterion is in
 * tests/e2e/support/tap-targets.ts (GAP-4).
 */

const headers = () => ({
  origin: process.env.E2E_BASE_URL!,
  "Idempotency-Key": randomUUID(),
});

async function send(page: Page, method: "post" | "patch" | "put", path: string, data: unknown) {
  const response = await page.request[method](path, {
    headers: headers(),
    data,
  });
  expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return response.json();
}

/** A day with meals, a target, a body composition record, a goal and a session in progress with sets. */
async function seed(page: Page): Promise<{ sessionId: string; today: string }> {
  await page.goto("/today");
  const today = await ownerToday(page);
  await send(page, "post", "/api/v1/nutrition-targets", {
    calories: 2000,
    proteinPct: 24,
    fatPct: 27,
    carbPct: 49,
    version: null,
  });
  await logFood(page, {
    name: "ごはん(精白米)",
    localDate: today,
    meal: "breakfast",
    quantity: 150,
  });
  await logFood(page, {
    name: "サラダチキン(プレーン)",
    localDate: today,
    meal: "lunch",
    quantity: 110,
  });
  await logFood(page, {
    name: "ごはん(精白米)",
    localDate: today,
    meal: "lunch",
    quantity: 100,
  });
  await send(page, "put", `/api/v1/body-records/${addDays(today, -3)}`, {
    weightKg: 72,
    bodyFatPercent: 20,
    version: null,
  });
  await send(page, "post", "/api/v1/body-goals", {
    targetWeightKg: 68,
    targetBodyFatPercent: 15,
  });
  await send(page, "put", `/api/v1/body-records/${addDays(today, -1)}`, {
    weightKg: 71,
    bodyFatPercent: 19,
    version: null,
  });
  await send(page, "post", "/api/v1/workout-templates", {
    name: "胸の日",
    exerciseIds: [],
  });

  const exercises = (await (await page.request.get("/api/v1/exercises")).json()) as { items: { id: string; name: string }[] };
  const bench = exercises.items.find((e) => e.name === "Barbell Bench Press")!;
  const pullUp = exercises.items.find((e) => e.name === "Pull-Up");
  const session = await send(page, "post", "/api/v1/workout-sessions", {
    name: "胸の日",
  });
  for (const exercise of [bench, pullUp].filter(Boolean)) {
    const entry = await send(page, "post", `/api/v1/workout-sessions/${session.id}/exercises`, { exerciseId: exercise!.id });
    await send(page, "post", `/api/v1/workout-sessions/${session.id}/exercises/${entry.id}/sets`, { kind: "warmup" });
    await send(page, "post", `/api/v1/workout-sessions/${session.id}/exercises/${entry.id}/sets`, {});
  }
  return { sessionId: session.id as string, today };
}

/**
 * Every section of the screen has answered: no loading state is left. A section
 * that loads after the measurement would lay out targets it never saw (FIX-17).
 */
async function expectSettled(page: Page) {
  await expect(page.locator(".ui-loading")).toHaveCount(0);
}

// 390px is the phone of spec 14-2; 1024px is the first width with the sidebar (lessons: test the exact breakpoint width).
for (const width of [390, 1024]) {
  test.describe(`spec 14-2 tap target spacing at ${width}px`, () => {
    test.use({ viewport: { width, height: 844 } });

    for (const locale of ["ja", "en"] as const) {
      test(`Today, Meals, the session screen and Progress: neighbouring targets are 8px apart or their 44px hit areas do not overlap (${locale})`, async ({ page }) => {
        await signIn(page.context());
        const { sessionId, today } = await seed(page);
        const profile = await (await page.request.get("/api/v1/profile")).json();
        await send(page, "patch", "/api/v1/profile", {
          version: profile.version,
          locale,
        });

        const screens: { path: string; ready: () => Promise<void> }[] = [
          {
            path: "/today",
            ready: () => expect(page.locator('.td-meal-status__item[data-meal="lunch"]')).toHaveAttribute("data-logged", "true"),
          },
          {
            path: `/meals/${today}`,
            ready: () => expect(page.locator('.ml-meal[data-meal="lunch"] .ui-list-row')).toHaveCount(2),
          },
          {
            path: `/workouts/sessions/${sessionId}`,
            ready: () => expect(page.locator(".wk-set-list > li")).toHaveCount(4),
          },
          {
            path: "/progress",
            ready: () => expect(page.getByTestId("body-weight-chart-dot")).toHaveCount(2),
          },
        ];
        for (const screen of screens) {
          await page.goto(screen.path);
          await expect(page.locator("html")).toHaveAttribute("lang", locale);
          await screen.ready();
          await expectSettled(page);
          // The consistency map is a dense grid of small squares at every width (B-041 from 1024px,
          // UX-7 on the phone too): one tab stop with the arrow keys, and the same days in the table.
          const violations = await tapSpacingViolations(page, { exclude: ".ui-grid__link" });
          expect(violations, `${screen.path}: ${JSON.stringify(violations, null, 1)}`).toEqual([]);
        }
      });
    }
  });
}

test.describe("the spacing check itself (lessons: a detector must be shown to catch one)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("reports two small targets 2px apart and overlapping boxes, 20px targets 7px apart and small segmented labels, but not 44px neighbours, exactly 8px apart, 44px segmented labels, or a fixed bar over the content", async ({ page }) => {
    await signIn(page.context());
    // The consistency maps answer after the first paint. Measured before they did, both readings saw
    // a page of loading states; under a full run's load the maps (371 small cells each) landed between
    // the two readings and the second one reported them (FIX-17). Their answer is held back here, so
    // every run sees them arrive late, and the test waits for them before it measures anything.
    await page.route("**/api/v1/contributions*", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await route.continue();
    });
    await page.goto("/today");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    for (const kind of ["workouts", "meals"]) {
      await expect(page.getByTestId(`heatmap-${kind}`).locator(".ui-grid__link").first()).toBeVisible();
    }
    await expectSettled(page);
    // The maps' cells are on screen and are what the screens above exclude (B-041, UX-7): unexcluded, they are reported.
    expect((await tapSpacingViolations(page)).length).toBeGreaterThan(0);
    const before = await tapSpacingViolations(page, { exclude: ".ui-grid__link" });
    expect(before).toEqual([]);

    await page.evaluate(() => {
      const box = document.createElement("div");
      box.id = "gap4-fixture";
      box.style.cssText = "position:relative;height:400px";
      const place = (html: string, css: string) => {
        const holder = document.createElement("div");
        holder.style.cssText = `position:absolute;${css}`;
        holder.innerHTML = html;
        box.appendChild(holder);
      };
      const small = "width:20px;height:20px;min-height:0;min-width:0;padding:0;border:0;margin:0";
      // Violations: 20px targets 2px apart; two boxes on top of each other; 20px targets 7px apart (just under the gap).
      place(`<button style="${small}">a1</button><button style="${small};margin-left:2px">a2</button>`, "top:0;left:0;display:flex");
      place(`<button style="width:60px;height:44px">b1</button>`, "top:60px;left:0");
      place(`<button style="width:60px;height:44px">b2</button>`, "top:70px;left:30px");
      place(`<button style="${small}">h1</button><button style="${small};margin-left:7px">h2</button>`, "top:0;left:200px;display:flex");
      // Passing: 44px targets touching; 20px targets exactly 8px apart (their 44px hit areas overlap, the gap is enough).
      place(`<button style="width:44px;height:44px;margin:0">c1</button><button style="width:44px;height:44px;margin:0">c2</button>`, "top:160px;left:0;display:flex");
      place(`<button style="${small}">d1</button><button style="${small};margin-left:8px">d2</button>`, "top:160px;left:200px;display:flex");
      // A segmented control as the app builds it: a visually hidden radio inside each label, tapped through the label.
      // 44px labels touching pass; 20px labels 2px apart are reported by their labels' text.
      const radio = `<input type="radio" name="gap4" style="position:absolute;opacity:0;width:1px;height:1px;margin:0">`;
      const seg = (text: string, size: number, gap: number) => `<label style="position:relative;display:block;width:${size}px;height:${size}px;margin-left:${gap}px">${radio}${text}</label>`;
      place(`${seg("e1", 44, 0)}${seg("e2", 44, 0)}`, "top:240px;left:0;display:flex");
      place(`${seg("g1", 20, 0)}${seg("g2", 20, 2)}`, "top:240px;left:200px;display:flex");
      place(`<button style="width:100px;height:44px">f1</button>`, "top:320px;left:0");
      document.querySelector("main")!.prepend(box);
      // A fixed button right over f1: whether it covers f1 depends on the scroll, so it is not compared with it.
      const under = Array.from(box.querySelectorAll("button")).find((b) => b.textContent === "f1")!.getBoundingClientRect();
      const fixed = document.createElement("button");
      fixed.textContent = "f2";
      fixed.style.cssText = `position:fixed;top:${under.top}px;left:${under.left}px;width:100px;height:44px;z-index:1000`;
      box.appendChild(fixed);
    });
    const names = (await tapSpacingViolations(page, { exclude: ".ui-grid__link" })).map((v) => [v.a, v.b].map((n) => n.match(/"(.*)"$/)![1]).join(" / "));
    expect(names.sort()).toEqual(["a1 / a2", "b1 / b2", "g1 / g2", "h1 / h2"]);
  });
});
