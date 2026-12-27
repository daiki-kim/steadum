import { randomUUID } from "node:crypto";

import type { BrowserContext } from "@playwright/test";
import postgres from "postgres";

import { DEV_SESSION_COOKIE, hashSessionTokenWith, newSessionToken, SESSION_COOKIE } from "../../../src/server/auth/session-token";
import { E2E_ALLOWED_EMAIL, E2E_SESSION_SECRET } from "../global-setup";

/**
 * Signs a browser context in for E2E tests of signed-in screens.
 *
 * The E2E server is the production build, where development login does not
 * exist (it answers 404) and a real Google token cannot be obtained, so this
 * mints the session the way the login route does: a user + profile row and an
 * `auth_sessions` row holding the keyed hash of a random token, whose value is
 * set as the session cookie. Every call creates its own user. The default email
 * is the one the E2E server allow-lists (sessions of other addresses are
 * rejected on every request); users may share an email, they are told apart by id.
 */

let sql: postgres.Sql | undefined;

function db(): postgres.Sql {
  const url = process.env.E2E_DATABASE_URL;
  if (!url) throw new Error("E2E_DATABASE_URL is not set; global-setup did not run");
  sql ??= postgres(url, { max: 2, onnotice: () => undefined });
  return sql;
}

export type SignedInUser = { userId: string; email: string; token: string };

/**
 * The session cookie as the server under test sets it (SEC-6): the production
 * build's `__Host-steadum_session` (Secure; Chromium keeps and sends it over
 * http://127.0.0.1, a secure context), or the development server's plain
 * `steadum_session` (tests/e2e/support/dev-build sets `E2E_SERVER_MODE`).
 * Given by domain and path, not by URL: Playwright refuses a Secure cookie
 * for an http:// URL.
 */
export function sessionCookieFor(token: string, url: string = process.env.E2E_BASE_URL!) {
  const development = process.env.E2E_SERVER_MODE === "development";
  return {
    name: development ? DEV_SESSION_COOKIE : SESSION_COOKIE,
    value: token,
    domain: new URL(url).hostname,
    path: "/",
    httpOnly: true,
    secure: !development,
    sameSite: "Lax" as const,
  };
}

export async function signIn(context: BrowserContext, options: { email?: string } = {}): Promise<SignedInUser> {
  const baseURL = process.env.E2E_BASE_URL;
  if (!baseURL) throw new Error("E2E_BASE_URL is not set; global-setup did not run");
  const email = options.email ?? E2E_ALLOWED_EMAIL;
  const [user] = await db()<{ id: string }[]>`
    INSERT INTO users (google_sub) VALUES (${`e2e:${randomUUID()}`}) RETURNING id`;
  await db()`INSERT INTO profiles (owner_id) VALUES (${user!.id}) ON CONFLICT DO NOTHING`;
  const token = await addSession(context, user!.id, email);
  return { userId: user!.id, email, token };
}

/**
 * Signs a browser context in as a brand-new account, as the first sign-up
 * leaves it (`findOrCreateUser`, pinned by tests/integration/onboarding): the
 * user, the default profile and the first-run onboarding state (ONB-2), with
 * the intro pending and every area hint to show. `signIn` users have no
 * onboarding row, like accounts made before onboarding existed. With
 * `introSkipped`, the intro is already over and only the hints remain.
 */
export async function signUp(context: BrowserContext, options: { locale?: "ja" | "en"; introSkipped?: boolean } = {}): Promise<SignedInUser> {
  const me = await signIn(context);
  await db()`INSERT INTO onboarding_states (owner_id, intro) VALUES (${me.userId}, ${options.introSkipped ? "skipped" : "pending"})`;
  if (options.locale) await db()`UPDATE profiles SET locale = ${options.locale} WHERE owner_id = ${me.userId}`;
  return me;
}

/** Signs `context` in again as an existing user, with a new session (a fresh login). */
export async function signInAgain(context: BrowserContext, userId: string, email: string = E2E_ALLOWED_EMAIL): Promise<string> {
  return addSession(context, userId, email);
}

/** A session as a sign-in writes it: the address is kept on the session only (SEC-7). */
async function addSession(context: BrowserContext, userId: string, email: string): Promise<string> {
  const baseURL = process.env.E2E_BASE_URL!;
  const token = newSessionToken();
  await db()`
    INSERT INTO auth_sessions (owner_id, token_hash, expires_at, email)
    VALUES (${userId}, ${hashSessionTokenWith(E2E_SESSION_SECRET, token)}, now() + interval '1 day', ${email})`;
  await context.addCookies([sessionCookieFor(token, baseURL)]);
  return token;
}

/** Puts `userId` on the database allowlist (INV-2), as a used invite does. */
export async function allowlist(userId: string, email: string): Promise<void> {
  await db()`INSERT INTO allowed_accounts (owner_id, email) VALUES (${userId}, ${email.toLowerCase()}) ON CONFLICT DO NOTHING`;
}

/** Makes every session of `userId` expired, as if it had timed out. */
export async function expireSessions(userId: string): Promise<void> {
  await db()`UPDATE auth_sessions SET expires_at = now() - interval '1 second' WHERE owner_id = ${userId}`;
}

export async function sessionCount(userId: string): Promise<number> {
  const [row] = await db()<{ n: number }[]>`SELECT count(*)::int AS n FROM auth_sessions WHERE owner_id = ${userId}`;
  return row!.n;
}
