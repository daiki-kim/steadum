import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { dayText } from "../support/day-text";
import { signIn } from "../support/login";

/**
 * Spec 3.3-6 on the workout day screen (`/workouts/<date>`): reloading, back
 * and forward keep the day the URL names, with that day's sessions, and
 * never fall back to today. Two past days each hold a completed session (not
 * today, lessons), so a screen showing the wrong day shows the wrong session.
 */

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

async function benchId(page: Page): Promise<string> {
  const catalog = await (await page.request.get("/api/v1/exercises")).json();
  return catalog.items.find((e: { name: string }) => e.name === "Barbell Bench Press").id;
}

/** A completed session named `name` at 12:00 Tokyo on `date`, with one working set. */
async function recordSession(page: Page, date: string, name: string) {
  const session = await send(page, "post", API, { name });
  const entry = await send(page, "post", `${API}/${session.id}/exercises`, {
    exerciseId: await benchId(page),
  });
  await send(page, "post", `${API}/${session.id}/exercises/${entry.id}/sets`, {
    weightKg: 60,
    reps: 5,
  });
  const start = new Date(`${date}T03:00:00Z`);
  await send(page, "patch", `${API}/${session.id}`, {
    version: session.version,
    status: "completed",
    startedAt: start.toISOString(),
    endedAt: new Date(start.getTime() + 60 * 60_000).toISOString(),
  });
}

const dayNav = (page: Page) => page.getByRole("navigation", { name: "日付の移動" });
const sessions = (page: Page) => page.getByRole("list", { name: "この日のセッション" });

/** The screen shows `date` (in its day navigation, not as today) and only `name`'s session. */
async function showsDay(page: Page, date: string, name: string) {
  await expect(page).toHaveURL(new RegExp(`/workouts/${date}$`));
  await expect(dayNav(page).locator("time")).toBeVisible();
  await expect(dayNav(page).locator("time")).toHaveText(dayText(date));
  await expect(dayNav(page).locator("time")).toHaveAttribute("datetime", date);
  await expect(sessions(page).getByRole("link")).toHaveCount(1);
  await expect(sessions(page).getByRole("link")).toContainText(name);
  await expect(sessions(page).getByRole("link")).toBeVisible();
  await expect(dayNav(page).getByText("今日", { exact: true })).toHaveCount(0);
}

test("/workouts/<date>: previous/next change the URL; reload, back and forward keep the day and its session", async ({ page }) => {
  await signIn(page.context());
  const today = (await (await page.request.get("/api/v1/contributions")).json()).today as string;
  const dayA = shift(today, -3);
  const dayB = shift(today, -4);
  await recordSession(page, dayA, "脚の日");
  await recordSession(page, dayB, "背中の日");

  await page.goto(`/workouts/${dayA}`);
  await showsDay(page, dayA, "脚の日");
  await page.reload();
  await showsDay(page, dayA, "脚の日");

  await dayNav(page)
    .getByRole("link", { name: /前の日/ })
    .click();
  await showsDay(page, dayB, "背中の日");
  await page.reload();
  await showsDay(page, dayB, "背中の日");

  await page.goBack();
  await showsDay(page, dayA, "脚の日");
  await page.goForward();
  await showsDay(page, dayB, "背中の日");

  // Opening the session and coming back returns to its day, not to today.
  await sessions(page).getByRole("link").click();
  await expect(page).toHaveURL(/\/workouts\/sessions\/[0-9a-f-]{36}$/);
  await page.goBack();
  await showsDay(page, dayB, "背中の日");

  await dayNav(page)
    .getByRole("link", { name: /次の日/ })
    .click();
  await showsDay(page, dayA, "脚の日");
  await page.goBack();
  await showsDay(page, dayB, "背中の日");
  await page.goBack();
  await showsDay(page, dayA, "脚の日");
});
