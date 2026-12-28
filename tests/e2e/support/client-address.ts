import { randomBytes } from "node:crypto";

/**
 * The app limits refused sign-ins per client address (10 per 15 minutes,
 * src/server/auth/rate-limit.ts), and every browser of a run reaches the E2E
 * server from 127.0.0.1. Sharing that address, the suite's refused sign-ins
 * were exactly 10 on main, right at the limit: one more and the next refusal
 * under test was answered 429 instead (FIX-31). So each test names an address
 * of its own (tests/e2e/fixtures.ts sets it for every test): the main E2E
 * server trusts 127.0.0.1 as its proxy (tests/e2e/global-setup.ts, as
 * production trusts Caddy), so `X-Forwarded-For` names the client.
 */

/** A client address no other test uses (IPv6 documentation prefix, RFC 3849). */
export function uniqueClientAddress(): string {
  const hex = randomBytes(8).toString("hex");
  return `2001:db8::${hex.match(/.{4}/g)!.join(":")}`;
}
