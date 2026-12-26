import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * UI-2: the same words for the same state on every screen — one not-found
 * pattern (title, one body, a button back to the list), the shared
 * unavailable body, delete confirmations that say 「削除する」 and that they
 * can't be undone, and en counts that agree with their number. Both
 * languages, on a phone and on a PC.
 */

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

async function send(page: Page, method: "post" | "patch", path: string, data: unknown) {
  const response = await page.request[method](path, { headers: headers(), data });
  expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
  return response.json();
}

async function setProfileLocale(page: Page, locale: "ja" | "en") {
  const current = await page.request.get("/api/v1/profile");
  const { version } = (await current.json()) as { version: number };
  const res = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version, locale } });
  expect(res.status()).toBe(200);
}

const COPY = {
  ja: {
    notFoundBody: "削除されたか、URL が正しくありません。",
    unavailable: "通信できなかったため、内容を表示できませんでした。",
    rowStats: "1 種目 · 本番 1 セット",
    deleteTitle: /^.+ セット1を削除しますか$/,
    undo: "(元に戻せません)",
    confirm: "削除する",
    setDelete: /セット1を削除$/,
  },
  en: {
    notFoundBody: "It was deleted, or the URL is wrong.",
    unavailable: "We couldn't reach the server, so this content couldn't be shown.",
    rowStats: "1 exercise · 1 working set",
    deleteTitle: /^Delete .+ set 1\?$/,
    undo: "(this can't be undone)",
    confirm: "Delete",
    setDelete: /^Delete .+ set 1$/,
  },
} as const;

const NOT_FOUND = [
  { path: (id: string) => `/workouts/exercises/${id}`, title: { ja: "種目が見つかりません", en: "Exercise not found" }, back: { ja: "種目カタログへ戻る", en: "Back to the exercise catalog" }, href: "/workouts/exercises" },
  { path: (id: string) => `/workouts/exercises/${id}/progress`, title: { ja: "種目が見つかりません", en: "Exercise not found" }, back: { ja: "種目カタログへ戻る", en: "Back to the exercise catalog" }, href: "/workouts/exercises" },
  { path: (id: string) => `/workouts/templates/${id}`, title: { ja: "テンプレートが見つかりません", en: "Template not found" }, back: { ja: "ワークアウトテンプレートへ戻る", en: "Back to workout templates" }, href: "/workouts/templates" },
  { path: (id: string) => `/workouts/sessions/${id}`, title: { ja: "セッションが見つかりません", en: "Session not found" }, back: { ja: "ワークアウトへ戻る", en: "Back to workouts" }, href: "/workouts" },
  { path: (id: string) => `/meals/foods/${id}`, title: { ja: "食品が見つかりません", en: "Food not found" }, back: { ja: "食品カタログへ戻る", en: "Back to the food catalog" }, href: "/meals/foods" },
  { path: (id: string) => `/meals/menus/${id}`, title: { ja: "メニューが見つかりません", en: "Menu not found" }, back: { ja: "カスタムメニューへ戻る", en: "Back to custom menus" }, href: "/meals/menus" },
] as const;

for (const locale of ["ja", "en"] as const) {
  for (const width of [390, 1280] as const) {
    test(`every detail screen says not found the same way, with a button back to its list (${locale}, ${width}px)`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 900 });
      await signIn(context);
      await setProfileLocale(page, locale);
      for (const screen of NOT_FOUND) {
        await page.goto(screen.path(randomUUID()));
        const heading = page.getByRole("heading", { level: 2, name: screen.title[locale], exact: true });
        await expect(heading, screen.href).toBeVisible();
        const state = page.locator(".ui-empty").filter({ has: heading });
        await expect(state.locator(".ui-empty__description")).toHaveText(COPY[locale].notFoundBody);
        await expect(state.locator(".ui-empty__description")).toBeVisible();
        const back = state.getByRole("link", { name: screen.back[locale], exact: true });
        await expect(back).toBeVisible();
        await expect(back).toHaveAttribute("href", screen.href);
        await expect(back).toHaveClass(/ui-button--secondary/);
      }
    });
  }

  test(`a failed read uses the shared unavailable body (${locale})`, async ({ page, context }) => {
    await signIn(context);
    await setProfileLocale(page, locale);
    await page.route("**/api/v1/workout-sessions?date=*", (route) => route.abort("internetdisconnected"));
    await page.goto("/workouts");
    const alert = page.getByRole("alert").filter({ hasText: COPY[locale].unavailable });
    await expect(alert).toBeVisible({ timeout: 20_000 });
    await expect(alert.locator(".ui-unavailable__description")).toHaveText(COPY[locale].unavailable);
  });

  test(`a one-set session counts in the singular, and deleting its set confirms with 「削除する」 and can't be undone (${locale})`, async ({ page, context }) => {
    await signIn(context);
    await setProfileLocale(page, locale);
    const exercises = await (await page.request.get("/api/v1/exercises")).json();
    const weighted = exercises.items.find((e: { recordMode: string }) => e.recordMode === "weighted");
    const session = await send(page, "post", "/api/v1/workout-sessions", {});
    const entry = await send(page, "post", `/api/v1/workout-sessions/${session.id}/exercises`, { exerciseId: weighted.id });
    await send(page, "post", `/api/v1/workout-sessions/${session.id}/exercises/${entry.id}/sets`, { weightKg: 60, reps: 8 });
    await send(page, "patch", `/api/v1/workout-sessions/${session.id}`, { version: session.version, status: "completed" });

    await page.goto("/workouts");
    const row = page.locator(".wk-day__list .ui-list-row").first();
    await expect(row).toBeVisible();
    await expect(row).toContainText(COPY[locale].rowStats);

    await page.goto(`/workouts/sessions/${session.id}`);
    await page.getByRole("button", { name: COPY[locale].setDelete }).click();
    const dialog = page.getByRole("dialog", { name: COPY[locale].deleteTitle });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(COPY[locale].undo);
    await expect(dialog.getByRole("button", { name: COPY[locale].confirm, exact: true })).toBeVisible();
  });
}
