import { describe, expect, it } from "vitest";

import { judgeGenerateRun } from "../../db/check/verdict";

const NO_CHANGES = "18 tables\nusers 5 columns 0 indexes 0 fks\n\nNo schema changes, nothing to migrate 😴\n";

// Captured from drizzle-kit 0.31 after renaming body_records.weight_kg to
// weight_kilograms: it wants to ask "rename or create?", has no TTY, and still exits 0.
const RENAME_STDERR = [
  "Error: Interactive prompts require a TTY terminal (process.stdin.isTTY or process.stdout.isTTY is false). This can happen when running in CI, piped input, or non-interactive shells.",
  "    at render10 (node_modules/drizzle-kit/bin.cjs:1450:31)",
  "    at promptColumnsConflicts (node_modules/drizzle-kit/bin.cjs:32711:65)",
].join("\n");

describe("judgeGenerateRun", () => {
  it("passes only when drizzle-kit confirms there are no schema changes", () => {
    expect(judgeGenerateRun({ status: 0, stdout: NO_CHANGES, stderr: "", addedFiles: [] })).toEqual({ ok: true });
  });

  it("fails a column rename even though drizzle-kit exits 0 and writes nothing", () => {
    const verdict = judgeGenerateRun({ status: 0, stdout: "18 tables\n", stderr: RENAME_STDERR, addedFiles: [] });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("Interactive prompts require a TTY");
  });

  it("fails when an Error appears on stdout", () => {
    expect(judgeGenerateRun({ status: 0, stdout: `${NO_CHANGES}Error: boom`, stderr: "", addedFiles: [] }).ok).toBe(false);
  });

  it("fails when a migration would be generated", () => {
    const verdict = judgeGenerateRun({
      status: 0,
      stdout: "[✓] Your SQL migration file ➜ tmp/x/0001_new.sql 🚀",
      stderr: "",
      addedFiles: ["0001_new.sql", "meta/0001_snapshot.json"],
    });
    expect(verdict).toMatchObject({ ok: false, reason: expect.stringContaining("0001_new.sql") });
  });

  it("fails on a non-zero exit", () => {
    expect(judgeGenerateRun({ status: 1, stdout: NO_CHANGES, stderr: "", addedFiles: [] }).ok).toBe(false);
    expect(judgeGenerateRun({ status: null, stdout: NO_CHANGES, stderr: "", addedFiles: [] }).ok).toBe(false);
  });

  it("fails when the output has no positive confirmation at all", () => {
    expect(judgeGenerateRun({ status: 0, stdout: "", stderr: "", addedFiles: [] }).ok).toBe(false);
  });
});
