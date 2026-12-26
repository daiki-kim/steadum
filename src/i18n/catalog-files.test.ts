import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { keysOf, mergeCatalog, readCatalogFiles, renderNamespaceModule, writeNamespaceModule } from "./catalog-files";

const fixtures = fileURLToPath(new URL("./test-fixtures/", import.meta.url));
const fixture = (name: string) => path.join(fixtures, name);
const messagesDir = fileURLToPath(new URL("../../messages/", import.meta.url));
const generatedModule = fileURLToPath(new URL("./namespaces.generated.ts", import.meta.url));

describe("readCatalogFiles", () => {
  it("works with only messages/<locale>.json (no namespace directories)", () => {
    const files = readCatalogFiles(fixture("no-dirs"));
    expect(files.namespaces).toEqual([]);
    expect(files.catalogs.ja).toEqual({ app: { title: "Steadum" } });
    expect(files.catalogs.en).toEqual({ app: { title: "Steadum" } });
  });

  it("adds each messages/<locale>/<namespace>.json under its file name", () => {
    const files = readCatalogFiles(fixture("split"));
    expect(files.namespaces).toEqual(["meals", "workouts"]);
    expect(files.catalogs.ja).toEqual({
      app: { title: "Steadum" },
      meals: { title: "食事" },
      workouts: { title: "ワークアウト", set: { add: "セットを追加" } },
    });
    expect(files.catalogs.en).toEqual({
      app: { title: "Steadum" },
      meals: { title: "Meals" },
      workouts: { title: "Workouts", set: { add: "Add set" } },
    });
  });

  it("rejects a namespace file that exists for only one locale", () => {
    expect(() => readCatalogFiles(fixture("one-sided"))).toThrow(/messages\/en\/workouts\.json.*missing/);
  });

  it("rejects a namespace that is also a top-level key of messages/<locale>.json", () => {
    expect(() => readCatalogFiles(fixture("duplicate"))).toThrow(/"app".*ja\.json.*ja\/app\.json/);
  });

  it("rejects a file name that cannot be a namespace", () => {
    expect(() => readCatalogFiles(fixture("bad-name"))).toThrow(/work-outs\.json/);
  });

  it("leaves a key mismatch inside a namespace file to the catalog parity check", () => {
    const { catalogs } = readCatalogFiles(fixture("key-mismatch"));
    expect(keysOf(catalogs.ja)).toContain("workouts.extra");
    expect(keysOf(catalogs.en)).not.toContain("workouts.extra");
  });
});

describe("mergeCatalog", () => {
  it("throws instead of silently overwriting a top-level key", () => {
    expect(() => mergeCatalog({ app: { title: "a" } }, { app: { title: "b" } }, "ja")).toThrow(/"app"/);
  });

  it("keeps the base catalog and adds the namespaces", () => {
    expect(mergeCatalog({ app: { title: "a" } }, { workouts: { title: "b" } }, "ja")).toEqual({ app: { title: "a" }, workouts: { title: "b" } });
  });
});

describe("generated namespace module", () => {
  let tmp: string | undefined;
  afterEach(() => {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    tmp = undefined;
  });

  it("imports every namespace file of every locale", () => {
    const source = renderNamespaceModule(["meals", "workouts"]);
    expect(source).toContain('import ja_workouts from "../../messages/ja/workouts.json";');
    expect(source).toContain('import en_meals from "../../messages/en/meals.json";');
    expect(source).toMatch(/ja: \{ meals: ja_meals, workouts: ja_workouts \}/);
    expect(source).toMatch(/en: \{ meals: en_meals, workouts: en_workouts \}/);
  });

  it("writes only when the content changes, and fails on an invalid catalog", () => {
    tmp = mkdtempSync(path.join(tmpdir(), "HARNESS-1-catalog-"));
    const out = path.join(tmp, "namespaces.generated.ts");
    expect(writeNamespaceModule(fixture("split"), out)).toBe(true);
    expect(readFileSync(out, "utf8")).toBe(renderNamespaceModule(["meals", "workouts"]));
    expect(writeNamespaceModule(fixture("split"), out)).toBe(false);
    writeFileSync(out, "stale");
    expect(() => writeNamespaceModule(fixture("duplicate"), out)).toThrow();
    expect(readFileSync(out, "utf8")).toBe("stale");
  });

  it("is up to date with messages/", () => {
    expect(readFileSync(generatedModule, "utf8")).toBe(renderNamespaceModule(readCatalogFiles(messagesDir).namespaces));
  });
});
