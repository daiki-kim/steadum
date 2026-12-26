import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { describePrivateDir, findPrivateDir } from "./private-dir";
import { checkSpecCoverage, testNamesIn } from "./spec-coverage";

// HARNESS-5: the second audit found a row of docs/spec-coverage.md still
// naming a test by its name before GAP-6 renamed it. Every `file:name` the
// table names must exist, and the summary must count the rows.
//
// The coverage table lives in the private working repository, checked out at
// <repo>/private/ (git-ignored) and found from worktrees too (HARNESS-7,
// ./private-dir.ts). When the private repo is there, the table must be too:
// a missing file fails. Only a public clone without the private repo skips.
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const PRIVATE = findPrivateDir(ROOT);
const COVERAGE_FILE = PRIVATE.found ? join(PRIVATE.dir, "docs", "spec-coverage.md") : undefined;
const TITLE = "private/docs/spec-coverage.md";
// make test prints describePrivateDir(); the title carries it for verbose reporters.
const read = (path: string): string | undefined => {
  try {
    return readFileSync(ROOT + path, "utf8");
  } catch {
    return undefined;
  }
};

// skipIf still runs the describe body to collect the tests, so the file is
// read only when it exists.
const coverage = COVERAGE_FILE !== undefined && existsSync(COVERAGE_FILE) ? readFileSync(COVERAGE_FILE, "utf8") : undefined;

describe.skipIf(!PRIVATE.found)(PRIVATE.found ? TITLE : `${TITLE} (${describePrivateDir(PRIVATE)})`, () => {
  const result = checkSpecCoverage(coverage ?? "", read);

  it("is in the private repo that was found", () => {
    expect(coverage, `${COVERAGE_FILE} is missing although the private repo is checked out`).toBeDefined();
  });

  it("names only test files and it/test/describe names that exist", () => {
    // Guards against a parser that finds nothing (it would pass vacuously).
    expect(result.references).toBeGreaterThan(200);
    expect(result.problems.filter((p) => p.kind === "reference")).toEqual([]);
  });

  it("counts カバー・一部・未カバー in 集計 as the rows of the main tables", () => {
    expect(result.rows).toBeGreaterThan(200);
    expect(result.problems.filter((p) => p.kind === "summary")).toEqual([]);
  });
});

const FILES: Record<string, string> = {
  "tests/unit/a.test.ts": [
    'describe("group", () => {',
    "  it(\"plain name\", () => {});",
    "  it('single quoted, today\\'s', () => {});",
    "  it.each([[1, 2]])(\"%i sets → level %i\", () => {});",
    "  it.skip(`no ${\"substitution\"} here`, () => {});",
    "});",
    'const notATest = "a string that is not a test name";',
    'expect(page.getByText("text a test looks for")).toBeVisible();',
  ].join("\n"),
  "tests/e2e/b.spec.ts": [
    "for (const area of areas) {",
    "  test(`${area.path} shows its own area`, async () => {});",
    "}",
    'test.describe("suite", () => { test.describe.serial("inner", () => {}); });',
  ].join("\n"),
  "src/c.test.tsx": 'it("component <x/>", () => {});',
};
const fixtureRead = (path: string) => FILES[path];

function table(rows: string[], summary: [number, number, number, number?]): string {
  return [
    "# 仕様カバレッジ表",
    "",
    "## §3 対応環境",
    "",
    "| # | 要件 | テスト | 状態 | 備考 |",
    "|---|---|---|---|---|",
    ...rows,
    "",
    "## 集計",
    "",
    "| 状態 | 行数 |",
    "|---|---|",
    `| カバー | ${summary[0]} |`,
    `| 一部 | ${summary[1]} |`,
    `| 未カバー | ${summary[2]} |`,
    `| 削除 | ${summary[3] ?? 0} |`,
    "",
    "## GAP 候補(一部・未カバー)",
    "",
    "| # | 要件 | 状態 | 理由 | 種別 |",
    "|---|---|---|---|---|",
    // Not a requirement row: 集計 counts the main tables only.
    "| 3.1-3 | r | 未カバー | 否定要件 | テスト |",
  ].join("\n");
}

