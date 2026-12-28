/**
 * The spec 15 disclaimers as a pattern of their required terms, not one phrasing (FIX-32): each says it is a
 * reference and names diagnosis, treatment and advice; the nutrition note also says the values may be incomplete
 * or unsuited. One sentence, whatever its wording.
 */
const TERMS = {
  ja: { common: ["参考", "診断", "治療", "助言"], nutrition: ["完全性", "適合", "保証しません"] },
  en: { common: ["\\breference\\b", "\\bdiagnosis\\b", "\\btreatment\\b", "\\badvice\\b"], nutrition: ["\\bincomplete\\b", "\\bunsuited\\b"] },
} as const;

/** Each note names its subject first, so the notes on one screen are told apart. */
const SUBJECT = {
  ja: { nutrition: "栄養値は", goal: "身体目標は", metabolism: "BMR・TDEE は" },
  en: { nutrition: "Nutrition values are ", goal: "Body goals are ", metabolism: "BMR and TDEE are " },
} as const;

export function spec15Note(locale: "ja" | "en", kind: "nutrition" | "goal" | "metabolism"): RegExp {
  const terms = [...TERMS[locale].common, ...(kind === "nutrition" ? TERMS[locale].nutrition : [])];
  // Every term somewhere in the text, and a single sentence ending (。 or .).
  return new RegExp(`^(?=${SUBJECT[locale][kind]})${terms.map((term) => `(?=.*${term})`).join("")}[^。]*[^。.]*[。.]$`, "s");
}
