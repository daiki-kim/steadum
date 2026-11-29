import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import en from "../../messages/en.json";
import ja from "../../messages/ja.json";
import { readCatalogFiles } from "./catalog-files";

// messages.ts with namespace files present: the generated module is replaced by
// the one the "split" fixture produces (messages/ has no namespace file yet).
vi.mock("./namespaces.generated", async () => ({
  namespaces: {
    ja: {
      meals: (await import("./test-fixtures/split/ja/meals.json")).default,
      workouts: (await import("./test-fixtures/split/ja/workouts.json")).default,
    },
    en: {
      meals: (await import("./test-fixtures/split/en/meals.json")).default,
      workouts: (await import("./test-fixtures/split/en/workouts.json")).default,
    },
  },
}));

const { catalogs } = await import("./messages");
const split = readCatalogFiles(fileURLToPath(new URL("./test-fixtures/split/", import.meta.url))).catalogs;

describe("catalogs (messages.ts)", () => {
  it.each([
    ["ja", ja],
    ["en", en],
  ] as const)("serves messages/%s.json plus each namespace file under its name", (locale, base) => {
    expect(catalogs[locale]).toEqual({ ...base, meals: split[locale].meals, workouts: split[locale].workouts });
  });
});
