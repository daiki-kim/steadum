import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * The input guidance of the session screen (GAP-2, spec 6.2, 3.2): a barbell
 * exercise says its weight is the total including the bar, an exercise entered
 * per side says so, and every weight on the screen is in kg. Against the
 * production build and this run's database; each test signs in as its own user.
 */

const API = "/api/v1/workout-sessions";

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

async function send<T>(page: Page, method: "post" | "patch", path: string, data: unknown): Promise<T> {
  const response = await page.request[method](path, { headers: headers(), data });
  expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return response.json();
}

async function exerciseId(page: Page, name: string): Promise<string> {
  const { items } = (await (await page.request.get("/api/v1/exercises")).json()) as { items: { id: string; name: string }[] };
  const found = items.find((item) => item.name === name);
  expect(found, name).toBeDefined();
  return found!.id;
}

/** A session in progress with these exercises (catalog names), each with the given sets. */
async function sessionWith(page: Page, entries: { name: string; sets: Record<string, unknown>[] }[]): Promise<string> {
  const session = await send<{ id: string }>(page, "post", API, {});
  for (const entry of entries) {
    const added = await send<{ id: string }>(page, "post", `${API}/${session.id}/exercises`, { exerciseId: await exerciseId(page, entry.name) });
    for (const set of entry.sets) await send(page, "post", `${API}/${session.id}/exercises/${added.id}/sets`, set);
  }
  return session.id;
}

async function switchToEnglish(page: Page) {
  const profile = (await (await page.request.get("/api/v1/profile")).json()) as { version: number };
  await send(page, "patch", "/api/v1/profile", { version: profile.version, locale: "en" });
}

const card = (page: Page, name: string) => page.getByRole("article", { name });

const BARBELL_JA = "重量はバー込みの合計(バー+プレート)";
const PER_SIDE_JA = "片側の値で入力(ボリュームは左右 2 倍)";
const BARBELL_EN = "Weight includes the bar (bar + plates)";
const PER_SIDE_EN = "Enter one side (volume counts both sides)";

test.describe("input guidance by equipment and side (spec 6.2)", () => {
  test("a barbell exercise asks for the total including the bar; a dumbbell one is marked 片側 and asks for one side; neither shows the other's guidance", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const id = await sessionWith(page, [
      { name: "Barbell Bench Press", sets: [{ kind: "working", weightKg: 60, reps: 8 }] },
      { name: "Dumbbell Bench Press", sets: [{ kind: "working", weightKg: 20, reps: 10 }] },
      { name: "Pull-Up", sets: [{ kind: "working", reps: 8 }] },
    ]);
    await page.goto(`/workouts/sessions/${id}`);

    const barbell = card(page, "Barbell Bench Press");
    await expect(barbell.getByText(BARBELL_JA)).toBeVisible();
    await expect(barbell.getByText(PER_SIDE_JA)).toHaveCount(0);
    await expect(barbell.locator(".ui-badge", { hasText: "片側" })).toHaveCount(0);

    const dumbbell = card(page, "Dumbbell Bench Press");
    await expect(dumbbell.locator(".ui-badge", { hasText: "片側" })).toBeVisible();
    await expect(dumbbell.getByText(PER_SIDE_JA)).toBeVisible();
    await expect(dumbbell.getByText(BARBELL_JA)).toHaveCount(0);

    // A bodyweight exercise (no weight field) has neither.
    const pullUp = card(page, "Pull-Up");
    await expect(pullUp.locator(".ui-badge", { hasText: "自重" })).toBeVisible();
    await expect(pullUp.getByText(BARBELL_JA)).toHaveCount(0);
    await expect(pullUp.getByText(PER_SIDE_JA)).toHaveCount(0);

    // The guidance sits with the results it is about, above the first set.
    const results = barbell.getByRole("region", { name: "Barbell Bench Pressの実績" });
    await expect(results.getByText(BARBELL_JA)).toBeVisible();
    const hintBox = (await results.getByText(BARBELL_JA).boundingBox())!;
    const weightBox = (await page.getByLabel("Barbell Bench Press セット1の重量").boundingBox())!;
    expect(hintBox.y).toBeLessThan(weightBox.y);
  });

  test("the guidance follows the exercise's equipment: an own barbell exercise gets it, an own machine one does not", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const own = async (name: string, equipment: string, sideMultiplier: 1 | 2) =>
      send<{ id: string }>(page, "post", "/api/v1/exercises", { name, category: "arms", equipment, muscleTags: [], recordMode: "weighted", sideMultiplier });
    await own("自作バーベルカール", "barbell", 1);
    await own("自作マシンカール", "machine", 2);
    const id = await sessionWith(page, [
      { name: "自作バーベルカール", sets: [{ kind: "working" }] },
      { name: "自作マシンカール", sets: [{ kind: "working" }] },
    ]);
    await page.goto(`/workouts/sessions/${id}`);
    await expect(card(page, "自作バーベルカール").getByText(BARBELL_JA)).toBeVisible();
    await expect(card(page, "自作マシンカール").getByText(BARBELL_JA)).toHaveCount(0);
    await expect(card(page, "自作マシンカール").locator(".ui-badge", { hasText: "片側" })).toBeVisible();
    await expect(card(page, "自作マシンカール").getByText(PER_SIDE_JA)).toBeVisible();
  });

  for (const width of [320, 359, 360, 390, 1024, 1280]) {
    test(`in English at ${width}px the guidance and the badges fit their card without overflowing`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 900 });
      await signIn(context);
      await page.goto("/workouts");
      await switchToEnglish(page);
      const id = await sessionWith(page, [
        { name: "Barbell Bench Press", sets: [{ kind: "working", weightKg: 60, reps: 8 }] },
        { name: "Dumbbell Bench Press", sets: [{ kind: "working", weightKg: 20, reps: 10 }] },
      ]);
      await page.goto(`/workouts/sessions/${id}`);
      const barbell = card(page, "Barbell Bench Press");
      const dumbbell = card(page, "Dumbbell Bench Press");
      await expect(barbell.getByText(BARBELL_EN)).toBeVisible();
      await expect(dumbbell.getByText(PER_SIDE_EN)).toBeVisible();
      await expect(dumbbell.locator(".ui-badge", { hasText: "Per side" })).toBeVisible();
      for (const element of [barbell.getByText(BARBELL_EN), dumbbell.getByText(PER_SIDE_EN), dumbbell.locator(".ui-badge", { hasText: "Per side" })]) {
        const { scroll, client } = await element.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
        expect(scroll).toBeLessThanOrEqual(client);
        const box = (await element.boundingBox())!;
        const cardBox = (await dumbbell.boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(cardBox.x + cardBox.width);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    });
  }
});

