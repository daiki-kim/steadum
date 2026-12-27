import { expect, test } from "../../fixtures";
import { signUp } from "../login";

/**
 * ONB-2 in the development build, where React StrictMode runs effects twice:
 * the profile step saves the browser's time zone once, focus follows the step
 * headings, ending the intro sends one request, and a dismissed hint is sent
 * once and stays gone.
 */

test.use({ timezoneId: "America/New_York" });

test("the intro, its time zone suggestion and a hint each act once under StrictMode", async ({ page, context }) => {
  await signUp(context);
  const sent: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== "GET" && (path.startsWith("/api/v1/onboarding/") || path === "/api/v1/profile")) sent.push(`${request.method()} ${path}`);
  });
  await page.goto("/today");
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveText("Steadum へようこそ");
  await page.getByRole("button", { name: "はじめる", exact: true }).click();
  await expect(heading).toHaveText("プロフィール");
  await expect(heading).toBeFocused();
  await expect(page.locator("#settings-time-zone")).toHaveValue("America/New_York");
  await expect(page.locator(".settings-field").filter({ has: page.locator("#settings-time-zone") }).locator(".ui-save-status")).toHaveAttribute("data-state", "saved");
  for (const title of ["今日", "ワークアウトと食事", "進捗"]) {
    await page.getByRole("button", { name: "次へ", exact: true }).click();
    await expect(heading).toHaveText(title);
    await expect(heading).toBeFocused();
  }
  await page.getByRole("button", { name: "完了", exact: true }).click();
  const hint = page.locator("#main").getByRole("note", { name: "ヒント" });
  await expect(hint).toBeVisible();
  await expect(page.locator("#main")).toBeFocused();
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
