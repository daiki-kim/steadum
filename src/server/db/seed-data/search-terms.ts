/**
 * Search terms of the common catalog (DESIGN-8 3.5, FOOD-12).
 *
 * The table's 別名 (from 備考) are not always bare names: some carry a
 * reading or a note in brackets, list two names joined by 「あるいは」 / 「又は」,
 * or describe the name. `aliasTerms` keeps only the names.
 */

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
