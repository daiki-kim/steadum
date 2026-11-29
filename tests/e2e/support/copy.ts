import type { Locator } from "@playwright/test";

import { isMultiSentence } from "../../support/copy-rules";

/**
 * The screen words check of the copy guidelines (UX-1, UX-3,
 * UX-4): no visible block of text strings two or more sentences together
 * (the rule: ../../support/copy-rules.ts).
 *
 * Text is judged per block, as it reads on screen: every visible text node
 * belongs to its nearest ancestor that is not laid out inline (`inline`,
 * `inline-block`, `inline-flex`, `inline-grid`), so "Sentence.<a>link</a>" and
 * "<span>A.</span><span>B.</span>" are one block, and so is a sentence
 * followed by a button-shaped link in the same paragraph. A nested block (a
 * list item, a paragraph inside a card) is its own block. Text for screen
 * readers only (`.sr-only`), hidden and aria-hidden text is left out: a
 * chart's spoken summary may be longer than what the screen shows.
 */
export async function multiSentenceLines(root: Locator): Promise<string[]> {
  const blocks = await root.evaluate((element) => {
    const texts = new Map<Element, string[]>();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      const text = node.textContent ?? "";
      if (!parent || text.trim() === "") continue;
      if (parent.closest(".sr-only, [hidden], [aria-hidden='true'], script, style, template, noscript")) continue;
      if (parent.getClientRects().length === 0) continue;
      let block: Element = parent;
      while (block !== element && getComputedStyle(block).display.startsWith("inline") && block.parentElement) block = block.parentElement;
      const list = texts.get(block) ?? [];
      list.push(text);
      texts.set(block, list);
    }
    return Array.from(texts.values(), (parts) => parts.join(" ").replace(/\s+/g, " ").trim());
  });
  return blocks.filter(isMultiSentence);
}
