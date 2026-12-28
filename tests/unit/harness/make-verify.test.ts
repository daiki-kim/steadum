import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// HARNESS-8: the development-build suite (*.dev-spec.ts against `next dev`,
// React StrictMode) went unrun for a whole feature cycle because `make verify`
// did not include it (FIX-25). It now runs from `make verify`, right after the
// production E2E and never beside it (one full browser run at a time).

const ROOT = path.resolve(import.meta.dirname, "../../..");
const DEV_CONFIG = "tests/e2e/support/dev-build/playwright.config.ts";

/** The commands `make <target>` would run, in order, without running them. */
function dryRun(target: string): string[] {
  return execFileSync("make", ["-n", "-C", ROOT, target], { encoding: "utf8", env: { ...process.env, MAKEFLAGS: "" } })
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("make["));
}

function indexOfCommand(lines: string[], command: string): number {
  const hits = lines.flatMap((line, i) => (line === command ? [i] : []));
  expect(hits, `\`${command}\` runs exactly once`).toHaveLength(1);
  return hits[0]!;
}

describe("make verify", () => {
  it("runs the development-build E2E after the production E2E, then the remaining gates", () => {
    const lines = dryRun("verify");
    const production = indexOfCommand(lines, "npm run e2e");
    const development = indexOfCommand(lines, "npm run e2e:dev");
    const infra = indexOfCommand(lines, "deploy/terraform/check.sh");
    expect(production).toBeLessThan(development);
    expect(development).toBeLessThan(infra);
  });

  it("keeps every prerequisite serial, so the two browser runs never overlap (even under make -j)", () => {
    const makefile = fs.readFileSync(path.join(ROOT, "Makefile"), "utf8");
    expect(makefile).toMatch(/^\.NOTPARALLEL:\s*$/m);
  });
});

describe("make e2e-dev", () => {
  it("starts the database and checks the browser before the development-build suite", () => {
    const lines = dryRun("e2e-dev");
    const browser = indexOfCommand(lines, "node tests/e2e/ensure-browser.mjs");
    const suite = indexOfCommand(lines, "npm run e2e:dev");
    expect(browser).toBeLessThan(suite);
    expect(lines.slice(0, suite).some((line) => line.includes("up -d --wait db"))).toBe(true);
  });

  it("runs the dev-build Playwright config, with the generated message catalog in place", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts["e2e:dev"]).toBe(`playwright test -c ${DEV_CONFIG}`);
    // `next dev` cannot compile without src/i18n/namespaces.generated.ts (git-ignored).
    expect(pkg.scripts["pree2e:dev"]).toBe("npm run i18n:generate");
    expect(fs.existsSync(path.join(ROOT, DEV_CONFIG))).toBe(true);
  });
});
