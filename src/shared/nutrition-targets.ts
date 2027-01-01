/**
 * The daily nutrition target as kcal and a P/F/C split in whole percents
 * (spec 7.6, DESIGN-7). One module for the editor's preview and the API, so
 * the grams the screen shows are the grams the server stores.
 */

/** The three shares, whole percents that total 100. */
export type PfcSplit = { proteinPct: number; fatPct: number; carbPct: number };
export type PfcGrams = { proteinG: number; fatG: number; carbG: number };

export const PFC_PCT_KEYS = ["proteinPct", "fatPct", "carbPct"] as const;
export type PfcPctKey = (typeof PFC_PCT_KEYS)[number];

/** The gram key each share derives. */
export const GRAMS_KEY_OF: Record<PfcPctKey, keyof PfcGrams> = { proteinPct: "proteinG", fatPct: "fatG", carbPct: "carbG" };

/** Energy conversion factors, kcal per gram (Atwater: protein and carbohydrate 4, fat 9). */
export const KCAL_PER_GRAM: Record<PfcPctKey, number> = { proteinPct: 4, fatPct: 9, carbPct: 4 };

export const PFC_PCT_MIN = 0;
export const PFC_PCT_MAX = 100;
export const PFC_TOTAL = 100;

/** Where a new target starts (PO 2027-01-01): inside every adult band of the DRIs 2025. */
export const DEFAULT_PFC_SPLIT: PfcSplit = Object.freeze({ proteinPct: 20, fatPct: 25, carbPct: 55 });

export function pfcTotal(split: PfcSplit): number {
  return split.proteinPct + split.fatPct + split.carbPct;
}

/** Half-up integer division of non-negative integers. */
const divideRounded = (numerator: number, denominator: number) => Math.floor((numerator + Math.floor(denominator / 2)) / denominator);

/**
 * Grams of each nutrient: kcal × pct ÷ 100 ÷ factor, rounded half up to a
 * whole gram. Computed in integers (kcal and percents are whole numbers), so
 * 121.5 is exactly a half and rounds to 122. The kcal is never recomputed from
 * the rounded grams.
 */
export function gramsFromSplit(calories: number, split: PfcSplit): PfcGrams {
  const grams = {} as PfcGrams;
  for (const key of PFC_PCT_KEYS) grams[GRAMS_KEY_OF[key]] = divideRounded(calories * split[key], 100 * KCAL_PER_GRAM[key]);
  return grams;
}

/** Grams in thousandths (the column scale), read from the decimal spelling. */
const milligrams = (value: number) => Math.round(value * 1000);

/**
 * The split a set saved in grams only starts the editor on: the energy share
 * of each nutrient's grams, rounded to whole percents by largest remainder so
 * they total 100 (ties go to P, then F, then C). All grams 0: the default split.
 */
export function splitFromGrams(grams: PfcGrams): PfcSplit {
  const energy = PFC_PCT_KEYS.map((key) => milligrams(grams[GRAMS_KEY_OF[key]]) * KCAL_PER_GRAM[key]);
  const sum = energy.reduce((a, b) => a + b, 0);
  if (sum <= 0) return { ...DEFAULT_PFC_SPLIT };
  const floors = energy.map((e) => Math.floor((e * PFC_TOTAL) / sum));
  const remainders = energy.map((e) => (e * PFC_TOTAL) % sum);
  let left = PFC_TOTAL - floors.reduce((a, b) => a + b, 0);
  const order = [0, 1, 2].sort((a, b) => remainders[b]! - remainders[a]! || a - b);
  for (const index of order) {
    if (left <= 0) break;
    floors[index]! += 1;
    left -= 1;
  }
  return { proteinPct: floors[0]!, fatPct: floors[1]!, carbPct: floors[2]! };
}

/** Age bands of the DRIs 2025 目標量 for the energy-providing nutrient balance. */
export type DriBand = "young" | "mid" | "old";

/** The band for an age in full years; without a date of birth, the 49-and-under band (which the line names). */
export function driBandOf(ageYears: number | null): DriBand {
  if (ageYears === null || ageYears < 50) return "young";
  return ageYears < 65 ? "mid" : "old";
}

/** 目標量 ranges (%energy) per band, both sexes: only protein's lower end changes. */
export const DRI_RANGES: Record<DriBand, { protein: [number, number]; fat: [number, number]; carb: [number, number] }> = {
  young: { protein: [13, 20], fat: [20, 30], carb: [50, 65] },
  mid: { protein: [14, 20], fat: [20, 30], carb: [50, 65] },
  old: { protein: [15, 20], fat: [20, 30], carb: [50, 65] },
};
