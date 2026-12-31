import { expect, test } from "../../fixtures";
import { signUp } from "../login";

/**
 * ONB-2 and ONB-4 in the development build, where React StrictMode runs effects twice: the time-zone step
 * saves the browser's time zone once, focus follows the step headings, ending the intro sends one request, the
 * last step's start is taken by Today once (one session), and a dismissed hint is sent once and stays gone.
 */

test.use({ timezoneId: "America/New_York" });

const NB = String.fromCharCode(160);
const STEPS = [`セットは、その場で 1${NB}行ずつ`, "食べたものは、今日の合計に", `1${NB}日の区切りを確認`, `記録した日が、1${NB}マスずつ埋まる`];

test("the intro, its time zone suggestion and a hint each act once under StrictMode", async ({ page, context }) => {
  await signUp(context);
  const sent: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== "GET" && (path.startsWith("/api/v1/onboarding/") || path === "/api/v1/profile")) sent.push(`${request.method()} ${path}`);
  });
  await page.goto("/today");
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveText("セットも食事も、数秒で記録");
  await page.getByRole("button", { name: "はじめる", exact: true }).click();
  for (const [index, title] of STEPS.entries()) {
    if (index > 0) await page.getByRole("button", { name: "次へ", exact: true }).click();
    await expect(heading).toHaveText(title);
    await expect(heading).toBeFocused();
    // The time-zone step saves the browser's zone once its profile has loaded (a cold dev server compiles the
    // profile route first), so the step is left only once the saved zone shows.
    if (index === 2) await expect(page.locator(".onb-tz__value")).toHaveText("America/New_York");
  }
  await expect.poll(() => sent.filter((entry) => entry === "PATCH /api/v1/profile")).toHaveLength(1);
  await page.getByRole("button", { name: "あとで記録する", exact: true }).click();
  // Today's hint is the 最初の記録 card (ONB-7); a note hint is dismissed on the meals screen.
  await expect(page.locator("#main").getByRole("region", { name: "最初の記録" })).toBeVisible();
  await expect(page.locator("#main")).toBeFocused();
  await page.locator('a[href="/meals"]:visible').first().click();
  await expect(page).toHaveURL(/\/meals$/);
  const hint = page.locator("#main").getByRole("note", { name: "ヒント" });
  await expect(hint).toBeVisible();
  // Its answer is awaited, so the reload below reads the stored dismissal (not a send cut off by the reload).
  await Promise.all([page.waitForResponse((response) => response.url().endsWith("/api/v1/onboarding/hints")), page.getByRole("button", { name: "ヒントを閉じる" }).click()]);
  await expect(hint).toHaveCount(0);
  await expect.poll(() => sent.filter((entry) => entry === "POST /api/v1/onboarding/hints")).toHaveLength(1);
  expect(sent.filter((entry) => entry === "PATCH /api/v1/profile")).toHaveLength(1);
  expect(sent.filter((entry) => entry === "POST /api/v1/onboarding/intro")).toHaveLength(1);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(hint).toHaveCount(0);
});

test("the last step's Start an empty session starts one session under StrictMode", async ({ page, context }) => {
  await signUp(context);
  const starts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/workout-sessions") starts.push(request.url());
  });
  await page.goto("/today");
  const heading = page.getByRole("heading", { level: 1 });
  await page.getByRole("button", { name: "はじめる", exact: true }).click();
  for (const [index, title] of STEPS.entries()) {
    if (index > 0) await page.getByRole("button", { name: "次へ", exact: true }).click();
    await expect(heading).toHaveText(title);
  }
  await page.getByRole("button", { name: "空のセッションを開始", exact: true }).click();
  await expect(page).toHaveURL(/\/workouts\/sessions\/[^/]+$/);
  await page.waitForLoadState("networkidle");
  expect(starts).toHaveLength(1);
});
