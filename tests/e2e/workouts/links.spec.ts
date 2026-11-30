import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * The workout screens linked together (B-016, spec 6.6, 6.7): `/workouts`
 * offers starting or resuming next to the history, and a point of the
 * exercise progress or a date of the history opens that day
 * (`/workouts/<date>`), where its session opens with its sets. Production
 * build, a real session, Asia/Tokyo; the records are dated into the past.
 */

const API = "/api/v1/workout-sessions";
const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

async function send(page: Page, method: "post" | "patch", path: string, data: unknown) {
  const response = await page.request[method](path, { headers: headers(), data });
  expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return response.json();
}

async function today(page: Page): Promise<string> {
  return (await (await page.request.get("/api/v1/contributions")).json()).today;
}

const shift = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

async function benchId(page: Page): Promise<string> {
  const catalog = await (await page.request.get("/api/v1/exercises")).json();
  return catalog.items.find((e: { name: string }) => e.name === "Barbell Bench Press").id;
}

/** A completed session named `name` on local date `date` (12:00 in Tokyo) with one working set. */
async function recordSession(page: Page, date: string, exerciseId: string, name: string, weightKg: number) {
  const session = await send(page, "post", API, { name });
  const entry = await send(page, "post", `${API}/${session.id}/exercises`, { exerciseId });
  await send(page, "post", `${API}/${session.id}/exercises/${entry.id}/sets`, { weightKg, reps: 5 });
  const start = new Date(`${date}T03:00:00Z`);
  await send(page, "patch", `${API}/${session.id}`, {
    version: session.version,
    status: "completed",
    startedAt: start.toISOString(),
    endedAt: new Date(start.getTime() + 60 * 60_000).toISOString(),
  });
  return session.id as string;
}

/** On `/workouts/<date>`: its session is listed, and opening it shows the recorded set. */
async function opensSession(page: Page, date: string, id: string, name: string, weight: string) {
  await expect(page).toHaveURL(`/workouts/${date}`);
  const list = page.getByRole("list", { name: "この日のセッション" });
  await expect(list.getByRole("link")).toHaveCount(1);
  await list.getByRole("link", { name: new RegExp(name) }).click();
  await expect(page).toHaveURL(`/workouts/sessions/${id}`);
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByLabel("Barbell Bench Press セット1の重量")).toHaveValue(weight);
}

test.describe("between the workout screens (spec 6.6, 6.7)", () => {
  test("/workouts offers starting and resuming next to the history; a history date and a progress point each open that day's session", async ({ page }) => {
    await signIn(page.context());
    const day = await today(page);
    const bench = await benchId(page);
    const dayA = shift(day, -6);
    const dayB = shift(day, -2);
    const sessionA = await recordSession(page, dayA, bench, "胸の日A", 80);
    const sessionB = await recordSession(page, dayB, bench, "胸の日B", 85);

    // Today: starting, and the history, on the same screen.
    await page.goto("/workouts");
    await expect(page.getByRole("button", { name: "空のセッションを開始" })).toBeVisible();
    await expect(page.getByRole("region", { name: "セッションを開始" })).toBeVisible();
    await expect(page.getByRole("link", { name: "履歴", exact: true })).toHaveAttribute("href", "/workouts/history");

    // With a session in progress: resuming, and the history, still side by side.
    const active = await send(page, "post", API, { name: "進行中" });
    await page.reload();
    await expect(page.getByRole("link", { name: "セッションを再開" })).toHaveAttribute("href", `/workouts/sessions/${active.id}`);
    await page.getByRole("link", { name: "履歴", exact: true }).click();
    await expect(page).toHaveURL("/workouts/history");

    // A history date opens that day, and its session.
    const items = page.locator("li[data-session-id]");
    await expect(items).toHaveCount(2);
    await items.filter({ hasText: "胸の日A" }).getByRole("link", { name: /の記録を開く$/ }).click();
    await opensSession(page, dayA, sessionA, "胸の日A", "80");

    // A point of the exercise progress opens that day, and its session.
    await page.goto(`/workouts/exercises/${bench}/progress`);
    const dot = page.getByTestId("progress-chart").locator(`a[data-date="${dayB}"]`);
    await expect(dot).toHaveAttribute("data-value", "425");
    await dot.click();
    await opensSession(page, dayB, sessionB, "胸の日B", "85");
  });
});
