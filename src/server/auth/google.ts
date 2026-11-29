import { createPublicKey, verify as verifySignature, type JsonWebKey } from "node:crypto";

/**
 * Verifies a Google Identity Services ID token (RS256 JWT) with node:crypto:
 * signature against the JWKS, then issuer, audience, expiry and a verified
 * email. The key source is a parameter, so tests verify real signatures made
 * with a locally generated key.
 */

export type JwkSet = { keys: JsonWebKey[] };

/** Returns the current key set; `refresh` asks to bypass any cache (an unknown `kid`). */
export type JwksSource = (options?: { refresh?: boolean }) => Promise<JwkSet>;

export type VerifyOptions = {
  jwks: JwksSource;
  audience: string;
  /** Seconds since the epoch. Default: now. */
  now?: number;
};

/**
 * `iat` (seconds since the epoch, null when absent) and `nonce` (null when
 * absent) are returned unchecked beyond the clock skew: re-authentication
 * (src/server/auth/reauth-nonce.ts) requires a recent `iat` and its own nonce.
 */
export type GoogleIdentity = { sub: string; email: string; iat: number | null; nonce: string | null };

/** Anything wrong with the token itself. Callers answer every case the same way. */
export class InvalidIdTokenError extends Error {
  constructor(readonly reason: string) {
    super(`invalid ID token: ${reason}`);
    this.name = "InvalidIdTokenError";
  }
}

/** Google's keys could not be fetched: not the user's fault, so not a rejection. */
export class JwksUnavailableError extends Error {
  constructor(cause: unknown) {
    super("Google signing keys are unavailable", { cause });
    this.name = "JwksUnavailableError";
  }
}

const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const MAX_TOKEN_LENGTH = 8192;
/** Allowed clock difference with Google for exp, iat and nbf. */
export const CLOCK_SKEW_SECONDS = 60;

function decodeJson(part: string): Record<string, unknown> {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) throw new InvalidIdTokenError("not base64url");
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    throw new InvalidIdTokenError("not JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new InvalidIdTokenError("not an object");
  return value as Record<string, unknown>;
}

async function loadKeys(jwks: JwksSource, refresh: boolean): Promise<JwkSet> {
  try {
    return await jwks({ refresh });
  } catch (error) {
    throw new JwksUnavailableError(error);
  }
}

export async function verifyGoogleIdToken(token: string, options: VerifyOptions): Promise<GoogleIdentity> {
  if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH) throw new InvalidIdTokenError("malformed");
  const parts = token.split(".");
  if (parts.length !== 3) throw new InvalidIdTokenError("malformed");
  const [rawHeader, rawPayload, rawSignature] = parts as [string, string, string];

  const header = decodeJson(rawHeader);
  if (header.alg !== "RS256") throw new InvalidIdTokenError("unsupported alg");
  if (typeof header.kid !== "string" || header.kid === "") throw new InvalidIdTokenError("no kid");
  const payload = decodeJson(rawPayload);
  if (!/^[A-Za-z0-9_-]+$/.test(rawSignature)) throw new InvalidIdTokenError("malformed signature");

  const find = (set: JwkSet) => set.keys.find((jwk) => (jwk as { kid?: string }).kid === header.kid);
  let jwk = find(await loadKeys(options.jwks, false));
  if (!jwk) jwk = find(await loadKeys(options.jwks, true));
  if (!jwk || jwk.kty !== "RSA") throw new InvalidIdTokenError("unknown kid");

  let valid = false;
  try {
    const publicKey = createPublicKey({ key: jwk, format: "jwk" });
    valid = verifySignature(
      "RSA-SHA256",
      Buffer.from(`${rawHeader}.${rawPayload}`),
      publicKey,
      Buffer.from(rawSignature, "base64url"),
    );
  } catch {
    valid = false;
  }
  if (!valid) throw new InvalidIdTokenError("bad signature");

  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (typeof payload.iss !== "string" || !ISSUERS.has(payload.iss)) throw new InvalidIdTokenError("issuer");
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(options.audience)) throw new InvalidIdTokenError("audience");
  if (typeof payload.exp !== "number" || payload.exp + CLOCK_SKEW_SECONDS <= now) throw new InvalidIdTokenError("expired");
  if (typeof payload.iat === "number" && payload.iat - CLOCK_SKEW_SECONDS > now) throw new InvalidIdTokenError("issued in the future");
  if (payload.nbf !== undefined && (typeof payload.nbf !== "number" || payload.nbf - CLOCK_SKEW_SECONDS > now)) {
    throw new InvalidIdTokenError("not valid yet");
  }
  if (typeof payload.sub !== "string" || payload.sub === "") throw new InvalidIdTokenError("sub");
  if (typeof payload.email !== "string" || payload.email === "") throw new InvalidIdTokenError("email");
  if (payload.email_verified !== true && payload.email_verified !== "true") throw new InvalidIdTokenError("email not verified");

  if (payload.iat !== undefined && typeof payload.iat !== "number") throw new InvalidIdTokenError("iat");
  if (payload.nonce !== undefined && typeof payload.nonce !== "string") throw new InvalidIdTokenError("nonce");

  return {
    sub: payload.sub,
    email: payload.email,
    iat: typeof payload.iat === "number" ? payload.iat : null,
    nonce: typeof payload.nonce === "string" ? payload.nonce : null,
  };
}

const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const DEFAULT_MAX_AGE_SECONDS = 3600;
/** An unknown `kid` refetches at most this often, so garbage tokens cannot hammer Google. */
const MIN_REFRESH_INTERVAL_MS = 60_000;

/** Google's JWKS, cached for the `Cache-Control: max-age` it is served with. */
export function remoteJwks(url = GOOGLE_JWKS_URL, fetchImpl: typeof fetch = fetch, clock: () => number = Date.now): JwksSource {
  let cached: { set: JwkSet; until: number; fetchedAt: number } | undefined;
  let inflight: Promise<JwkSet> | undefined;

  const load = async (): Promise<JwkSet> => {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`JWKS fetch failed with ${response.status}`);
    const set = (await response.json()) as JwkSet;
    if (!set || !Array.isArray(set.keys)) throw new Error("JWKS has no keys");
    const maxAge = /max-age=(\d+)/.exec(response.headers.get("cache-control") ?? "")?.[1];
    const now = clock();
    cached = { set, fetchedAt: now, until: now + (maxAge ? Number(maxAge) : DEFAULT_MAX_AGE_SECONDS) * 1000 };
    return set;
  };

  return async ({ refresh = false } = {}) => {
    const now = clock();
    const fresh = cached && now < cached.until;
    const mayRefresh = !cached || now - cached.fetchedAt >= MIN_REFRESH_INTERVAL_MS;
    if (cached && (fresh || !mayRefresh) && !(refresh && mayRefresh)) return cached.set;
    inflight ??= load().finally(() => {
      inflight = undefined;
    });
    try {
      return await inflight;
    } catch (error) {
      // Keys rotate slowly: keep verifying with the last good set while Google is unreachable.
      if (cached) return cached.set;
      throw error;
    }
  };
}
