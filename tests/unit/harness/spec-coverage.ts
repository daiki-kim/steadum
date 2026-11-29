import ts from "typescript";

/**
 * Checks docs/spec-coverage.md against the test sources (HARNESS-5).
 *
 * - Every `src/…` or `tests/…` reference in a row must name an existing file,
 *   and a `file:name` reference must name an it/test/describe of that file.
 *   Names are compared with the first argument as written in the source: a
 *   template literal keeps `${…}` and an it.each name keeps `%s` / `%i`, which
 *   is how the table writes them (decisions HARNESS-5).
 * - The counts of 集計 (カバー・一部・未カバー・削除) must equal the rows of the main tables (before 集計).
 */

export type Problem = { kind: "reference" | "summary"; line: number; message: string };
export type CoverageResult = { references: number; rows: number; problems: Problem[] };

// 削除: a requirement the PO took out of the product (decisions UX-5); counted apart from the other three.
const STATES = ["カバー", "一部", "未カバー", "削除"] as const;
const TEST_FUNCTIONS = new Set(["it", "test", "describe"]);
// A path, then optionally `:` and a test name (names may contain `:`).
const REFERENCE = /`((?:src|tests)\/[^`:\s]+\.(?:ts|tsx))(?::([^`]+))?`/g;

/** The callee's root identifier: `it` for it.skip, it.each(t), test.describe.serial. */
function rootName(expression: ts.Expression): string | undefined {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return rootName(expression.expression);
  if (ts.isCallExpression(expression)) return rootName(expression.expression);
  return undefined;
}

/** The names given to it/test/describe (and their variants) in a source file. */
export function testNamesIn(source: string, fileName: string): Set<string> {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
  const names = new Set<string>();
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && TEST_FUNCTIONS.has(rootName(node.expression) ?? "")) {
      const first = node.arguments[0];
      if (first && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first))) {
        names.add(first.text);
      } else if (first && ts.isTemplateExpression(first)) {
        names.add(first.getText(file).slice(1, -1));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return names;
}

/** Cells of a Markdown table row, without the outer pipes. */
function cells(line: string): string[] {
  return line.replace(/^\|/, "").replace(/\|\s*$/, "").split("|").map((cell) => cell.trim());
}

export function checkSpecCoverage(markdown: string, read: (path: string) => string | undefined): CoverageResult {
  const lines = markdown.split("\n");
  const problems: Problem[] = [];
  const namesByFile = new Map<string, Set<string> | undefined>();
  const namesOf = (path: string) => {
    if (!namesByFile.has(path)) {
      const source = read(path);
      namesByFile.set(path, source === undefined ? undefined : testNamesIn(source, path));
    }
    return namesByFile.get(path);
  };

  const summaryStart = lines.findIndex((line) => /^## 集計\s*$/.test(line));
  const counted = new Map<string, number>(STATES.map((state) => [state, 0]));
  let references = 0;
  let rows = 0;

  lines.forEach((line, index) => {
    const lineNumber = index + 1;
    if (!line.startsWith("|")) return;
    const inMainTables = summaryStart === -1 || index < summaryStart;

    for (const [, path, name] of line.matchAll(REFERENCE)) {
      references += 1;
      const names = namesOf(path!);
      if (names === undefined) {
        problems.push({ kind: "reference", line: lineNumber, message: `${path} does not exist` });
      } else if (name !== undefined && !names.has(name)) {
        problems.push({ kind: "reference", line: lineNumber, message: `${path} has no it/test/describe named 「${name}」` });
      }
    }

    // A requirement row: `| 3.1-1 | 要件 | テスト | 状態 | 備考 |`.
    if (inMainTables && /^\|\s*\d/.test(line)) {
      rows += 1;
      const state = cells(line)[3] ?? "";
      if (counted.has(state)) {
        counted.set(state, counted.get(state)! + 1);
      } else {
        problems.push({ kind: "summary", line: lineNumber, message: `状態「${state}」はカバー・一部・未カバー・削除のどれでもない` });
      }
    }
  });

  for (const state of STATES) {
    const index = summaryStart === -1 ? -1 : lines.findIndex((line, i) => i > summaryStart && cells(line)[0] === state && line.startsWith("|"));
    if (index === -1) {
      problems.push({ kind: "summary", line: 0, message: `集計に ${state} の行が無い` });
      continue;
    }
    const written = Number(cells(lines[index]!)[1]);
    if (written !== counted.get(state)) {
      problems.push({ kind: "summary", line: index + 1, message: `集計の ${state} は ${cells(lines[index]!)[1]} だが、表の行は ${counted.get(state)}` });
    }
  }

  return { references, rows, problems };
}
