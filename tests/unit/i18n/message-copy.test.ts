import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { readCatalogFiles } from "@/i18n/catalog-files";

import { isMultiSentence } from "../../support/copy-rules";

const messagesDir = fileURLToPath(new URL("../../../messages/", import.meta.url));

/**
 * Messages read only by screen readers (rendered inside `.sr-only`), where a
 * fuller description is the point (spec 14: a chart readable as a
 * description). Every other message is shown on some screen.
 */
const SCREEN_READER_ONLY = new Set([
  "progressScreen.nutrition.summary",
  "progressScreen.nutrition.summaryPartial",
  "progressScreen.nutrition.summaryNoData",
  "progressScreen.nutrition.summaryAllNoData",
  "progressScreen.body.summary",
  "progressScreen.body.summaryTarget",
]);

function leaves(value: unknown, prefix = ""): [string, string][] {
  if (typeof value === "string") return [[prefix, value]];
  if (value && typeof value === "object") return Object.entries(value).flatMap(([key, child]) => leaves(child, prefix ? `${prefix}.${key}` : key));
  return [];
}

describe("isMultiSentence (copy rule 2)", () => {
  it("finds two sentences in either language, and passes one", () => {
    expect(isMultiSentence("保存できませんでした。入力を見直してください。")).toBe(true);
    expect(isMultiSentence("文。 リンク")).toBe(true);
    expect(isMultiSentence("Couldn't save. Check your input.")).toBe(true);
    expect(isMultiSentence("保存できませんでした(入力を見直してください)。")).toBe(false);
    expect(isMultiSentence("Couldn't save (check your input).")).toBe(false);
    expect(isMultiSentence("e.g. Chest and shoulders")).toBe(false);
    expect(isMultiSentence("1.2 (little exercise) to 1.9 (very active)")).toBe(false);
    // Rich-text tags are not text (UI-10): a closing tag after 「。」 is one sentence, a second sentence in a tag is two.
    expect(isMultiSentence("いまは招待制で、<phrase>準備を進めています。</phrase>")).toBe(false);
    expect(isMultiSentence("保存しました。<b>入力を見直してください。</b>")).toBe(true);
  });
});

/**
 * The same rule over every message of both catalogs (UX-4): the screen
 * check cannot reach every state (a confirmation step, an unsent panel, an
 * error, a dialog), the catalog holds them all.
 */
describe("message catalogs (copy rule 2)", () => {
  const { catalogs } = readCatalogFiles(messagesDir);
  for (const [locale, catalog] of Object.entries(catalogs)) {
    it(`no ${locale} message strings two sentences together`, () => {
      const long = leaves(catalog)
        .filter(([key]) => !SCREEN_READER_ONLY.has(key))
        .filter(([, text]) => isMultiSentence(text))
        .map(([key, text]) => `${key}: ${text}`);
      expect(long).toEqual([]);
    });
  }

  it("every key left out is a real message (the list does not go stale)", () => {
    const keys = new Set(leaves(catalogs.ja).map(([key]) => key));
    for (const key of SCREEN_READER_ONLY) expect(keys.has(key), key).toBe(true);
  });
});
