import type { Page } from "@playwright/test";

/** Fixed admin lists (INV-3) for layout checks and visual snapshots: every invite state, and an address long enough to wrap. */
export const LONG = "a.very.long.address.of.someone.invited-to-steadum@example-mail-provider.invalid";
const DAY = "2026-06-15T10:00:00.000Z";
const LATER = "2026-06-22T10:00:00.000Z";
export const invite = (id: number, email: string | null, status: string) => ({
  id: `00000000-0000-4000-8000-00000000000${id}`,
  email,
  status,
  createdAt: DAY,
  expiresAt: LATER,
  usedAt: status === "used" ? DAY : null,
  revokedAt: status === "revoked" ? DAY : null,
  version: 1,
});

export async function fixLists(page: Page) {
  await page.route("**/api/v1/admin/invites", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { invites: [invite(1, LONG, "active"), invite(2, null, "active"), invite(3, "used@example.invalid", "used"), invite(4, null, "expired"), invite(5, "x@example.invalid", "revoked")] } })
      : route.fallback(),
  );
  await page.route("**/api/v1/admin/allowlist", (route) => route.fulfill({ json: { accounts: [{ email: LONG, createdAt: DAY }, { email: "owner@steadum.invalid", createdAt: DAY }] } }));
}

