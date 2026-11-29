// Installs Playwright's Chromium only when it cannot be launched, so
// `make e2e` works in a fresh worktree but never touches the network (and
// never fails offline) when the browser is already present.
import { spawnSync } from "node:child_process";

import { chromium } from "@playwright/test";

try {
  const browser = await chromium.launch();
  await browser.close();
} catch (error) {
  if (!String(error).includes("Executable doesn't exist")) throw error;
  console.log("Playwright Chromium is missing; installing it");
  const result = spawnSync("npx", ["playwright", "install", "chromium"], { stdio: "inherit" });
  process.exit(result.status ?? 1);
}
