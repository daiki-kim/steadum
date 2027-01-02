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
 * Where inside `text` a substring match may start, and how much it must cover (FOOD-19), so a query
 * matches the words of a name, not letters that straddle two of them: 「すし」 is not in
 * 「ポテトチップス(うすしお)」 (う|すし|お), 「tea」 not in 「steamed」, 「ツナ」 not in 「デーツ(なつめやし)」.
 *
 * A term is cut into parts at brackets, commas and other marks (a space only between two English words
 * does not cut, so 「whiterice」 still runs on in 「Cooked white rice」), and each part into words where the
 * script changes, the particles 「の」「と」 being words of their own (ポテトチップス is one katakana word;
 * 鶏|むね|肉, じゃがいも|の|ポタージュ). A match may start
 * - at the start of a part or of a word, anywhere;
 * - at any character of a kanji or katakana word, anywhere (鶏卵 has 卵, チキンカレー has カレー: compounds);
 * - inside a hiragana or English word only when it runs at least to that word's end, a plural s aside, so
 *   it is the word's last part (かけ|そば, ゆで|たまご, sword|fish, soy|beans) and not its middle.
 *
 * Each place is one entry, `normalizeSearch` form: `<must> <rest>`, where the query must cover at least
 * `<must>` (empty at a word start) and may run on into `<rest>` (to the end of the part). The term's own
 * start is left out (that is a prefix match). In the text's order, each once.
 */
export function searchParts(text: string): string[] {
  const chars = [...text.normalize("NFKC").toLowerCase()];
  const normalized = (from: number, to: number) => normalizeSearch(chars.slice(from, to).join(""));
  const parts: string[] = [];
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
      for (let i = start; i < wordEnd; i++) {
        if (i === 0 || CONTINUES.test(chars[i]!)) continue;
        let mustEnd = i;
        if (i > start && (script === "hiragana" || script === "latin")) {
          // Inside the word: the match runs to its end (a plural s need not be typed).
          mustEnd = script === "latin" && chars[wordEnd - 1] === "s" && wordEnd - 1 > i ? wordEnd - 1 : wordEnd;
        }
        const must = normalized(i, mustEnd);
        const entry = `${must} ${normalized(mustEnd, end)}`;
        if (entry.trim() !== "" && !parts.includes(entry)) parts.push(entry);
      }
    }
    at = end;
  }
  return parts;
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
