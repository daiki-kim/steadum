import type { Locator } from "@playwright/test";

/**
 * Where a progress summary or label may break (FIX-20, DESIGN.md Copy; WK-5
 * design review: 「最新 1,430 / kg」 at 320px ja). Returns every piece that lies
 * on more than one line, and how many lines the visible text takes (the
 * screen-reader-only text is left out of both). The pieces kept whole:
 * - a figure and its unit ("1,430 kg", "2 日分", "5:26 /km");
 * - a " · " separator and the character before it (the dot ends a line, as MetaParts, WK-5);
 * - a label and its value (「最新 1,430」, "highest 2,000");
 * - a date and its weekday, in its brackets ("(2026/12/26 (Sat))", 「(2026/12/26(土))」).
 */
export async function splitPieces(line: Locator) {
  return line.evaluate((el) => {
    const pieces = [
      /\d[\d,.:]*\s(kg|回|reps?|日分|日|days?|km|\/km)/g,
      /\S\s?·/g,
      /(最新|最大|最速|latest|highest|fastest)\s\S+/g,
      /[(（]\d{4}\/\d{2}\/\d{2}\s?[(（][^)）]+[)）][)）]/g,
    ];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => (node.parentElement?.closest(".sr-only") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    const tops = (range: Range) => Array.from(range.getClientRects(), (rect) => Math.round(rect.top));
    const split: string[] = [];
    const lines = new Set<number>();
    let text = "";
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      text += node.textContent;
      const whole = document.createRange();
      whole.selectNodeContents(node);
      for (const top of tops(whole)) lines.add(top);
      for (const pattern of pieces) {
        for (const match of node.textContent!.matchAll(pattern)) {
          const range = document.createRange();
          range.setStart(node, match.index!);
          range.setEnd(node, match.index! + match[0].length);
          if (new Set(tops(range)).size > 1) split.push(match[0]);
        }
      }
    }
    return { split, lines: lines.size, text };
  });
}
