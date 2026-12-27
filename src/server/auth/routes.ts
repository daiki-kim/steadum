import "server-only";

import { eq } from "drizzle-orm";
import { z } from "zod";

import { authSessions, users } from "@/server/db/schema";
import { defineRoute, HttpError, internalError, notFound, ok, safeError, unauthenticated, type NextRouteHandler, type Transaction } from "@/server/http";

import { isAdminEmail, isEnvironmentEmail, isOnAllowlist, recordAllowedAccount, redeemInvite } from "./access";
import { clientIpOf } from "./client-ip";
import { adminEmail, allowedEmails, devLoginEnabled, googleClientId } from "./config";
import {
  clearInviteCookie,
  clearLoginCookie,
  clearSessionCookie,
  inviteCookie,
  loginCookie,
  readInviteCookie,
  readLoginCookie,
  readSessionCookie,
  sessionCookie,
} from "./cookie";
import { assertSameOrigin } from "./csrf";
import { InvalidIdTokenError, JwksUnavailableError, remoteJwks, verifyGoogleIdToken, type GoogleIdentity } from "./google";
import { INVITE_COOKIE_MAX_AGE_SECONDS, isInviteTokenShape } from "./invite-token";
import { isLoginCookieValue, issueLoginNonce, LOGIN_COOKIE_MAX_AGE_SECONDS, LOGIN_NONCE_TTL_SECONDS, newLoginCookieValue, verifyLoginNonce } from "./login-nonce";
import { inviteLimiter, loginLimiter, reauthLimiter, type RateLimiter } from "./rate-limit";
import { issueReauthToken } from "./reauth";
import { isFreshSignIn, issueReauthNonce, REAUTH_NONCE_TTL_SECONDS, verifyReauthNonce } from "./reauth-nonce";
import { sessionAuth } from "./resolver";
import { createSession, deleteSessionByToken, sessionFromRequest } from "./session";
import { findOrCreateUser } from "./users";

/**
 * Route handlers for `/api/v1/auth/*`, built by factories so integration
 * tests can pass a verifier over a local JWKS. `src/app/api/v1/auth/<name>/route.ts`
 * exports them with the production defaults.
 */

export type Verify = (credential: string) => Promise<GoogleIdentity>;

const googleJwks = remoteJwks();

/** Google ID tokens for this deployment's client id. */
export const verifyWithGoogle: Verify = (credential) => {
  const audience = googleClientId();
  if (!audience) {
    console.error("[auth] GOOGLE_CLIENT_ID is not set; Google sign-in is rejected");
    return Promise.reject(new InvalidIdTokenError("GOOGLE_CLIENT_ID is not set"));
  }
  return verifyGoogleIdToken(credential, { jwks: googleJwks, audience });
};

/** The one rejection for every sign-in failure: the reason is never told apart (spec 2.3). */
export const accessDenied = () => new HttpError(403, "access_denied", "Sign-in was not accepted.");

const authUnavailable = () =>
  new HttpError(503, "auth_unavailable", "Sign-in is temporarily unavailable. Please try again.");

const rateLimited = () => new HttpError(429, "rate_limited", "Too many sign-in attempts. Please wait and try again.");

const credentialBody = z.object({ credential: z.string().max(16_384) });

/** Verifies the credential; any token problem becomes the common rejection. */
async function identify(verify: Verify, credential: string): Promise<GoogleIdentity | null> {
  try {
    return await verify(credential);
  } catch (error) {
    if (error instanceof JwksUnavailableError) {
      console.error("[auth] Google JWKS unavailable", safeError(error.cause));
      throw authUnavailable();
    }
    if (error instanceof InvalidIdTokenError) {
      // A fixed phrase from google.ts ("malformed", "unknown kid"), never token data.
      const { reason } = error;
      console.warn(`[auth] sign-in rejected: ${reason}`);
      return null;
    }
    throw error;
  }
}

/**
 * Starts a session for `user`. The session the request's cookie names (an
 * earlier sign-in on this browser, or one someone planted) is deleted first,
 * whoever it belongs to: a browser holds one session at a time (SEC-6).
 * The login cookie is cleared, so the next login starts with a new one, and
 * so is the invite cookie when the browser holds one (used or not, it has
 * done its job).
 */
async function startSession(tx: Transaction, request: Request, user: { id: string }, email: string) {
  const cookies = request.headers.get("cookie");
  const previous = readSessionCookie(cookies);
  if (previous) await deleteSessionByToken(tx, previous);
  const session = await createSession(tx, user.id, email);
  const setCookies = [sessionCookie(session.token, session.expiresAt), clearLoginCookie()];
  if (readInviteCookie(cookies) !== undefined) setCookies.push(clearInviteCookie());
  return ok({ user: { id: user.id, email } }, { "Set-Cookie": setCookies });
}

