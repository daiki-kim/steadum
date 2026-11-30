import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { waitForLayoutSettled } from "./support/layout";
import { signIn } from "./support/login";

/**
 * UI-4 (audit P1, P5, G3): every list, detail and edit screen is one page
 * frame — the area nav, an optional back link, the title row, notices, the
 * body — so the title sits at the same place on each (pinned here in
 * absolute pixels at 390px and 1280px, ja and en); detail screens read through
 * one wrapper (loading, unavailable, not found, kept data on a failed
 * re-fetch); and the archive card is the last card of the four detail
 * screens that have one.
 */

type Locale = "ja" | "en";
const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

async function post<T>(page: Page, path: string, data: unknown): Promise<T> {
  const response = await page.request.post(path, { headers: headers(), data });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}

async function useLocale(page: Page, locale: Locale) {
  if (locale === "ja") return;
  const profile = (await (await page.request.get("/api/v1/profile")).json()) as { version: number };
  const switched = await page.request.patch("/api/v1/profile", { data: { version: profile.version, locale }, headers: headers() });
  expect(switched.status()).toBe(200);
}

async function exerciseId(page: Page, name: string): Promise<string> {
  const catalog = (await (await page.request.get("/api/v1/exercises")).json()) as { items: { id: string; name: string }[] };
  return catalog.items.find((e) => e.name === name)!.id;
}

type Fixture = { exercise: string; bench: string; food: string; menu: string; template: string };

async function seed(page: Page): Promise<Fixture> {
  const bench = await exerciseId(page, "Barbell Bench Press");
  const exercise = await post<{ id: string }>(page, "/api/v1/exercises", { name: "片手ケーブルカール", category: "arms", equipment: "cable", recordMode: "weighted", sideMultiplier: 2 });
  const food = await post<{ id: string }>(page, "/api/v1/foods", { name: "自作グラノーラ", baseUnit: "g", calories: 400, proteinG: 10, fatG: 8, carbG: 70 });
  const menu = await post<{ id: string }>(page, "/api/v1/custom-menus", { name: "朝定食", items: [{ foodId: food.id, quantity: 50 }] });
  const template = await post<{ id: string }>(page, "/api/v1/workout-templates", { name: "胸の日", exerciseIds: [bench] });
  return { exercise: exercise.id, bench, food: food.id, menu: menu.id, template: template.id };
}

/** The three kinds of frame position: an area's top screen, a screen under it (back link), a Progress sub-screen (no area nav). */
type Kind = "top" | "under" | "progress";
const screens = (f: Fixture): Array<{ path: string; kind: Kind }> => [
  { path: "/workouts/exercises", kind: "top" },
  { path: "/workouts/templates", kind: "top" },
  { path: "/workouts/history", kind: "top" },
  { path: "/meals/foods", kind: "top" },
  { path: "/meals/menus", kind: "top" },
  { path: "/meals/targets", kind: "top" },
  { path: "/workouts/exercises/new", kind: "under" },
  { path: `/workouts/exercises/${f.exercise}`, kind: "under" },
  { path: `/workouts/exercises/${f.bench}/progress`, kind: "under" },
  { path: "/workouts/templates/new", kind: "under" },
  { path: `/workouts/templates/${f.template}`, kind: "under" },
  { path: "/meals/foods/new", kind: "under" },
  { path: `/meals/foods/${f.food}`, kind: "under" },
  { path: "/meals/menus/new", kind: "under" },
  { path: `/meals/menus/${f.menu}`, kind: "under" },
  { path: "/progress/goals", kind: "progress" },
  { path: "/progress/body", kind: "progress" },
];

/**
 * Where the title's top edge sits, in page pixels, per viewport and kind: the
 * main area's top padding (24px, 48px from 1024px), the area nav (48px track
 * and a 20px gap, 28px from 1024px) and the back link (44px + 8px). The phone
 * adds the 56px top bar.
 */
