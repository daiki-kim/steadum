import { generateKeyPairSync, randomUUID, sign, type JsonWebKey, type KeyObject } from "node:crypto";

/**
 * A stand-in for Google's signing keys: a locally generated RSA key pair whose
 * public half is served as a JWKS, and a signer that produces ID tokens the
 * real verifier checks with a real RS256 signature (nothing is mocked).
 */

export const TEST_AUDIENCE = "test-client.apps.googleusercontent.com";

export type FakeKey = { kid: string; privateKey: KeyObject; jwk: JsonWebKey };

export function createFakeKey(kid = `kid-${randomUUID()}`): FakeKey {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" } as JsonWebKey;
  return { kid, privateKey, jwk };
}

const b64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

export type Claims = Record<string, unknown>;

export function googleClaims(overrides: Claims = {}): Claims {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: "https://accounts.google.com",
    aud: TEST_AUDIENCE,
    sub: `sub-${randomUUID()}`,
    email: `owner-${randomUUID()}@steadum.invalid`,
    email_verified: true,
    iat: now - 10,
    exp: now + 3600,
    ...overrides,
  };
}

export function signIdToken(key: FakeKey, claims: Claims, header: Record<string, unknown> = {}): string {
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: key.kid, ...header }));
  const body = b64url(JSON.stringify(claims));
  const signature = sign("RSA-SHA256", Buffer.from(`${head}.${body}`), key.privateKey);
  return `${head}.${body}.${b64url(signature)}`;
}

/** A JWKS source over fixed keys, counting fetches. */
export function fakeJwks(...keys: FakeKey[]) {
  const source = Object.assign(
    async () => {
      source.fetches += 1;
      return { keys: keys.map((key) => key.jwk) };
    },
    { fetches: 0 },
  );
  return source;
}
