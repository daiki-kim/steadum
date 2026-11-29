import { describe, expect, it } from "vitest";

import { InvalidIdTokenError, JwksUnavailableError, verifyGoogleIdToken } from "@/server/auth/google";

import { createFakeKey, fakeJwks, googleClaims, signIdToken, TEST_AUDIENCE } from "../../support/auth/fake-google";

const key = createFakeKey();
const other = createFakeKey();
const options = { jwks: fakeJwks(key), audience: TEST_AUDIENCE };

async function rejects(token: string, opts = options) {
  await expect(verifyGoogleIdToken(token, opts)).rejects.toBeInstanceOf(InvalidIdTokenError);
}

describe("verifyGoogleIdToken (real RS256 verification against a local JWKS)", () => {
  it("returns sub, email, iat and nonce for a valid token", async () => {
    const claims = googleClaims({ email: "Owner@Example.com", nonce: "n-1" });
    await expect(verifyGoogleIdToken(signIdToken(key, claims), options)).resolves.toEqual({
      sub: claims.sub,
      email: "Owner@Example.com",
      iat: claims.iat,
      nonce: "n-1",
    });
    const withoutNonce = { ...claims };
    delete withoutNonce.nonce;
    await expect(verifyGoogleIdToken(signIdToken(key, withoutNonce), options)).resolves.toMatchObject({ nonce: null });
  });

  it("rejects a non-numeric iat or a non-string nonce", async () => {
    await rejects(signIdToken(key, googleClaims({ iat: "yesterday" })));
    await rejects(signIdToken(key, googleClaims({ nonce: 42 })));
  });

  it("accepts the issuer without scheme too", async () => {
    const claims = googleClaims({ iss: "accounts.google.com" });
    await expect(verifyGoogleIdToken(signIdToken(key, claims), options)).resolves.toMatchObject({ sub: claims.sub });
  });

  it("rejects a token signed by a key that is not in the JWKS under the same kid", async () => {
    await rejects(signIdToken({ ...other, kid: key.kid }, googleClaims()));
  });

  it("rejects a token whose payload was changed after signing", async () => {
    const [head, , sig] = signIdToken(key, googleClaims()).split(".");
    const forged = Buffer.from(JSON.stringify(googleClaims({ email: "attacker@example.com" }))).toString("base64url");
    await rejects(`${head}.${forged}.${sig}`);
  });

  it("rejects an unknown kid (after one refresh of the JWKS)", async () => {
    const jwks = fakeJwks(key);
    await rejects(signIdToken(other, googleClaims()), { jwks, audience: TEST_AUDIENCE });
    expect(jwks.fetches).toBe(2);
  });

  it("rejects an expired token", async () => {
    const now = Math.floor(Date.now() / 1000);
    await rejects(signIdToken(key, googleClaims({ iat: now - 7200, exp: now - 120 })));
  });

  it("rejects a token that is not valid yet (nbf), allowing 60 seconds of clock skew", async () => {
    const now = Math.floor(Date.now() / 1000);
    await rejects(signIdToken(key, googleClaims({ nbf: now + 120 })));
    await expect(verifyGoogleIdToken(signIdToken(key, googleClaims({ nbf: now + 30 })), options)).resolves.toBeDefined();
  });

  it("rejects an audience mismatch", async () => {
    await rejects(signIdToken(key, googleClaims({ aud: "someone-else.apps.googleusercontent.com" })));
  });

  it("rejects a foreign issuer", async () => {
    await rejects(signIdToken(key, googleClaims({ iss: "https://evil.example.com" })));
  });

  it("rejects an unverified email", async () => {
    await rejects(signIdToken(key, googleClaims({ email_verified: false })));
  });

  it("rejects alg none and HS256", async () => {
    const claims = googleClaims();
    const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
    await rejects(`${Buffer.from(JSON.stringify({ alg: "none", kid: key.kid })).toString("base64url")}.${body}.`);
    await rejects(signIdToken(key, claims, { alg: "HS256" }));
  });

  it.each(["", "abc", "a.b", "a.b.c", "....", "x".repeat(20_000)])("rejects malformed input %#", async (token) => {
    await rejects(token);
  });

  it("reports an unreachable JWKS as unavailable, not as a rejection", async () => {
    const jwks = async () => {
      throw new Error("ECONNREFUSED");
    };
    await expect(verifyGoogleIdToken(signIdToken(key, googleClaims()), { jwks, audience: TEST_AUDIENCE })).rejects.toBeInstanceOf(
      JwksUnavailableError,
    );
  });
});
