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

/** A Latin letter outside ASCII (é, ñ, ç, ø): it may carry an accent. */
const ACCENTED_LATIN = /(?![a-z])\p{Script=Latin}/gu;
const MARKS = /\p{M}/gu;

/**
 * NFKC, lower case, katakana → hiragana, and Latin letters without their accents (FOOD-20: 「consomme」 finds
 * consommé): what both forms share. Only Latin letters lose their marks: the voicing of が or ぱ stays.
 */
function fold(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(ACCENTED_LATIN, (c) => c.normalize("NFD").replace(MARKS, ""))
    .replace(KATAKANA, (c) => String.fromCharCode(c.charCodeAt(0) - KANA_OFFSET));
}

/** Long-vowel and iteration marks: they continue the word they follow and never start one. */
const CONTINUES = /^[ー〜~々ゝゞヽヾ]$/u;
/** Punctuation, symbols, spaces and the like: they end a part of a term (the long-vowel mark is a letter here). */
const SEPARATOR = /^[\p{P}\p{S}\p{Z}\p{C}\p{M}]$/u;
/** English letters and digits, accented ones too (the é of consommé and glacés does not cut a word). */
const LATIN = /^[\p{Script=Latin}0-9]$/u;

type Script = "hiragana" | "particle" | "katakana" | "kanji" | "latin" | "other";

/** How many of a hiragana word's last letters a match must hold to cross into a later part of the name (FOOD-20). */
export const HIRAGANA_CROSS_MIN = 3;

/**
 * The particles that join two words in a dish name (じゃがいも|の|ポタージュ, じゃがいも|と|玉ねぎ): words of their own.
 * Every hiragana 「の」 and 「と」 counts, inside a word too (こ|の|しろ, さ|と|う, たけ|の|こ): telling the particle
 * apart needs a dictionary, and the cut only adds places where a match may start (「のしろ」 finds このしろ).
 */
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
 * - start at a word's start, anywhere, and run on to the end of the term, over brackets and marks
 *   (「むね肉 皮なし」 in 鶏むね肉(皮なし・生));
 * - start inside any word when it runs at least to that word's end, a plural s aside, so it is the word's last
 *   part (かけ|そば, ゆで|たまご, sword|fish, soy|beans), and then run on to the end of the part; from a kanji
 *   or katakana word, or from HIRAGANA_CROSS_MIN or more letters of a hiragana word, also past it, over brackets
 *   and marks, to the end of a later word (「チキン プレーン」 in サラダチキン(プレーン), 「みかん缶詰」 in なつみかん(缶詰),
 *   but no 「ツナ」 in デーツ(なつめやし), whose な is only the start of a word). A shorter hiragana or any English
 *   ending never crosses: 「ラー油」 is not in にら(油いため), 「straw」 not in 「Spinach, harvest, raw」;
 * - lie anywhere inside a kanji or katakana word (鶏卵 has 卵, チキンカレーライス has カレー: compounds).
 *
 * Stored as two texts, `normalizeSearch` form, matched with plain `strpos` (`searchPartsPatterns`). `parts` holds
 * for each word `^<word and all after it>`, `|<word>/<rest of its part>` (a plural s moves to the rest) and
 * `|<word>#<after it, up to a later word's end>#` for each later word of a kanji or katakana word (`*` in place of
 * `#` for a hiragana word of HIRAGANA_CROSS_MIN letters or more); `inner` holds `|<word>` for each kanji or
 * katakana word. `^`, `|`, `/`, `#` and `*` never occur in a normalized text.
 */
