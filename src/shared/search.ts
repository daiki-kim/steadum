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
  return fold(text).replace(DROPPED, "");
}

/** Long-vowel marks and the wave dashes written for them (ー, ｰ, 〜, ～, ~), before they are kept as one ー. */
const LONG_VOWELS = /[ー〜~]+/gu;
const DROPPED_BUT_LONG_VOWEL = /[\p{P}\p{S}\p{Z}\p{C}\p{M}]/gu;

/**
 * `text` as `normalizeSearch` has it, but with its long-vowel marks kept (each
 * run as one ー), FOOD-13. Matching always uses `normalizeSearch`, so 「ぶろっこり」
 * still finds ブロッコリー (DESIGN-8 3.5); this form only ranks a term that also
 * matches as spelled before one that matches only once the marks are gone, so
 * 「カレー」 lists the curries before かれい and 「ビール」 the beers before のびる.
 */
export function spellSearch(text: string): string {
  return fold(text).replace(LONG_VOWELS, "ー").replace(DROPPED_BUT_LONG_VOWEL, "").replace(LONG_VOWELS, "ー");
}

/** NFKC, lower case and katakana → hiragana: what both forms share. */
function fold(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(KATAKANA, (c) => String.fromCharCode(c.charCodeAt(0) - KANA_OFFSET));
}

/** Long-vowel and iteration marks: they continue the word they follow and never start one. */
const CONTINUES = /^[ー〜~々ゝゞヽヾ]$/u;
/** Punctuation, symbols, spaces and the like: they end a part of a term (the long-vowel mark is a letter here). */
const SEPARATOR = /^[\p{P}\p{S}\p{Z}\p{C}\p{M}]$/u;
const LATIN = /^[a-z0-9]$/u;

type Script = "hiragana" | "particle" | "katakana" | "kanji" | "latin" | "other";

/** The particles that join two words in a dish name (じゃがいも|の|ポタージュ, じゃがいも|と|玉ねぎ): words of their own. */
const PARTICLES = /^[のと]$/u;

function scriptOf(c: string): Script {
  if (PARTICLES.test(c)) return "particle";
  if (/^[ぁ-ゖ]$/u.test(c)) return "hiragana";
  if (/^[ァ-ヺ]$/u.test(c)) return "katakana";
  if (/^\p{Script=Han}$/u.test(c)) return "kanji";
  if (LATIN.test(c)) return "latin";
  return "other";
}

/**
 * Where inside `text` a substring match may start, and how far it must run (FOOD-19), so a query matches
 * the words of a name, not letters that straddle two of them: 「すし」 is not in 「ポテトチップス(うすしお)」
 * (う|すし|お), 「tea」 not in 「steamed」, 「ツナ」 not in 「デーツ(なつめやし)」.
 *
 * A term is cut into parts at brackets, commas and other marks (a space only between two English words
 * does not cut, so 「whiterice」 still runs on in 「Cooked white rice」), and each part into words where the
 * script changes, the particles 「の」「と」 being words of their own (ポテトチップス is one katakana word;
 * 鶏|むね|肉, じゃがいも|の|ポタージュ). A match may
 * - start at a word's start, anywhere;
 * - start inside any word when it runs at least to that word's end, a plural s aside, so it is the word's last
 *   part (かけ|そば, ゆで|たまご, sword|fish, soy|beans), and may run on to the end of the part;
 * - lie anywhere inside a kanji or katakana word (鶏卵 has 卵, チキンカレーライス has カレー: compounds).
 *
 * Stored as two texts, `normalizeSearch` form, matched with plain `strpos` (`searchPartsPatterns`):
 * `parts` holds `|<word>/<rest>` for each word (`<rest>`: the part after it; a plural s moves to it), and
 * `inner` holds `|<word>` for each kanji or katakana word. `|` and `/` never occur in a normalized text.
 */
export function searchParts(text: string): { parts: string; inner: string } {
  const chars = [...text.normalize("NFKC").toLowerCase()];
  const normalized = (from: number, to: number) => normalizeSearch(chars.slice(from, to).join(""));
  const parts: string[] = [];
  const inner: string[] = [];
  let at = 0;
  while (at < chars.length) {
    while (at < chars.length && SEPARATOR.test(chars[at]!)) at++;
    let end = at;
    while (end < chars.length && (!SEPARATOR.test(chars[end]!) || (chars[end] === " " && LATIN.test(chars[end - 1] ?? "") && LATIN.test(chars[end + 1] ?? "")))) end++;
    // The part's words: [start, end, script], a space starting a new English word.
    const words: [number, number, Script][] = [];
    for (let i = at; i < end; i++) {
      const c = chars[i]!;
      if (c === " ") continue;
      const last = words.at(-1);
      const script = CONTINUES.test(c) && last ? last[2] : scriptOf(c);
      if (last && last[1] === i && last[2] === script) last[1] = i + 1;
      else words.push([i, i + 1, script]);
    }
    for (const [start, wordEnd, script] of words) {
      // A plural s need not be typed: the word ends before it, and the s runs on with the rest.
      const mustEnd = script === "latin" && chars[wordEnd - 1] === "s" && wordEnd - start > 1 ? wordEnd - 1 : wordEnd;
      const word = normalized(start, mustEnd);
      if (word === "") continue;
      const entry = `|${word}/${normalized(mustEnd, end)}`;
      if (!parts.includes(entry)) parts.push(entry);
      if ((script === "kanji" || script === "katakana") && !inner.includes(`|${word}`)) inner.push(`|${word}`);
    }
    at = end;
  }
  return { parts: parts.join(""), inner: inner.join("") };
}

/**
 * What a normalized query `q` is looked for in a term's `searchParts` (FOOD-19): in `parts`, `|<q>` (from a
 * word's start) and `<head>/<tail>` for each split with a non-empty head (from inside a word, past its end);
 * in `inner`, `q` itself, only when it holds a kanji or kana (`inner` holds nothing else).
 */
export function searchPartsPatterns(q: string): { parts: string[]; inner: string | null } {
  const chars = [...q];
  const spans = chars.map((_, j) => `${chars.slice(0, j + 1).join("")}/${chars.slice(j + 1).join("")}`);
  return { parts: [`|${q}`, ...spans], inner: /^[a-z0-9]*$/u.test(q) ? null : q };
}

/**
 * English compound words whose first (or last) word names another food, by that word (FOOD-19): a search
 * for the word alone does not find them, so 「egg」 does not list eggplant (なす) and 「ham」 no hamburger
 * steak. Reviewed by hand; a compound that is a kind of its word (soybeans, cornflakes, meatballs,
 * swordfish, watermelon for 「melon」) is not listed. `normalizeSearch` form.
 */
export const ENGLISH_COMPOUNDS: Readonly<Record<string, readonly string[]>> = {
  apple: ["pineapple"],
  butter: ["butterbur", "butterfish", "butterhead"],
  egg: ["eggplant"],
  grape: ["grapefruit"],
  ham: ["hamburger"],
  horse: ["horseradish"],
  jelly: ["jellyfish"],
  oat: ["goat"],
  pea: ["peanut"],
  pine: ["pineapple"],
  water: ["watercress", "watermelon"],
};
