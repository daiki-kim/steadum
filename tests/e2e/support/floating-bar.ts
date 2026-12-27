import type { Locator, Page } from "@playwright/test";

import { expect } from "../fixtures";

/**
 * Floating action bars below 1024px (FIX-14: Today's actions, the meals screen's adds): the buttons sit on one
 * opaque container on the high surface (DESIGN.md: floating surfaces are opaque), so the gap between them never
 * shows the content scrolled beneath and a tap there does not reach it. Call with content scrolled under the bar.
 */
export async function expectOpaqueFloatingBar(page: Page, bar: Locator, buttons: [Locator, Locator]) {
  const look = await bar.evaluate((el) => {
    const probe = document.createElement("span");
    probe.style.backgroundColor = "var(--color-surface-high)";
    document.body.append(probe);
    const surfaceHigh = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const style = getComputedStyle(el);
    return { background: style.backgroundColor, surfaceHigh, filter: style.backdropFilter, position: style.position };
  });
  expect(look.position).toBe("fixed");
  expect(look.background, "opaque high surface").toBe(look.surfaceHigh);
  expect(look.filter).toBe("none");

  const box = (await bar.boundingBox())!;
  const [a, b] = [(await buttons[0].boundingBox())!, (await buttons[1].boundingBox())!];
  for (const button of [a, b]) {
    expect(button.x).toBeGreaterThanOrEqual(box.x);
    expect(button.y).toBeGreaterThanOrEqual(box.y);
    expect(button.x + button.width).toBeLessThanOrEqual(box.x + box.width);
    expect(button.y + button.height).toBeLessThanOrEqual(box.y + box.height);
    expect(button.height).toBeGreaterThanOrEqual(44);
  }
  // The point between the two buttons is the bar, not what is scrolled beneath it.
  expect(b.x - (a.x + a.width)).toBeGreaterThan(0);
  const gap = { x: (a.x + a.width + b.x) / 2, y: a.y + a.height / 2 };
  const hit = await bar.evaluate((el, { x, y }) => {
    const found = document.elementFromPoint(x, y);
    return found !== null && el.contains(found) ? "bar" : String(found?.className ?? found);
  }, gap);
  expect(hit, "the gap between the buttons").toBe("bar");
  // The labels fit their buttons.
  for (const button of buttons) expect(await button.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // Clear of the bottom navigation.
  const nav = (await page.locator(".ui-bottom-nav").boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(nav.y);
  return { bar: box, buttons: [a, b] as const };
}

/**
 * A button label as laid out: its visible lines, and how far the furthest line's centre is off the button's
 * content centre (px). Characters are measured one by one, so aria-hidden marks (＋) count as text here.
 */
export async function labelLines(button: Locator): Promise<{ lines: string[]; offCentre: number }> {
  return button.evaluate((el) => {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const centre = rect.left + parseFloat(style.paddingLeft) + (rect.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)) / 2;
    const lines: { top: number; text: string; left: number; right: number }[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? "";
      for (let i = 0; i < text.length; i++) {
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const box = range.getBoundingClientRect();
        if (box.width === 0) continue;
        let line = lines.find((l) => Math.abs(l.top - box.top) < 4);
        if (!line) {
          line = { top: box.top, text: "", left: box.left, right: box.right };
          lines.push(line);
        }
        line.text += text[i];
        if (/\S/.test(text[i]!)) {
          line.left = Math.min(line.left, box.left);
          line.right = Math.max(line.right, box.right);
        }
      }
    }
    lines.sort((x, y) => x.top - y.top);
    const offCentre = Math.max(...lines.map((l) => Math.abs((l.left + l.right) / 2 - centre)));
    return { lines: lines.map((l) => l.text.trim()), offCentre };
  });
}

/**
 * The label is centred (each line within 2px of the centre) and breaks only between the given phrases: every line
 * is a run of whole phrases (Japanese has no spaces, so a break inside 「開始」 or 「再開」 reads as broken).
 */
export async function expectPhraseBreaks(button: Locator, phrases: string[]) {
  const { lines, offCentre } = await labelLines(button);
  expect(lines.join("").replace(/\s+/g, ""), "the whole label").toBe(phrases.join("").replace(/\s+/g, ""));
  for (const line of lines) {
    let rest = line.replace(/\s+/g, " ");
    let ok = true;
    while (rest.length > 0) {
      const next = phrases.find((phrase) => rest.startsWith(phrase.trim()) && phrase.trim().length > 0);
      if (!next) {
        ok = false;
        break;
      }
      rest = rest.slice(next.trim().length).trimStart();
    }
    expect(ok, `"${line}" of ${JSON.stringify(lines)} breaks inside a phrase`).toBe(true);
  }
  expect(offCentre, `${JSON.stringify(lines)} centred`).toBeLessThanOrEqual(2);
}