const TITLE_TOP: Record<number, Record<Kind, number>> = {
  390: { top: 56 + 24 + 48 + 20, under: 56 + 24 + 48 + 20 + 44 + 8, progress: 56 + 24 + 44 + 8 },
  1280: { top: 48 + 48 + 28, under: 48 + 48 + 28 + 44 + 8, progress: 48 + 44 + 8 },
};

const box = async (locator: Locator) => {
  const b = (await locator.boundingBox())!;
  const scrollY = await locator.page().evaluate(() => window.scrollY);
  return { top: Math.round(b.y + scrollY), bottom: Math.round(b.y + scrollY + b.height), x: Math.round(b.x), right: Math.round(b.x + b.width) };
};

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
]) {
  for (const locale of ["ja", "en"] as const) {
    test.describe(`${viewport.width}px ${locale}`, () => {
      test.use({ viewport });

      test("every list, detail and edit screen has one frame with its title at the same place", async ({ page, context }) => {
        await signIn(context);
        await useLocale(page, locale);
        const fixture = await seed(page);
        const looks: string[] = [];
        for (const { path, kind } of screens(fixture)) {
          await page.goto(path);
          const frame = page.locator("#main .ui-page");
          await expect(frame, path).toHaveCount(1);
          const header = frame.locator("> .ui-page__header");
          const title = header.getByRole("heading", { level: 1 });
          await expect(title, path).toBeVisible();
          await expect(page.locator("#main h1")).toHaveCount(1);
          await waitForLayoutSettled(page);

          // The slots in order: [back link] → title row → notices → body.
          const slots = await frame.evaluate((el) => [...el.children].map((child) => child.className.split(" ")[0]));
          expect(slots, path).toEqual([...(kind === "top" ? [] : ["ui-back-link"]), "ui-page__header", "ui-page__notices", "ui-page__body"]);

          // The title at one absolute place per kind, its row 24px above the body.
          const titleBox = await box(title);
          expect(titleBox.top, path).toBe(TITLE_TOP[viewport.width]![kind]);
          const bodyBox = await box(frame.locator("> .ui-page__body"));
          expect(bodyBox.top - (await box(header)).bottom, path).toBe(24);
          // The frame starts at the main area's content edge (the 16px gutter on a phone).
          const contentLeft = await page.locator("#main").evaluate((el) => Math.round(el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft)));
          expect((await box(frame)).x, path).toBe(contentLeft);
          if (viewport.width < 1024) expect(contentLeft).toBe(16);
          if (kind !== "progress") {
            const nav = await box(page.locator("#main .ui-area-nav"));
            expect(nav.bottom, path).toBeLessThan(titleBox.top);
          }
          looks.push(await title.evaluate((el) => `${getComputedStyle(el).fontSize} ${getComputedStyle(el).fontWeight} ${getComputedStyle(el).marginTop}`));
        }
        expect(new Set(looks).size, looks.join(" | ")).toBe(1);
      });

      test("a detail screen's title row: name, meta badges, one secondary action; on a phone the primary create floats", async ({ page, context }) => {
        await signIn(context);
        await useLocale(page, locale);
        const fixture = await seed(page);
        await page.goto(`/workouts/exercises/${fixture.exercise}`);
        const header = page.locator("#main .ui-page__header");
        await expect(header.getByRole("heading", { level: 1, name: "片手ケーブルカール" })).toBeVisible();
        await expect(header.locator(".ui-page__meta .ui-badge").first()).toBeVisible();
        const actions = header.locator(".ui-page__actions");
        await expect(actions.getByRole("link")).toHaveCount(1);
        await expect(actions.getByRole("link")).toHaveClass(/ui-button--secondary/);
        // Right of the title row on a PC, under the title when the row wraps on a phone; never past the edge.
        const action = await box(actions.getByRole("link"));
        expect(action.right).toBeLessThanOrEqual(viewport.width - 16);

        await page.goto("/meals/foods");
        const create = page.locator("#main .ui-page__actions .ui-floating-action");
        await expect(create).toBeVisible();
        const createBox = (await create.boundingBox())!;
        if (viewport.width < 1024) {
          // Thumb reach: fixed above the bottom navigation, at the right edge.
          expect(await create.evaluate((el) => getComputedStyle(el).position)).toBe("fixed");
          expect(Math.abs(createBox.x + createBox.width - (viewport.width - 16))).toBeLessThanOrEqual(1);
          const nav = (await page.locator(".ui-bottom-nav").boundingBox())!;
          expect(Math.abs(createBox.y + createBox.height - (nav.y - 16))).toBeLessThanOrEqual(1);
        } else {
          // In the title row at the content's right edge.
          expect(await create.evaluate((el) => getComputedStyle(el).position)).toBe("static");
          const header = await box(page.locator("#main .ui-page__header"));
          expect(Math.abs(createBox.x + createBox.width - header.right)).toBeLessThanOrEqual(1);
          // At the top of the row, level with the title.
          const title = await box(page.locator("#main .ui-page__header h1"));
          expect(Math.abs(createBox.y + (await page.evaluate(() => window.scrollY)) - title.top)).toBeLessThanOrEqual(1);
        }
      });

      test("the archive card is the last card of the exercise, food, menu and template detail, named by its action", async ({ page, context }) => {
        await signIn(context);
        await useLocale(page, locale);
        const fixture = await seed(page);
        const words = locale === "ja" ? { archive: "アーカイブ", restore: "アーカイブを解除", confirm: "アーカイブする" } : { archive: "Archive", restore: "Restore", confirm: "Archive" };
        const notes: Record<string, string> =
          locale === "ja"
            ? { exercise: "種目の選択肢には出ません", food: "新しい記録の検索には出ません", menu: "一覧と「メニューから追加」には出ません", template: "一覧と「テンプレートから開始」には出ません" }
            : { exercise: "Not in the exercise choices", food: "Not in searches for new records", menu: "Not in the list or in “Add from a menu”", template: "Not in the list or in “Start from a template”" };
        for (const [kind, path] of [
          ["exercise", `/workouts/exercises/${fixture.exercise}`],
          ["food", `/meals/foods/${fixture.food}`],
          ["menu", `/meals/menus/${fixture.menu}`],
          ["template", `/workouts/templates/${fixture.template}`],
        ] as const) {
          await page.goto(path);
          const body = page.locator("#main .ui-page__body");
          const archive = body.getByRole("region", { name: words.archive, exact: true });
          await expect(archive, path).toBeVisible();
          await expect(archive).toHaveClass(/ui-archive-section/);
          // Last of the body's cards, below every other one.
          const cards = body.locator(":scope > section.ui-card");
          await expect(cards.last()).toHaveClass(/ui-archive-section/);
          await waitForLayoutSettled(page);
          const archiveTop = (await box(archive)).top;
          for (const card of await cards.all()) {
            if (await card.evaluate((el) => el.classList.contains("ui-archive-section"))) continue;
            expect((await box(card)).bottom, path).toBeLessThan(archiveTop);
          }
          // No standing hint: the title and the button (the effect is in the confirm dialog).
          await expect(archive.locator(".ui-notice, .ui-field__hint")).toHaveCount(0);
          await expect(archive.getByRole("button")).toHaveText(words.archive);

          await archive.getByRole("button", { name: words.archive, exact: true }).click();
          const dialog = page.getByRole("dialog");
          await expect(dialog).toBeVisible();
          await expect(dialog).toHaveAccessibleDescription(/\S/);
          await dialog.getByRole("button", { name: words.confirm, exact: true }).click();

          // Archived: the card is named by restore and carries one short note.
          const restore = body.getByRole("region", { name: words.restore, exact: true });
          await expect(restore, path).toBeVisible();
          await expect(restore.locator(".ui-notice")).toHaveText(notes[kind]!);
          await expect(restore.locator(".ui-notice")).toBeVisible();
          await expect(page.locator("#main .ui-page__meta .ui-badge--archived")).toBeVisible();
          await expect(cards.last()).toHaveClass(/ui-archive-section/);
        }
      });
    });
  }
}

