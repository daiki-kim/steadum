/**
 * The sentence rule of the copy guidelines (rule 2: no runs separated by
 * the Japanese full stop "。"), shared by the screen check (tests/e2e/support/copy.ts)
 * and the message catalog check (tests/unit/i18n/message-copy.test.ts).
 *
 * - ja: a "。" followed by more text (one sentence ending in "。" passes).
 * - en: a sentence end (. ! ?) followed by a space and a new sentence (a
 *   capital letter, a quote or a parenthesis). "e.g." and the like are not
 *   sentence ends.
 */
export function isMultiSentence(text: string): boolean {
  // Rich-text tags (`<phrase>…</phrase>`) are markup, not text: 「。</phrase>」 ends one sentence (UI-10).
  const flat = text.replace(/<\/?[A-Za-z][A-Za-z0-9]*>/g, "").replace(/\s+/g, " ").trim();
  if (/。\s*\S/.test(flat)) return true;
  const withoutAbbreviations = flat.replace(/\b(e\.g|i\.e|etc|vs)\./g, "$1");
  return /[.!?]\s+["“(]?[A-Z]/.test(withoutAbbreviations);
}
