import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

/**
 * SEC-6: server code never hands a caught error to the log as it is. A
 * Drizzle error's message carries the statement's bound values (emails,
 * Google subs, token hashes, health values), so every server log call that
 * passes a caught error passes `safeError(…)` of it (src/server/http/safe-error.ts).
 */

/** Each `console.*(…)` call in `source`, from its name to the matching parenthesis. */
function logCalls(source: string): string[] {
  const calls: string[] = [];
  for (const match of source.matchAll(/console\.(?:error|warn|log|info)\(/g)) {
    let depth = 0;
    let end = match.index;
    for (; end < source.length; end += 1) {
      if (source[end] === "(") depth += 1;
      else if (source[end] === ")" && --depth === 0) break;
    }
    calls.push(source.slice(match.index, end + 1));
  }
  return calls;
}

/** An argument that is a caught error (or a part of one) rather than text about it. */
const RAW_ERROR_ARG = /[(,]\s*(?:error|err|e|cause)(?:\.\w+)*\s*[,)]/;

/** The `${…}` expressions of the template literals in `call`. */
function interpolations(call: string): string[] {
  const found: string[] = [];
  for (const match of call.matchAll(/\$\{/g)) {
    let depth = 0;
    let end = match.index + 1;
    for (; end < call.length; end += 1) {
      if (call[end] === "{") depth += 1;
      else if (call[end] === "}" && --depth === 0) break;
    }
    found.push(call.slice(match.index + 2, end));
  }
  return found;
}

/** A reference to a caught error (not a property that happens to be named `error`). */
const ERROR_REF = /(?<![.\w$])(?:error|err|e|cause)\b/;

/** Text read out of a caught error, which carries a Drizzle error's bound values. */
const ERROR_TEXT = /(?<![.\w$])(?:error|err|e|cause)\.(?:message|stack)\b|\bString\((?:error|err|e|cause)\)/;

describe("server logs of caught errors", () => {
  const files = execFileSync("git", ["ls-files", "src/server", "src/app", "src/proxy.ts", "deploy/container"], { encoding: "utf8" })
    .split("\n")
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file));
  const calls = files.flatMap((file) => logCalls(readFileSync(file, "utf8")).map((call) => ({ file, call })));

  it("finds the log calls that pass an error (so it cannot pass by finding nothing)", () => {
    const wrapped = calls.filter(({ call }) => call.includes("safeError("));
    expect(wrapped.map(({ file }) => file)).toEqual(
      expect.arrayContaining(["src/server/http/route.ts", "src/server/auth/page-session.ts", "src/server/profile/preferences.ts"]),
    );
    expect(RAW_ERROR_ARG.test('console.error("[api] unhandled error", request.method, error)')).toBe(true);
    expect(RAW_ERROR_ARG.test('console.error("[x] y", error.cause)')).toBe(true);
  });

  it("detect a caught error interpolated into a template literal, or its message read out", () => {
    const flagged = (call: string) => interpolations(call).some((expression) => ERROR_REF.test(expression));
    expect(flagged("console.error(`[x] failed: ${error}`)")).toBe(true);
    expect(flagged("console.error(`[x] failed: ${err.message}`)")).toBe(true);
    expect(flagged("console.error(`[x] ${e instanceof Error ? e.message : String(e)}`)")).toBe(true);
    expect(flagged("console.error(`[x] ${a ? `(${cause.code})` : \"\"}`)")).toBe(true);
    expect(flagged("console.warn(`[auth] sign-in rejected: ${reason}`)")).toBe(false);
    expect(flagged("console.warn(`[x] ${result.error}`)")).toBe(false);
    expect(ERROR_TEXT.test("const message = error instanceof Error ? error.message : String(error);")).toBe(true);
    expect(ERROR_TEXT.test("String(err)")).toBe(true);
    expect(ERROR_TEXT.test("const message = typeof fields.message === \"string\";")).toBe(false);
  });

  it("never interpolate a caught error into a log message", () => {
    const raw = calls.filter(({ call }) => interpolations(call).some((expression) => ERROR_REF.test(expression)));
    expect(raw).toEqual([]);
  });

  it("never read a caught error's message or stack as text (safeError() keeps what is safe of it)", () => {
    const reads = files
      .filter((file) => file !== "src/server/http/safe-error.ts")
      .flatMap((file) =>
        readFileSync(file, "utf8")
          .split("\n")
          .map((line, index) => ({ file, line: index + 1, text: line.trim() }))
          .filter(({ text }) => ERROR_TEXT.test(text)),
      );
    expect(reads).toEqual([]);
  });

  it("pass every caught error through safeError()", () => {
    const raw = calls.filter(({ call }) => RAW_ERROR_ARG.test(call.replace(/safeError\([^)]*\)/g, "safe")));
    expect(raw).toEqual([]);
  });
});
