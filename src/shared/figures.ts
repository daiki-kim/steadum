/**
 * A signed figure as the screens draw it (FIX-32): the minus is U+2212 (−), not the hyphen-minus that
 * `Intl.NumberFormat` writes for ja and en. Under tabular figures the hyphen is drawn as a wide, thin dash
 * ("-3.2 kg"); the minus sign has the width and weight of a plus, and screen readers read it as "minus".
 */
export function withMinusSign(text: string): string {
  return text.replace(/^-/, "\u{2212}");
}
