/**
 * Search terms of the common catalog (DESIGN-8 3.5, FOOD-12).
 *
 * The table's 別名 (from 備考) are not always bare names: some carry a
 * reading or a note in brackets, list two names joined by 「あるいは」 / 「又は」,
 * or describe the name. `aliasTerms` keeps only the names.
 */

/**
 * The table's group headers in an official name: ＜魚類＞, （さけ・ます類）, ［その他］. They name the
 * group, not the food, so they are left out of the official name's search form (FOOD-13): with them every
 * dairy row started with 「牛乳及び乳製品」 and matched 「牛乳」 as a prefix.
 */
const GROUP_HEADER = /＜[^＞]*＞|（[^）]*類）|［[^］]*］/gu;

/** `officialName` without its group headers, as the official term is searched (「＜魚類＞　（さけ・ます類）　しろさけ　生」 → 「しろさけ　生」). */
export function officialSearchText(officialName: string): string {
  return officialName.replace(GROUP_HEADER, " ").replace(/[\s　]+/gu, " ").trim();
}

/**
 * Whether a 別名 is the (standard) Japanese name of the species, 「さけ（標準和名）」. It names the fish or
 * the seaweed, so it is a term only of a food whose name still names the species: not of イクラ, すじこ or
 * 鮭節, which 「さけ」 should not list first (FOOD-13).
 */
export function speciesNameApplies(alias: string, officialName: string, name: string): boolean {
  if (!/（(?:標準)?和名）$/u.test(alias)) return true;
  const species = officialSearchText(officialName).split(" ")[0] ?? "";
  return species !== "" && name.includes(species);
}

/** Bracketed text that is a note about the alias, not another name for the food. */
const NOTE = /和名|小型魚|大型魚|関西|関東|もの|基準|含む|場合/;
/** Two names in one alias. */
const OR = /あるいは|又は|または/;
const BRACKETED = /[（(]([^）)]*)[）)]/g;

/**
 * The names in one 別名: 「かんしょ（甘藷）」 → かんしょ, 甘藷, but 「かんしょ（甘藷）でん粉」
 * → かんしょでん粉 only (a bracket inside a compound reads one word of it);
 * 「デコポン（全国糖酸度統一基準を満たすもの）」 → デコポン;
 * 「うぐいす色きな粉あるいはうぐいすきな粉」 → both; 「たい焼を含む」 → たい焼;
 * 「いわし等の場合はいしる又はよしる等」 → いしる, よしる. In the alias's order, once each.
 */
export function aliasTerms(alias: string): string[] {
  // "X の場合は Y": Y names the food, X says when.
  const names = alias.split("の場合は").at(-1)!;
  const terms: string[] = [];
  for (const part of names.split(OR)) {
    const inner: string[] = [];
    const base = part
      .replace(BRACKETED, (match: string, bracketed: string, offset: number, whole: string) => {
        // Only a bracket that ends the name is another name for it.
        const rest = whole.slice(offset + match.length).replace(BRACKETED, "").trim();
        if (rest === "" && !NOTE.test(bracketed)) inner.push(bracketed.trim());
        return "";
      })
      .replace(/を含む$/, "")
      .replace(/等$/, "")
      .trim();
    for (const term of [base, ...inner]) if (term !== "" && !terms.includes(term)) terms.push(term);
  }
  return terms;
}
