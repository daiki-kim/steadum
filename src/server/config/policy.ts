/**
 * What the policy pages read from the environment (BETA-1), at request time so
 * one image serves every deployment. Both are optional; a value that is not
 * one address or one calendar date counts as unset, so the pages fall back to
 * the wording they have without it rather than showing a broken line.
 */

/** One plain address: no list, no spaces, no query, a dot in the domain. */
const ADDRESS = /^[^@\s,;?&<>"]+@[^@\s,;?&<>"]+\.[^@\s,;?&<>".]+$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Set (not blank) but not usable: the pages treat it as unset. */
function setButInvalid(name: string, read: () => string | undefined): boolean {
  return Boolean(process.env[name]?.trim()) && read() === undefined;
}

/**
 * Called once when the server starts (src/instrumentation.ts, FIX-18): a value
 * that is set but invalid is otherwise ignored without a trace. One line names
 * the variables and what they expect, never their values (an address is
 * personal data, and logs are kept).
 */
export function warnInvalidPolicyConfig(): void {
  const invalid = [
    setButInvalid("STEADUM_CONTACT_EMAIL", policyContactEmail) ? "STEADUM_CONTACT_EMAIL (one address)" : null,
    setButInvalid("STEADUM_POLICY_DATE", policyEffectiveDate) ? "STEADUM_POLICY_DATE (a calendar date, YYYY-MM-DD)" : null,
  ].filter((entry) => entry !== null);
  if (invalid.length === 0) return;
  console.warn(`[config] ignoring ${invalid.join(" and ")}: set but not valid, so /privacy and /terms show them as unset`);
}

/** `STEADUM_CONTACT_EMAIL`: where questions, disclosure requests and complaints about the policies go. */
export function policyContactEmail(): string | undefined {
  const value = process.env.STEADUM_CONTACT_EMAIL?.trim();
  return value && ADDRESS.test(value) ? value : undefined;
}

/** `STEADUM_POLICY_DATE` (YYYY-MM-DD): the date the current policies took effect. */
export function policyEffectiveDate(): string | undefined {
  const value = process.env.STEADUM_POLICY_DATE?.trim();
  const match = value ? DATE.exec(value) : null;
  if (!value || !match) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  const real = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return real ? value : undefined;
}
