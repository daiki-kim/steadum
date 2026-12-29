/**
 * A Google-shaped ID token for the E2E sign-in refusals (FIX-34).
 *
 * Its payload names an account, so a test can check that the refusal never
 * shows that account. The server must refuse it without Google's keys: the
 * E2E server verifies with Google's real JWKS (src/server/auth/google.ts,
 * https://www.googleapis.com/oauth2/v3/certs), so a token that reached the key
 * lookup made the run depend on the internet, and a fetch that failed or took
 * more than its 5 s answered 503 (auth_unavailable) instead of the refusal
 * under test. The signature part is not base64url, so verification stops
 * right after the payload is read ("malformed signature"), before any key is
 * fetched. tests/e2e/support/google-credential.spec.ts holds that guarantee.
 */
export function refusedCredential(claims: { email: string; name: string; sub: string }): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "RS256", kid: "x" })}.${part(claims)}.not-a-signature!`;
}
