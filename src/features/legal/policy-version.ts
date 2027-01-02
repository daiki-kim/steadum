/**
 * The effective date of /privacy and /terms (POLICY-1), shipped with the image.
 *
 * POLICY_TEXT_SHA256 is the SHA-256 of the policy text: the `privacy`, `terms`
 * and `contactEmail` subtrees of messages/ja/legal.json and
 * messages/en/legal.json. tests/unit/legal/policy-version.test.ts fails when the
 * text no longer matches it, so a PR that changes the text also sets
 * POLICY_EFFECTIVE_DATE to the day it is planned to be released and the new
 * hash the test prints.
 */
export const POLICY_EFFECTIVE_DATE = "2027-01-02";
export const POLICY_TEXT_SHA256 = "59999dcfe3edf40cbb6c92377dc2ae692210d2c77037e79ed31c486e6e3fde41";
