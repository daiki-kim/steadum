import { expect, test } from "@playwright/test";

import { InvalidIdTokenError, JwksUnavailableError, verifyGoogleIdToken, type JwksSource } from "../../../src/server/auth/google";
import { refusedCredential } from "./google-credential";

/**
 * The guarantee of tests/e2e/support/google-credential.ts (FIX-34): the
 * server refuses the credential without asking Google for its keys, so the
 * E2E refusals never depend on reaching www.googleapis.com.
 */

const CLAIMS = { email: "someone.private@example.com", name: "Someone Private", sub: "123" };

/** Google's keys as the E2E server sees them when it cannot reach Google; counts each ask. */
function unreachableGoogle() {
  const asks: unknown[] = [];
  const jwks: JwksSource = async (options) => {
    asks.push(options);
    throw new TypeError("fetch failed");
  };
  return { asks, jwks };
}

const verify = (token: string, jwks: JwksSource) => verifyGoogleIdToken(token, { jwks, audience: "e2e-client-id" });

test("the credential names the account in its payload and is refused as a bad token without asking for Google's keys", async () => {
  const token = refusedCredential(CLAIMS);
  expect(JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8"))).toEqual(CLAIMS);
  const google = unreachableGoogle();
  const error = await verify(token, google.jwks).then(() => null, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(InvalidIdTokenError);
  expect((error as InvalidIdTokenError).reason).toBe("malformed signature");
  expect(google.asks).toEqual([]);
});

test("the check catches a credential that needs Google's keys: a well-formed signature part is answered as keys unavailable", async () => {
  const [header, payload] = refusedCredential(CLAIMS).split(".");
  const google = unreachableGoogle();
  const error = await verify(`${header}.${payload}.signature`, google.jwks).then(() => null, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(JwksUnavailableError);
  expect(google.asks.length).toBeGreaterThan(0);
});