test.describe("read states in the frame (ResourceView)", () => {
  test("not found keeps the frame: the fallback title, the standard body and the way back to the list", async ({ page, context }) => {
    await signIn(context);
    const missing = randomUUID();
    for (const { path, title, heading, back } of [
      { path: `/workouts/exercises/${missing}`, title: "種目の詳細", heading: "種目が見つかりません", back: "種目カタログへ戻る" },
      { path: `/meals/foods/${missing}`, title: "食品の詳細", heading: "食品が見つかりません", back: "食品カタログへ戻る" },
      { path: `/meals/menus/${missing}`, title: "メニューの詳細", heading: "メニューが見つかりません", back: "カスタムメニューへ戻る" },
      { path: `/workouts/templates/${missing}`, title: "テンプレートの詳細", heading: "テンプレートが見つかりません", back: "トレーニングテンプレートへ戻る" },
    ]) {
      await page.goto(path);
      await expect(page.locator("#main .ui-page__header h1")).toHaveText(title);
      const body = page.locator("#main .ui-page__body");
      await expect(body.getByRole("heading", { name: heading })).toBeVisible();
      await expect(body.getByText("削除されたか、URL が正しくありません。")).toBeVisible();
      await expect(body.getByRole("link", { name: back })).toBeVisible();
      await expect(page.locator("#main .ui-archive-section")).toHaveCount(0);
    }
  });

  for (const kind of ["exercise", "food", "menu"] as const) {
    test(`a failed re-fetch keeps the shown ${kind} detail and its input, with the shared Unavailable and a retry below`, async ({ page, context }) => {
      await signIn(context);
      const fixture = await seed(page);
      const { path, api, name } = {
        exercise: { path: `/workouts/exercises/${fixture.exercise}`, api: `/api/v1/exercises/${fixture.exercise}`, name: "片手ケーブルカール" },
        food: { path: `/meals/foods/${fixture.food}`, api: `/api/v1/foods/${fixture.food}`, name: "自作グラノーラ" },
        menu: { path: `/meals/menus/${fixture.menu}`, api: `/api/v1/custom-menus/${fixture.menu}`, name: "朝定食" },
      }[kind];
      await page.goto(path);
      const field = page.locator("#main form").getByLabel("名称", { exact: true });
      await expect(field).toHaveValue(name);
      await waitForLayoutSettled(page);

      // Every later read of the item fails; saving the name makes the screen read it again.
      let failing = true;
      await page.route(`**${api}`, (route) => (failing && route.request().method() === "GET" ? route.fulfill({ status: 500, body: "{}" }) : route.continue()));
      await field.fill(`${name}(改)`);
      await page.getByRole("button", { name: "変更を保存", exact: true }).click();

      const unavailable = page.locator("#main .ui-page__body > .ui-unavailable");
      await expect(unavailable).toBeVisible();
      await expect(unavailable).toContainText("通信できなかったため、内容を表示できませんでした。");
      // The detail stays above it, with what was typed, and the archive card is still the last card.
      await expect(field).toBeVisible();
      await expect(field).toHaveValue(`${name}(改)`);
      expect((await box(unavailable)).top).toBeGreaterThan((await box(page.locator("#main .ui-archive-section"))).bottom);

      failing = false;
      await unavailable.getByRole("button", { name: "再試行" }).click();
      await expect(unavailable).toHaveCount(0);
      await expect(page.getByRole("heading", { level: 1, name: `${name}(改)` })).toBeVisible();
    });
  }
});
