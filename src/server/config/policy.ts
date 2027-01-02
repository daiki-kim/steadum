/**
 * What the policy pages read from the environment (BETA-1), at request time so
 * one image serves every deployment. The contact address is optional; a value
 * that is not one address counts as unset, so the pages fall back to the
 * wording they have without it rather than showing a broken line. The
 * effective date is committed, not read here (src/features/legal/policy-version.ts, POLICY-1).
 */

/** One plain address: no list, no spaces, no query, a dot in the domain. */
const ADDRESS = /^[^@\s,;?&<>"]+@[^@\s,;?&<>"]+\.[^@\s,;?&<>".]+$/;

/**
 * Called once when the server starts (src/instrumentation.ts, FIX-18): a value
 * that is set but invalid is otherwise ignored without a trace. One line names
 * the variable and what it expects, never its value (an address is personal
 * data, and logs are kept).
 */
export function warnInvalidPolicyConfig(): void {
  // Set (not blank) but not usable: the pages treat it as unset.
  if (!process.env.STEADUM_CONTACT_EMAIL?.trim() || policyContactEmail() !== undefined) return;
  console.warn("[config] ignoring STEADUM_CONTACT_EMAIL (one address): set but not valid, so /privacy and /terms show it as unset");
}

/** `STEADUM_CONTACT_EMAIL`: where questions, disclosure requests and complaints about the policies go. */
export function policyContactEmail(): string | undefined {
  const value = process.env.STEADUM_CONTACT_EMAIL?.trim();
  return value && ADDRESS.test(value) ? value : undefined;
}
