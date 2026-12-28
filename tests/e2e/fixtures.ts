import { test as base } from "@playwright/test";

import { uniqueClientAddress } from "./support/client-address";

/**
 * The server port is chosen at run time in global-setup, after the config has
 * been evaluated, so `baseURL` is injected here from the environment that
 * global-setup exported.
 *
 * Every test's requests (its browser context, `page.request` and `request`)
 * name a client address of their own, so a refused sign-in in one test never
 * spends the login budget of another (support/client-address.ts, FIX-31).
 */
export const test = base.extend({
  baseURL: async ({}, provide) => {
    const url = process.env.E2E_BASE_URL;
    if (!url) throw new Error("E2E_BASE_URL is not set; global-setup did not run");
    await provide(url);
  },
  extraHTTPHeaders: async ({ extraHTTPHeaders }, provide) => {
    await provide({ ...extraHTTPHeaders, "x-forwarded-for": uniqueClientAddress() });
  },
});

export { expect } from "@playwright/test";
