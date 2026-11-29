import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { clearStaleDevOutput } from "../../e2e/support/dev-build/dev-output";

// HARNESS-6: `.next/dev` left by an earlier `next dev` made the development-build
// E2E recompile in a loop until all tests timed out. global-setup empties it
// first, keeps the production build, and never touches a running dev server's.
describe("clearStaleDevOutput", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "HARNESS-6-dev-output-"));
    fs.mkdirSync(path.join(root, ".next", "dev", "server"), { recursive: true });
    fs.writeFileSync(path.join(root, ".next", "dev", "server", "page.js"), "stale");
    fs.writeFileSync(path.join(root, ".next", "BUILD_ID"), "prod");
    fs.mkdirSync(path.join(root, ".next", "standalone"), { recursive: true });
    fs.writeFileSync(path.join(root, ".next", "standalone", "server.js"), "prod");
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const lock = (content: string) => fs.writeFileSync(path.join(root, ".next", "dev", "lock"), content);

  it("removes .next/dev left by an earlier next dev and keeps the production build", () => {
    clearStaleDevOutput(root, () => false);
    expect(fs.existsSync(path.join(root, ".next", "dev"))).toBe(false);
    expect(fs.readFileSync(path.join(root, ".next", "BUILD_ID"), "utf8")).toBe("prod");
    expect(fs.readFileSync(path.join(root, ".next", "standalone", "server.js"), "utf8")).toBe("prod");
  });

  it("removes .next/dev whose lock names a process that has exited", () => {
    lock(JSON.stringify({ pid: 4242, appUrl: "http://localhost:3000" }));
    const asked: number[] = [];
    clearStaleDevOutput(root, (pid) => (asked.push(pid), false));
    expect(asked).toEqual([4242]);
    expect(fs.existsSync(path.join(root, ".next", "dev"))).toBe(false);
  });

  it("refuses, and keeps .next/dev, while the next dev named in the lock is running", () => {
    lock(JSON.stringify({ pid: 4242, appUrl: "http://localhost:3000" }));
    expect(() => clearStaleDevOutput(root, (pid) => pid === 4242)).toThrow(/pid 4242/);
    expect(fs.readFileSync(path.join(root, ".next", "dev", "server", "page.js"), "utf8")).toBe("stale");
  });

  it("treats this process as running with the default check", () => {
    lock(JSON.stringify({ pid: process.pid }));
    expect(() => clearStaleDevOutput(root)).toThrow(/next dev server/);
    expect(fs.existsSync(path.join(root, ".next", "dev", "server", "page.js"))).toBe(true);
  });

  it("removes .next/dev with an unreadable lock", () => {
    lock("not json");
    clearStaleDevOutput(root, () => true);
    expect(fs.existsSync(path.join(root, ".next", "dev"))).toBe(false);
  });

  it("does nothing when there is no .next/dev", () => {
    fs.rmSync(path.join(root, ".next", "dev"), { recursive: true });
    expect(() => clearStaleDevOutput(root, () => true)).not.toThrow();
    expect(fs.existsSync(path.join(root, ".next", "BUILD_ID"))).toBe(true);
  });
});

describe("dev-build global-setup", () => {
  it("clears the stale development output before starting next dev", () => {
    const source = fs.readFileSync(
      path.resolve(import.meta.dirname, "../../e2e/support/dev-build/global-setup.ts"),
      "utf8",
    );
    const clear = source.indexOf("clearStaleDevOutput(ROOT)");
    expect(clear).toBeGreaterThan(-1);
    expect(clear).toBeLessThan(source.indexOf("spawn("));
  });
});