describe("testNamesIn", () => {
  it("reads it/test/describe names in each form, as written, and nothing else", () => {
    expect([...testNamesIn(FILES["tests/unit/a.test.ts"]!, "a.test.ts")].sort()).toEqual(
      ["group", "plain name", "single quoted, today's", "%i sets → level %i", 'no ${"substitution"} here'].sort(),
    );
    expect([...testNamesIn(FILES["tests/e2e/b.spec.ts"]!, "b.spec.ts")].sort()).toEqual(
      ["${area.path} shows its own area", "inner", "suite"].sort(),
    );
  });
});

describe("checkSpecCoverage", () => {
  const good = [
    "| 3.1-1 | r | `tests/unit/a.test.ts:plain name`<br>`tests/e2e/b.spec.ts:${area.path} shows its own area` | カバー | |",
    "| 3.1-2 | r | `tests/unit/a.test.ts:%i sets → level %i`<br>`src/c.test.tsx:component <x/>` | 一部 | `tests/e2e/b.spec.ts` |",
    "| 3.1-3 | r | なし | 未カバー | 否定要件 |",
  ];

  it("passes a table whose references exist and whose summary counts its rows", () => {
    const result = checkSpecCoverage(table(good, [1, 1, 1]), fixtureRead);
    expect(result.problems).toEqual([]);
    expect(result.references).toBe(5);
    expect(result.rows).toBe(3);
  });

  it("reports a renamed test with its line number", () => {
    const rows = [good[0]!.replace("plain name", "old plain name"), good[1]!, good[2]!];
    const markdown = table(rows, [1, 1, 1]);
    const line = markdown.split("\n").findIndex((l) => l.includes("old plain name")) + 1;
    expect(checkSpecCoverage(markdown, fixtureRead).problems).toEqual([
      { kind: "reference", line, message: "tests/unit/a.test.ts has no it/test/describe named 「old plain name」" },
    ]);
  });

  it("reports a string that is in the file but is not a test name", () => {
    for (const text of ["a string that is not a test name", "text a test looks for"]) {
      const rows = [good[0]!.replace("plain name", text)];
      expect(checkSpecCoverage(table(rows, [1, 0, 0]), fixtureRead).problems).toMatchObject([
        { kind: "reference", line: 7 },
      ]);
    }
  });

  it("reports a missing file, with or without a test name", () => {
    const rows = ["| 3.1-1 | r | `tests/unit/gone.test.ts:plain name` | カバー | `tests/e2e/gone.spec.ts` |"];
    expect(checkSpecCoverage(table(rows, [1, 0, 0]), fixtureRead).problems).toEqual([
      { kind: "reference", line: 7, message: "tests/unit/gone.test.ts does not exist" },
      { kind: "reference", line: 7, message: "tests/e2e/gone.spec.ts does not exist" },
    ]);
  });

  it("reports each count of 集計 that differs from the rows", () => {
    expect(checkSpecCoverage(table(good, [2, 1, 0]), fixtureRead).problems).toEqual([
      { kind: "summary", line: 15, message: "集計の カバー は 2 だが、表の行は 1" },
      { kind: "summary", line: 17, message: "集計の 未カバー は 0 だが、表の行は 1" },
    ]);
  });

  it("counts a row the PO removed (削除) apart from カバー", () => {
    const rows = [...good, "| 3.1-4 | r | `tests/unit/a.test.ts:plain name` | 削除 | PO の判断(decisions UX-5) |"];
    expect(checkSpecCoverage(table(rows, [1, 1, 1, 1]), fixtureRead).problems).toEqual([]);
    expect(checkSpecCoverage(table(rows, [2, 1, 1, 0]), fixtureRead).problems).toEqual([
      { kind: "summary", line: 16, message: "集計の カバー は 2 だが、表の行は 1" },
      { kind: "summary", line: 19, message: "集計の 削除 は 0 だが、表の行は 1" },
    ]);
  });

  it("reports a row whose state is not one of the four, and a missing summary line", () => {
    const rows = [good[0]!.replace("| カバー |", "| ほぼ |")];
    const markdown = table(rows, [0, 0, 0]).replace("| 一部 | 0 |\n", "");
    expect(checkSpecCoverage(markdown, fixtureRead).problems).toEqual([
      { kind: "summary", line: 7, message: "状態「ほぼ」はカバー・一部・未カバー・削除のどれでもない" },
      { kind: "summary", line: 0, message: "集計に 一部 の行が無い" },
    ]);
  });
});