/**
 * The account a verified sign-in may use, or `null` (spec 2.3, 4.1, 4.4):
 *
 * 1. The admin's address or one in `STEADUM_ALLOWED_EMAILS`: found or created,
 *    and recorded on the allowlist (the environment is its initial registration).
 * 2. An existing account on the allowlist. An invite the browser carries is
 *    left unused.
 * 3. Otherwise the browser's invite, if any: the account is found or created
 *    and the invite used for it in one statement (access.ts), then recorded on
 *    the allowlist. Failed redemptions are limited per client; a client over
 *    the limit is told 429 before the invite is looked at.
 *
 * Refusals return `null` and roll the transaction back with the common
 * rejection, so an account created for a failed invite does not remain.
 */
async function admit(
  tx: Transaction,
  request: Request,
  identity: GoogleIdentity,
  limits: { invites: RateLimiter; client: string },
): Promise<{ id: string } | null> {
  if (isEnvironmentEmail(identity.email)) {
    const user = await findOrCreateUser(tx, identity);
    await recordAllowedAccount(tx, user.id, identity.email);
    return user;
  }
  const [existing] = await tx.select({ id: users.id }).from(users).where(eq(users.googleSub, identity.sub));
  if (existing && (await isOnAllowlist(tx, existing.id))) return findOrCreateUser(tx, identity);

  const invite = readInviteCookie(request.headers.get("cookie"));
  if (invite === undefined) return null;
  if (limits.invites.isBlocked(limits.client)) throw rateLimited();
  const user = await findOrCreateUser(tx, identity);
  if (!(await redeemInvite(tx, invite, { userId: user.id, email: identity.email }))) {
    limits.invites.recordFailure(limits.client);
    return null;
  }
  limits.invites.reset(limits.client);
  await recordAllowedAccount(tx, user.id, identity.email);
  return user;
}

/** Statuses of a login request refused before its token was looked at: unreadable, too large, not JSON, the wrong shape. */
const MALFORMED_STATUSES = new Set([400, 413, 415, 422]);

/** The 429 for a client over the limit, answered without reading the body or opening a transaction. */
const rateLimitedResponse = () => Response.json(rateLimited().toBody(), { status: 429, headers: { "Cache-Control": "no-store" } });

type Clock = () => number;

/**
 * POST /api/v1/auth/login `{ credential }` (a Google ID token) → session cookie.
 *
 * The token must carry a nonce issued for this browser's login cookie
 * (login-nonce.ts). A client over the failure limit is refused before its
 * body is read, and a body the route cannot use counts as a failure like a
 * refused token, so it cannot be sent without limit either.
 */
export function loginRoute(deps: { verify?: Verify; limiter?: RateLimiter; inviteLimiter?: RateLimiter; now?: Clock } = {}): NextRouteHandler {
  const verify = deps.verify ?? verifyWithGoogle;
  const limiter = deps.limiter ?? loginLimiter;
  const invites = deps.inviteLimiter ?? inviteLimiter;
  const clock = deps.now ?? Date.now;
  const route = defineRoute({
    auth: "public",
    body: credentialBody,
    handler: async ({ request, body, tx }) => {
      // src/proxy.ts checks too; repeated here so the route is safe on its own.
      assertSameOrigin(request);
      const client = clientIpOf(request) ?? "unknown";
      if (limiter.isBlocked(client)) throw rateLimited();

      const identity = await identify(verify, body.credential);
      const reason = !identity
        ? "token"
        : !verifyLoginNonce(identity.nonce, { cookie: readLoginCookie(request.headers.get("cookie")), now: clock() })
          ? "nonce"
          : null;
      const user = identity && reason === null ? await admit(tx, request, identity, { invites, client }) : null;
      if (!identity || !user) {
        if (identity) console.warn(`[auth] sign-in rejected: ${reason ?? "not on the allowlist and no usable invite"}`);
        limiter.recordFailure(client);
        throw accessDenied();
      }
      limiter.reset(client);
      return startSession(tx, request, user, identity.email);
    },
  });
  return async (request, context) => {
    const client = clientIpOf(request) ?? "unknown";
    if (limiter.isBlocked(client)) return rateLimitedResponse();
    const response = await route(request, context);
    if (MALFORMED_STATUSES.has(response.status)) limiter.recordFailure(client);
    return response;
  };
}

/** The largest body `POST /api/v1/auth/invite` reads: `{ "token": "<43 characters>" }` with room to spare. */
const INVITE_BODY_MAX_BYTES = 1024;

