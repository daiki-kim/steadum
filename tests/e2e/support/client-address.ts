import { randomBytes } from "node:crypto";

import type { Page } from "@playwright/test";

/**
 * The app limits refused sign-ins per client address (10 per 15 minutes,
 * src/server/auth/rate-limit.ts), and every browser of a run reaches the E2E
 * server from 127.0.0.1, so the suite's refused sign-ins share one budget. On
 * main they used all ten of it, and one more refused attempt is answered 429
 * instead of the refusal under test (FIX-31). A test that needs the server's
 * own refusal comes from an address of its own instead: the main E2E server
 * trusts 127.0.0.1 as its proxy (tests/e2e/global-setup.ts, as production
 * trusts Caddy), so `X-Forwarded-For` names the client.
 */

/** A client address no other test uses (IPv6 documentation prefix, RFC 3849). */
export function uniqueClientAddress(): string {
  const hex = randomBytes(8).toString("hex");
  return `2001:db8::${hex.match(/.{4}/g)!.join(":")}`;
}

/** Every request of `page` (routed ones included) comes from its own client address, which this returns. */
export async function ownClientAddress(page: Page): Promise<string> {
  const address = uniqueClientAddress();
  await page.setExtraHTTPHeaders({ "x-forwarded-for": address });
  return address;
}