test.describe("weights are in kg (spec 3.2)", () => {
  test("the weight field, the set volume, the targets, the summary and the bodyweight load all read kg, in Japanese and in English", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    // A completed session gives the next template start its targets.
    const bench = await exerciseId(page, "Barbell Bench Press");
    const template = await send<{ id: string }>(page, "post", "/api/v1/workout-templates", { name: "胸", exerciseIds: [bench, await exerciseId(page, "Pull-Up")] });
    const previous = await send<{ id: string; version: number; exercises: { id: string }[] }>(page, "post", API, { templateId: template.id });
    await send(page, "post", `${API}/${previous.id}/exercises/${previous.exercises[0]!.id}/sets`, { kind: "working", weightKg: 62.5, reps: 6 });
    await send(page, "patch", `${API}/${previous.id}`, { version: previous.version, status: "completed" });

    const current = await send<{ id: string; exercises: { id: string }[] }>(page, "post", API, { templateId: template.id });
    await send(page, "post", `${API}/${current.id}/exercises/${current.exercises[0]!.id}/sets`, { kind: "working", weightKg: 60, reps: 8 });
    await send(page, "post", `${API}/${current.id}/exercises/${current.exercises[1]!.id}/sets`, { kind: "working", reps: 8, addedWeightKg: 5 });

    for (const [locale, names] of [
      ["ja", { bench: "Barbell Bench Press", pullUp: "Pull-Up", weight: "Barbell Bench Press セット1の重量", added: "Pull-Up セット1の加重", volume: "ボリューム" }],
      ["en", { bench: "Barbell Bench Press", pullUp: "Pull-Up", weight: "Barbell Bench Press set 1 Weight", added: "Pull-Up set 1 Added", volume: "Volume" }],
    ] as const) {
      if (locale === "en") await switchToEnglish(page);
      await page.goto(`/workouts/sessions/${current.id}`);
      const benchCard = card(page, names.bench);
      // The weight field's unit is kg, next to the value.
      const weight = page.getByLabel(names.weight);
      await expect(weight).toHaveValue("60");
      await expect(benchCard.locator(".wk-set .ui-field__unit").first()).toHaveText("kg");
      // The set volume: 60 × 8.
      await expect(benchCard.locator(".wk-set__volume")).toHaveText("480 kg");
      // The target from last time.
      await expect(benchCard.locator(".wk-target__value")).toHaveText(/^62\.5\skg ×\s6\s/);
      // The bodyweight load is kg too.
      await expect(page.getByLabel(names.added)).toHaveValue("5");
      await expect(card(page, names.pullUp).locator(".wk-set__load .ui-field__unit")).toHaveText("kg");
      // The session's total volume.
      await expect(page.locator(".wk-summary")).toContainText(names.volume);
      await expect(page.locator(".wk-summary")).toContainText("480 kg");
      // No other unit of weight appears anywhere.
      await expect(page.locator("main")).not.toContainText(/\b(lb|lbs)\b|ポンド/);
    }
  });
});