/**
 * POST /api/v1/auth/invite `{ token }` → 204: the /invite page hands over the
 * token from the link's fragment (INV-2), and it is kept in the httpOnly
 * invite cookie until the next Google sign-in uses it. The token is not
 * looked up here, so the answer is the same for every token (one without
 * the token's shape only sets no cookie). No database, like the login nonce;
 * the same JSON error shape, `no-store` and Origin check.
 */
export const inviteCookieRoute: NextRouteHandler = async (request) => {
  const json = (status: number, body: unknown) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
  try {
    assertSameOrigin(request);
    const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (type !== "application/json") throw new HttpError(415, "unsupported_media_type", "The request body must be sent as application/json.");
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > INVITE_BODY_MAX_BYTES) throw new HttpError(413, "payload_too_large", "The request body is too large.");
    const text = await request.text();
    if (text.length > INVITE_BODY_MAX_BYTES) throw new HttpError(413, "payload_too_large", "The request body is too large.");
    let token: unknown;
    try {
      token = (JSON.parse(text) as { token?: unknown } | null)?.token;
    } catch {
      throw new HttpError(400, "invalid_json", "The request body is not valid JSON.");
    }
    const headers = new Headers({ "Cache-Control": "no-store" });
    if (isInviteTokenShape(token)) headers.append("Set-Cookie", inviteCookie(token, INVITE_COOKIE_MAX_AGE_SECONDS));
    return new Response(null, { status: 204, headers });
  } catch (error) {
    if (error instanceof HttpError) return json(error.status, error.toBody());
    console.error("[auth] invite cookie failed", safeError(error));
    const internal = internalError();
    return json(internal.status, internal.toBody());
  }
};

/**
 * POST /api/v1/auth/login-nonce → `{ nonce, expiresInSeconds }`: the value the
 * login page passes to Google's sign-in (login-nonce.ts), bound to this
 * browser's login cookie, which is set here when it is missing.
 *
 * Not a `defineRoute` route: it needs no database, so the login page still
 * gets its Google button while the database is down (signing in then reports
 * the outage, as before). Same JSON error shape, `no-store` and Origin check.
 */
export function loginNonceRoute(deps: { now?: Clock } = {}): NextRouteHandler {
  const now = deps.now ?? Date.now;
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
  return async (request) => {
    try {
      assertSameOrigin(request);
      const existing = readLoginCookie(request.headers.get("cookie"));
      const cookie = isLoginCookieValue(existing) ? existing : newLoginCookieValue();
      const { nonce } = issueLoginNonce({ cookie, now: now() });
      // `expiresInSeconds` lets the browser time the nonce without trusting its own clock.
      return json(200, { nonce, expiresInSeconds: LOGIN_NONCE_TTL_SECONDS }, { "Set-Cookie": loginCookie(cookie, LOGIN_COOKIE_MAX_AGE_SECONDS) });
    } catch (error) {
      if (error instanceof HttpError) return json(error.status, error.toBody());
      console.error("[auth] login nonce failed", safeError(error));
      const internal = internalError();
      return json(internal.status, internal.toBody());
    }
  };
}

/**
 * POST /api/v1/auth/logout: revokes this device's session only and clears the
 * cookie. Public, so a stale (expired / revoked) cookie is cleared too: 204 in
 * every case. Still behind the Origin check.
 */
export const logoutRoute = defineRoute({
  auth: "public",
  handler: async ({ request, tx }) => {
    assertSameOrigin(request);
    const token = readSessionCookie(request.headers.get("cookie"));
    if (token) await deleteSessionByToken(tx, token);
    return { status: 204, headers: { "Set-Cookie": clearSessionCookie() } };
  },
});

/**
 * GET /api/v1/auth/session: who is signed in (settings shows the Google
 * account, spec 12.1). The address is the one this session signed in with;
 * `isAdmin` says whether that address is an admin's (spec 4.4: the admin
 * screen is shown in the navigation only then).
 */
export const sessionRoute = defineRoute({
  auth: sessionAuth,
  handler: async ({ user }) => {
    if (!user.session) throw unauthenticated();
    return ok({ user: { id: user.id, email: user.session.email, isAdmin: isAdminEmail(user.session.email) } });
  },
});

/** This request's live session id (the route's `sessionAuth` has already found it live). */
async function activeSessionId(request: Request): Promise<string> {
  const session = await sessionFromRequest(request);
  if (session.state !== "active") throw unauthenticated();
  return session.sessionId;
}

/** The session's last re-authentication; `lock` holds the row until the transaction ends. */
async function reauthenticatedAtOf(tx: Transaction, sessionId: string, lock = false): Promise<Date | null> {
  const query = tx.select({ at: authSessions.reauthenticatedAt }).from(authSessions).where(eq(authSessions.id, sessionId));
  const [row] = lock ? await query.for("update") : await query;
  if (!row) throw unauthenticated();
  return row.at;
}

