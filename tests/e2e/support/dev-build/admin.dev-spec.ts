import { expect, test } from "../../fixtures";
import { signIn } from "../login";

/**
 * INV-3 in the development build, where React StrictMode runs effects twice:
 * the create dialog opens once, issues one invite, shows its link and closes;
 * the revoke confirmation opens, closes and the revoke lands once.
 */

test("the admin screen's dialogs issue and revoke one invite each under StrictMode", async ({ page, context }) => {
  await signIn(context);
  const posts: string[] = [];
  const deletes: string[] = [];
  page.on("request", (request) => {
    if (!new URL(request.url()).pathname.startsWith("/api/v1/admin/invites")) return;
    if (request.method() === "POST") posts.push(request.url());
    if (request.method() === "DELETE") deletes.push(request.url());
  });
  await page.goto("/admin/invites");
  await page.getByRole("button", { name: "招待リンクを発行" }).first().click();
  const dialog = page.getByRole("dialog", { name: "招待リンクを発行" });
  await dialog.getByRole("button", { name: "発行する" }).click();
  const shown = page.getByRole("dialog", { name: "招待リンクを発行しました" });
  await expect(shown.getByLabel("招待リンク", { exact: true })).toHaveValue(/\/invite#[A-Za-z0-9_-]{43}$/);
  await shown.getByRole("button", { name: "完了" }).click();
  await expect(page.locator("dialog")).toHaveCount(0);
  expect(posts).toHaveLength(1);

  const row = page.locator("#main [data-invite-id]").first();
  await row.getByRole("button", { name: /取り消す/ }).click();
  const confirm = page.getByRole("dialog", { name: "招待リンクを取り消しますか" });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "取り消す" }).click();
  await expect(row.locator(".ui-badge")).toHaveText("取り消し済み");
  await expect(page.locator("dialog")).toHaveCount(0);
  expect(deletes).toHaveLength(1);
});
