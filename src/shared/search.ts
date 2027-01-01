/**
 * Search normalization (DESIGN-8 3.5, FOOD-12), shared by the API (the
 * query and own foods' `search_key`) and the seed (the common catalog's
 * `food_search_terms`), so a term and a query are always compared in the
 * same form. Nothing here imports server code.
 */

/** Katakana (ァ..ヶ, and the iteration marks ヽヾ) sit 0x60 above their hiragana. */
const KATAKANA = /[ァ-ヶヽヾ]/g;
const KANA_OFFSET = 0x60;

/**
 * Removed after NFKC: punctuation (brackets, middle dots, hyphens, %, _),
 * symbols, spaces, control and format characters, left-over combining marks,
 * and the long-vowel mark (ブロッコリー = ぶろっこり).
 */
const DROPPED = /[\p{P}\p{S}\p{Z}\p{C}\p{M}ー]/gu;

/**
 * `text` in the form searches compare: NFKC (full width → half width,
 * half-width katakana → katakana, ㎏ → kg), lower case, katakana → hiragana,
 * and the characters in `DROPPED` removed. Idempotent. A text of marks only
 * normalizes to "".
 */
export function normalizeSearch(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(KATAKANA, (c) => String.fromCharCode(c.charCodeAt(0) - KANA_OFFSET))
    .replace(DROPPED, "");
}