export function searchParts(text: string): { parts: string; inner: string } {
  const chars = [...text.normalize("NFKC").toLowerCase()];
  const normalized = (from: number, to: number) => normalizeSearch(chars.slice(from, to).join(""));
  // Every word of the term: [start, end, script, end of its part].
  const words: [number, number, Script, number][] = [];
  let at = 0;
  while (at < chars.length) {
    while (at < chars.length && SEPARATOR.test(chars[at]!)) at++;
    let end = at;
    while (end < chars.length && (!SEPARATOR.test(chars[end]!) || (chars[end] === " " && LATIN.test(chars[end - 1] ?? "") && LATIN.test(chars[end + 1] ?? "")))) end++;
    // The part's words, a space starting a new English word.
    let last: [number, number, Script, number] | undefined;
    for (let i = at; i < end; i++) {
      const c = chars[i]!;
      if (c === " ") continue;
      const script = CONTINUES.test(c) && last ? last[2] : scriptOf(c);
      if (last && last[1] === i && last[2] === script) last[1] = i + 1;
      else words.push((last = [i, i + 1, script, end]));
    }
    at = end;
  }
  const parts: string[] = [];
  const inner: string[] = [];
  const add = (list: string[], entry: string) => {
    if (!list.includes(entry)) list.push(entry);
  };
  for (const [start, wordEnd, script, partEnd] of words) {
    // A plural s need not be typed: the word ends before it, and the s runs on with the rest.
    const mustEnd = script === "latin" && chars[wordEnd - 1] === "s" && wordEnd - start > 1 ? wordEnd - 1 : wordEnd;
    const word = normalized(start, mustEnd);
    if (word === "") continue;
    // A single hiragana or English letter (the け of 漬け, the う cut off by と in ししとう) runs only to its part's end.
    const crosses = script === "kanji" || script === "katakana" || wordEnd - start > 1;
    add(parts, `^${normalized(start, crosses ? chars.length : partEnd)}`);
    add(parts, `|${word}/${normalized(mustEnd, partEnd)}`);
    // Past its part from a kanji or katakana word, where a match may lie anywhere (`inner`), and from the last
    // HIRAGANA_CROSS_MIN letters or more of a hiragana word (FOOD-20: くろ|あわび(生), なつ|みかん(缶詰)). A shorter
    // hiragana or any English ending is too often a few letters of another word (にら + 油 for 「ラー油」, harvest +
    // raw for 「straw」).
    const compound = script === "kanji" || script === "katakana";
    if (!compound && !(script === "hiragana" && [...word].length >= HIRAGANA_CROSS_MIN)) continue;
    if (compound) add(inner, `|${word}`);
    const mark = compound ? "#" : "*";
    for (const later of words) {
      if (later[3] > partEnd) add(parts, `|${word}${mark}${normalized(wordEnd, later[1])}${mark}`);
    }
  }
  return { parts: parts.join(""), inner: inner.join("") };
}

/**
 * What a normalized query `q` is looked for in a term's `searchParts` (FOOD-19): in `parts`, `^<q>` (from a
 * word's start), `<head>/<tail>` for each split with a non-empty head (from inside a word, past its end, within
 * its part), `<head>#<tail>#` for each split with both non-empty (past its part, to a later word's end) and
 * `<head>*<tail>*` for each split with a head of HIRAGANA_CROSS_MIN hiragana letters or more (the same from a hiragana word); in
 * `inner`, `q` itself, only when it holds a kanji or kana (`inner` holds nothing else).
 */
export function searchPartsPatterns(q: string): { parts: string[]; inner: string | null } {
  const chars = [...q];
  const split = (j: number, mark: string) => `${chars.slice(0, j).join("")}${mark}${chars.slice(j).join("")}`;
  const within = chars.map((_, j) => split(j + 1, "/"));
  const across = chars.slice(1).map((_, j) => `${split(j + 1, "#")}#`);
  // Only a head of hiragana letters can be a hiragana word's ending.
  const hiraganaHead = chars.findIndex((c) => !/^[ぁ-ゖ]$/u.test(c));
  const headMax = hiraganaHead === -1 ? chars.length - 1 : Math.min(hiraganaHead, chars.length - 1);
  const acrossHiragana = Array.from({ length: Math.max(0, headMax - HIRAGANA_CROSS_MIN + 1) }, (_, j) => `${split(j + HIRAGANA_CROSS_MIN, "*")}*`);
  return { parts: [`^${q}`, ...within, ...across, ...acrossHiragana], inner: /^[a-z0-9]*$/u.test(q) ? null : q };
}

/**
 * English compound words whose first (or last) word names another food, by that word (FOOD-19): a search
 * for the word alone does not find them, so 「egg」 does not list eggplant (なす) and 「ham」 no hamburg (or
 * hamburger) steak. Reviewed by hand; a compound that is a kind of its word (soybeans, cornflakes, meatballs,
 * swordfish, watermelon for 「melon」) is not listed. `normalizeSearch` form.
 */
export const ENGLISH_COMPOUNDS: Readonly<Record<string, readonly string[]>> = {
  apple: ["pineapple"],
  butter: ["butterbur", "butterfish", "butterhead"],
  egg: ["eggplant"],
  grape: ["grapefruit"],
  ham: ["hamburg"],
  horse: ["horseradish"],
  jelly: ["jellyfish"],
  oat: ["goat"],
  pea: ["peanut"],
  pine: ["pineapple"],
  water: ["watercress", "watermelon"],
};
