import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { keysOf, readCatalogFiles } from "./catalog-files";
import { defaultLocale, localeCookie, locales, resolveLocale } from "./config";
import { catalogs } from "./messages";

// Every file under messages/ as read from disk, independent of the bundled
// module (namespaces.generated.ts) that messages.ts merges.
const { ja, en } = readCatalogFiles(fileURLToPath(new URL("../../messages/", import.meta.url))).catalogs;

describe("locale config", () => {
  it("offers Japanese and English with Japanese as the default", () => {
    expect(locales).toEqual(["ja", "en"]);
    expect(defaultLocale).toBe("ja");
    expect(localeCookie).toBe("steadum_locale");
  });

  it.each([
    ["ja", "ja"],
    ["en", "en"],
    [undefined, "ja"],
    ["", "ja"],
    ["fr", "ja"],
    ["EN", "ja"],
  ])("resolves %s to %s", (value, locale) => {
    expect(resolveLocale(value)).toBe(locale);
  });
});

// messages/<locale>.json and messages/<locale>/<namespace>.json merged (HARNESS-1).
describe("message catalogs", () => {
  it("are what the app loads: every file under messages/, merged", () => {
    expect(catalogs).toEqual({ ja, en });
  });

  it("have the same keys in Japanese and English (spec 14)", () => {
    expect(keysOf(en).sort()).toEqual(keysOf(ja).sort());
  });

  it("have no empty strings", () => {
    for (const catalog of [ja, en]) {
      const empty = keysOf(catalog).filter((key) => key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], catalog) === "");
      expect(empty).toEqual([]);
    }
  });
});
