import { describe, expect, it } from "vitest";

import {
  isPidAlive,
  pidFromTestDatabaseName,
  testDatabaseName,
} from "../support/test-database";

describe("test database naming", () => {
  it("encodes the pid and a random suffix", () => {
    const name = testDatabaseName(4242);
    expect(name).toMatch(/^steadum_t_4242_[0-9a-f]{8}$/);
    expect(pidFromTestDatabaseName(name)).toBe(4242);
  });

  it("never repeats within a process", () => {
    const names = new Set(Array.from({ length: 200 }, () => testDatabaseName()));
    expect(names.size).toBe(200);
  });

  it("ignores databases that are not test databases", () => {
    expect(pidFromTestDatabaseName("steadum")).toBeNull();
    expect(pidFromTestDatabaseName("steadum_t_")).toBeNull();
    expect(pidFromTestDatabaseName("steadum_t_abc_ff")).toBeNull();
  });

  it("detects whether the owning process is alive", () => {
    expect(isPidAlive(process.pid)).toBe(true);
    expect(isPidAlive(2 ** 22 + 12345)).toBe(false);
  });
});
