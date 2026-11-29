import type { Page } from "@playwright/test";

/**
 * Spacing of tap targets (spec 14-2, decisions GAP-4). Two neighbouring
 * targets pass when the gap between their boxes is at least 8px, or when
 * their 44px hit areas (each box grown, centred, to at least 44×44) do not
 * overlap. Boxes that overlap fail unless one element is the other's ancestor
 * in the DOM (a visually hidden radio is measured as its label). Targets inside a fixed or sticky bar are compared
 * with each other only: where they sit over the scrolling content depends on
 * the scroll position, and that the content clears them is checked elsewhere.
 */

export const TAP_GAP_PX = 8;
export const HIT_AREA_PX = 44;

export type TapViolation = {
  a: string;
  b: string;
  gap: number;
  boxes: [Box, Box];
};
type Box = { left: number; top: number; right: number; bottom: number };

export async function tapSpacingViolations(page: Page, options: { exclude?: string } = {}): Promise<TapViolation[]> {
  return page.evaluate(
    ({ gapPx, hitPx, exclude }) => {
      const selector = [
        "a[href]",
        "button",
        "input:not([type=hidden])",
        "select",
        "textarea",
        "summary",
        "[role=button]",
        "[role=radio]",
        "[role=tab]",
        "[role=checkbox]",
        "[role=switch]",
        "[role=option]",
      ].join(",");
      type Target = {
        el: Element;
        name: string;
        box: { left: number; top: number; right: number; bottom: number };
        floating: boolean;
      };
      const describe = (el: Element) => {
        const text = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
        return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${el.className && typeof el.className === "string" ? `.${el.className.split(" ")[0]}` : ""} "${text}"`;
      };
      const floatingOf = (el: Element) => {
        for (let node: Element | null = el; node; node = node.parentElement) {
          const position = getComputedStyle(node).position;
          if (position === "fixed" || position === "sticky") return true;
        }
        return false;
      };
      const targets: Target[] = [];
      for (const raw of Array.from(document.querySelectorAll(selector))) {
        if (exclude && raw.closest(exclude)) continue;
        // A visually hidden input (a segmented option's radio) is tapped through its label.
        let el: Element = raw;
        const rect0 = raw.getBoundingClientRect();
        if (raw instanceof HTMLInputElement && (rect0.width <= 2 || rect0.height <= 2 || getComputedStyle(raw).opacity === "0")) {
          el = raw.closest("label") ?? (raw.id ? document.querySelector(`label[for="${raw.id}"]`) : null) ?? raw;
        }
        if (
          !(el as HTMLElement).checkVisibility?.({
            checkOpacity: true,
            checkVisibilityCSS: true,
          })
        )
          continue;
        if ((el as HTMLElement).closest("[inert], [aria-hidden=true]")) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 2 || rect.height <= 2) continue;
        if (targets.some((t) => t.el === el)) continue;
        const box = {
          left: rect.left + scrollX,
          top: rect.top + scrollY,
          right: rect.right + scrollX,
          bottom: rect.bottom + scrollY,
        };
        targets.push({ el, name: describe(el), box, floating: floatingOf(el) });
      }
      const grow = (box: Target["box"]) => {
        const w = Math.max(0, hitPx - (box.right - box.left)) / 2;
        const h = Math.max(0, hitPx - (box.bottom - box.top)) / 2;
        return {
          left: box.left - w,
          right: box.right + w,
          top: box.top - h,
          bottom: box.bottom + h,
        };
      };
      const EPS = 0.5;
      const overlaps = (a: Target["box"], b: Target["box"]) => a.left < b.right - EPS && b.left < a.right - EPS && a.top < b.bottom - EPS && b.top < a.bottom - EPS;
      const gapOf = (a: Target["box"], b: Target["box"]) => {
        const dx = Math.max(0, b.left - a.right, a.left - b.right);
        const dy = Math.max(0, b.top - a.bottom, a.top - b.bottom);
        return Math.hypot(dx, dy);
      };
      const violations: {
        a: string;
        b: string;
        gap: number;
        boxes: [Target["box"], Target["box"]];
      }[] = [];
      for (let i = 0; i < targets.length; i++) {
        for (let j = i + 1; j < targets.length; j++) {
          const [a, b] = [targets[i]!, targets[j]!];
          if (a.floating !== b.floating) continue;
          if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
          const gap = gapOf(a.box, b.box);
          if (gap >= gapPx - EPS) continue;
          if (!overlaps(a.box, b.box) && !overlaps(grow(a.box), grow(b.box))) continue;
          violations.push({
            a: a.name,
            b: b.name,
            gap: Math.round(gap * 10) / 10,
            boxes: [a.box, b.box],
          });
        }
      }
      return violations;
    },
    { gapPx: TAP_GAP_PX, hitPx: HIT_AREA_PX, exclude: options.exclude },
  );
}
