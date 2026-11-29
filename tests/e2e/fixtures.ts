import { test as base } from "@playwright/test";

/**
 * The server port is chosen at run time in global-setup, after the config has
 * been evaluated, so `baseURL` is injected here from the environment that
 * global-setup exported.
 */
export const test = base.extend({
  baseURL: async ({}, provide) => {
    const url = process.env.E2E_BASE_URL;
    if (!url) throw new Error("E2E_BASE_URL is not set; global-setup did not run");
    await provide(url);
  },
});

export { expect } from "@playwright/test";
