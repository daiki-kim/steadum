import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";
import postgres from "postgres";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * Spec 3.2-7 on the workout consistency map: changing the time zone in Settings keeps
 * the session's stored start time and moves its cell to the date that
 * instant has in the new zone. The session starts at 00:30 Tokyo three days
 * ago, which is still the day before in Pacific/Pago_Pago (UTC-11).
 */

let sql: postgres.Sql;

test.beforeAll(() => {
  sql = postgres(process.env.E2E_DATABASE_URL!, { max: 2, onnotice: () => {} });
});

test.afterAll(async () => {
  await sql.end();
});

const API = "/api/v1/workout-sessions";
const headers = () => ({
  origin: process.env.E2E_BASE_URL!,
  "Idempotency-Key": randomUUID(),
});

async function send(page: Page, method: "post" | "patch", path: string, data: unknown) {
  const response = await page.request[method](path, {
    headers: headers(),
    data,
  });
  expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return response.json();
}

const shift = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const cell = (page: Page, date: string) => page.getByTestId("heatmap-workouts").locator(`a[data-date="${date}"]`);

async function startedAt(id: string): Promise<string> {
  const [row] = await sql<{ started_at: Date }[]>`SELECT started_at FROM workout_sessions WHERE id = ${id}`;
  return row!.started_at.toISOString();
}

test("changing the time zone in 設定 moves a session's map cell to its date in the new zone, and leaves the stored time alone", async ({ page }) => {
  await signIn(page.context());
  const today = (await (await page.request.get("/api/v1/contributions")).json()).today as string;
  const day = shift(today, -3);
  const before = shift(day, -1);

  const catalog = await (await page.request.get("/api/v1/exercises")).json();
  const bench = catalog.items.find((e: { name: string }) => e.name === "Barbell Bench Press").id;
  const session = await send(page, "post", API, {});
  const entry = await send(page, "post", `${API}/${session.id}/exercises`, {
    exerciseId: bench,
  });
  for (let i = 0; i < 3; i++) await send(page, "post", `${API}/${session.id}/exercises/${entry.id}/sets`, { weightKg: 60, reps: 8 });
  // 00:30 in Tokyo on `day` = 15:30 UTC the day before = 04:30 the day before in Pago Pago.
  const start = new Date(`${day}T00:30:00+09:00`);
  await send(page, "patch", `${API}/${session.id}`, {
    version: session.version,
    status: "completed",
    startedAt: start.toISOString(),
    endedAt: new Date(start.getTime() + 45 * 60_000).toISOString(),
  });
  expect(await startedAt(session.id)).toBe(start.toISOString());

  await page.goto("/progress");
  await expect(cell(page, day)).toHaveAccessibleName(/本番セット\s3\s件$/);
  await expect(cell(page, day)).not.toHaveAttribute("data-level", "0");
  await expect(cell(page, before)).toHaveAttribute("data-level", "0");

  await page.goto("/settings/locale");
  const select = page.getByLabel("タイムゾーン", { exact: true });
  await page.getByLabel("タイムゾーンを検索").fill("pago");
  await select.focus();
  await select.selectOption("Pacific/Pago_Pago");
  await select.blur();
  await expect(page.locator(".settings-field").filter({ has: select }).locator(".ui-save-status")).toHaveAttribute("data-state", "saved");

  await page.goto("/progress");
  await expect(cell(page, before)).toBeVisible();
  await expect(cell(page, before)).toHaveAccessibleName(/本番セット\s3\s件$/);
  await expect(cell(page, before)).not.toHaveAttribute("data-level", "0");
  await expect(cell(page, day)).toHaveAttribute("data-level", "0");
  await expect(cell(page, day)).toHaveAccessibleName(/記録なし$/);
  // The cell opens the session's new date.
  await cell(page, before).click();
  await expect(page).toHaveURL(`/workouts/${before}`);
  await expect(page.getByRole("list", { name: "この日のセッション" }).getByRole("link")).toHaveCount(1);
  // The record's time itself did not change.
  expect(await startedAt(session.id)).toBe(start.toISOString());
});