/**
 * POST /api/v1/auth/reauth-nonce → `{ nonce, expiresAt, expiresInSeconds }`: the value the
 * settings screen passes to Google's sign-in for a re-authentication
 * (src/server/auth/reauth-nonce.ts). Bound to this session, usable once.
 */
export function reauthNonceRoute(deps: { now?: Clock } = {}): NextRouteHandler {
  const now = deps.now ?? Date.now;
  return defineRoute({
    auth: sessionAuth,
    handler: async ({ request, tx }) => {
      const sessionId = await activeSessionId(request);
      const { nonce, expiresAt } = issueReauthNonce({ sessionId, reauthenticatedAt: await reauthenticatedAtOf(tx, sessionId), now: now() });
      // `expiresInSeconds` lets the browser time the nonce without trusting its own clock.
      return ok({ nonce, expiresAt: expiresAt.toISOString(), expiresInSeconds: REAUTH_NONCE_TTL_SECONDS });
    },
  });
}

/**
 * POST /api/v1/auth/reauth `{ credential }`: a fresh Google sign-in as the
 * same account → short-lived token. "Fresh" is checked here, not trusted from
 * the browser: the token's `iat` is recent and its `nonce` is one this server
 * issued for this session and not used yet. Failed attempts are limited per user.
 */
export function reauthRoute(deps: { verify?: Verify; limiter?: RateLimiter; now?: Clock } = {}): NextRouteHandler {
  const verify = deps.verify ?? verifyWithGoogle;
  const limiter = deps.limiter ?? reauthLimiter;
  const clock = deps.now ?? Date.now;
  return defineRoute({
    auth: sessionAuth,
    body: credentialBody,
    handler: async ({ request, user, body, tx }) => {
      if (limiter.isBlocked(user.id)) throw rateLimited();
      const identity = await identify(verify, body.credential);
      const sessionId = await activeSessionId(request);
      const reauthenticatedAt = await reauthenticatedAtOf(tx, sessionId, true);
      const [row] = await tx.select({ sub: users.googleSub }).from(users).where(eq(users.id, user.id));
      const now = clock();
      const allowed = identity !== null && (isEnvironmentEmail(identity.email) || (await isOnAllowlist(tx, user.id)));
      const reason = !identity
        ? "token"
        : !row || row.sub !== identity.sub
          ? "another account"
          : !allowed
            ? "not on the allowlist"
            : !isFreshSignIn(identity.iat, now)
              ? "sign-in is not recent"
              : !verifyReauthNonce(identity.nonce, { sessionId, reauthenticatedAt, now })
                ? "nonce"
                : null;
      if (reason) {
        if (identity) console.warn(`[auth] re-authentication rejected: ${reason}`);
        limiter.recordFailure(user.id);
        throw accessDenied();
      }
      limiter.reset(user.id);
      return issueFor(tx, user.id, sessionId);
    },
  });
}

/** Records the re-authentication (which also uses up every nonce issued before it) and issues the token. */
async function issueFor(tx: Transaction, userId: string, sessionId: string) {
  await tx.update(authSessions).set({ reauthenticatedAt: new Date() }).where(eq(authSessions.id, sessionId));
  const { token, expiresAt } = issueReauthToken({ userId, sessionId });
  return ok({ reauthToken: token, expiresAt: expiresAt.toISOString() });
}

const notFoundRoute = defineRoute({
  auth: "public",
  handler: async () => {
    throw notFound();
  },
});

/** Development-only routes do not exist unless `devLoginEnabled()`: 404, before auth or anything else. */
function devOnly(handler: NextRouteHandler): NextRouteHandler {
  return (request, context) => (devLoginEnabled() ? handler(request, context) : notFoundRoute(request, context));
}

/** POST /api/v1/auth/dev-login: signs in as the admin, or else the first allow-listed email (development only). */
export const devLoginRoute = devOnly(
  defineRoute({
    auth: "public",
    handler: async ({ request, tx }) => {
      assertSameOrigin(request);
      const email = adminEmail() ?? allowedEmails()[0];
      if (!email) throw new HttpError(503, "dev_login_unconfigured", "Set STEADUM_ADMIN_EMAIL or STEADUM_ALLOWED_EMAILS to use development login.");
      // Users are found by sub only (no email is stored, SEC-7): the development user is `dev:<email>`.
      const user = await findOrCreateUser(tx, { sub: `dev:${email}` });
      await recordAllowedAccount(tx, user.id, email);
      return startSession(tx, request, user, email);
    },
  }),
);

/** POST /api/v1/auth/dev-reauth: the development stand-in for the Google re-authentication. */
export const devReauthRoute = devOnly(
  defineRoute({
    auth: sessionAuth,
    handler: async ({ request, user, tx }) => issueFor(tx, user.id, await activeSessionId(request)),
  }),
);
