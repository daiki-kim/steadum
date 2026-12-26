import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { gsubFeatures, variationAxes } from "../../tests/support/woff2";

/**
 * STYLE-1 (PO, 2026-11-29): a quiet Linear/Tailscale-like finish. Colors,
 * layout and copy stay; these are the finish rules every stylesheet keeps
 * (DESIGN.md Creative direction / Tokens).
 */
const root = fileURLToPath(new URL("../../", import.meta.url));
const files = execFileSync("git", ["ls-files", "*.css"], { cwd: root, encoding: "utf8" })
  .split("\n")
  .filter(Boolean);
const sheets = files.map((file) => ({
  file,
  css: readFileSync(`${root}/${file}`, "utf8").replace(/\/\*[\s\S]*?\*\//g, ""),
}));
const tokensCss = readFileSync(new URL("./styles/tokens.css", import.meta.url), "utf8");
const componentsCss = sheets.find((s) => s.file === "src/ui/styles/components.css")!.css;
const layout = readFileSync(new URL("../app/layout.tsx", import.meta.url), "utf8");
const packageJson = readFileSync(new URL("../../package.json", import.meta.url), "utf8");

type Declaration = { file: string; property: string; value: string };

/** Every declaration of every sheet whose property name matches `property` (a regex source). */
function declarationsIn(list: { file: string; css: string }[], property: string): Declaration[] {
  const out: Declaration[] = [];
  const pattern = new RegExp(`(?:^|[;{\\s])(${property})\\s*:\\s*([^;}]+)`, "g");
  for (const { file, css } of list) {
    for (const match of css.matchAll(pattern)) out.push({ file, property: match[1]!, value: match[2]!.replace(/!important/, "").trim() });
  }
  return out;
}
const declarations = (property: string) => declarationsIn(sheets, property);

/** The custom properties of tokens.css, `--name` → value. */
function tokenValues(css: string): Map<string, string> {
  return new Map([...css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}
const tokens = tokenValues(tokensCss);

/** Splits on commas that are not inside parentheses (shadow layers, transition lists). */
function layers(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of value) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && depth === 0) {
      out.push(current.trim());
      current = "";
    } else current += char;
  }
  out.push(current.trim());
  return out.filter(Boolean);
}

// --- the rules, each a function so a violating example can be fed to it below ---

/** Weights above 600 (or bold/bolder) in font-weight, the font shorthand, or a --weight-* token. */
function heavyWeights(list: { file: string; css: string }[]): Declaration[] {
  const tooHeavy = (word: string) => /^(bold|bolder)$/.test(word) || (/^\d+$/.test(word) && Number(word) > 600);
  const weights = declarationsIn(list, "font-weight").filter(({ value }) => tooHeavy(value));
  // In `font: [style] [variant] [weight] size[/line-height] family`, a unitless integer word is the weight.
  const shorthand = declarationsIn(list, "font").filter(({ value }) => value.split(/\s+/).some(tooHeavy));
  const custom = declarationsIn(list, "--weight-[a-z-]+").filter(({ value }) => tooHeavy(value));
  return [...weights, ...shorthand, ...custom];
}

/** Outer shadows that are not a faint dark drop (`0 Npx Npx rgb(0 0 0 / N%)`): glows, halos, colored shadows. */
function glowingShadows(list: { file: string; css: string }[]): Declaration[] {
  const drop = /^0 \d+px \d+px rgb\(0 0 0 \/ \d+%\)$/;
  const bad: Declaration[] = [];
  for (const declaration of declarationsIn(list, "(?:-webkit-|-moz-)?box-shadow|text-shadow")) {
    if (declaration.value === "none") continue;
    // Inset layers of a box draw lines and bars; every other layer, each on its own, must be a dark drop.
    const isLine = (layer: string) => declaration.property.endsWith("box-shadow") && /\binset\b/.test(layer);
    if (layers(declaration.value).some((layer) => !isLine(layer) && !drop.test(layer))) bad.push(declaration);
  }
  for (const declaration of declarationsIn(list, "(?:-webkit-)?(?:backdrop-)?filter")) {
    for (const shadow of declaration.value.matchAll(/drop-shadow\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g)) {
      if (!drop.test(shadow[1]!.trim())) bad.push(declaration);
    }
  }
  return bad;
}

/** Radii above 10px (rem/em counted at 16px), and any percentage other than 50% (a circle). */
function largeRadii(list: { file: string; css: string }[]): Declaration[] {
  return declarationsIn(list, "border(?:-[a-z]+)*-radius").filter(({ value }) =>
    [...value.matchAll(/(\d*\.?\d+)(px|rem|em|%)/g)].some(([, n, unit]) => {
      if (unit === "%") return Number(n) !== 50;
      return Number(n) * (unit === "px" ? 1 : 16) > 10;
    }),
  );
}

/** Durations above 150ms in transitions, animations and --motion-* tokens. An infinite loop (a spinner) is a status, not a transition. */
function slowMotion(list: { file: string; css: string }[]): Declaration[] {
  const seconds = (value: string) =>
    [...value.matchAll(/(?:^|[\s,(])(\d*\.?\d+)(ms|s)\b/g)].map(([, n, unit]) => Number(n) / (unit === "ms" ? 1000 : 1));
  return declarationsIn(list, "transition(?:-duration)?|animation(?:-duration)?|--motion-[a-z-]+").filter(({ property, value }) =>
    layers(value).some((layer) => {
      if (property.startsWith("animation") && /\binfinite\b/.test(layer)) return false;
      return seconds(layer).some((s) => s > 0.15);
    }),
  );
}

/** WCAG relative luminance of `#rrggbb`. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}
/** A token's value with var() references followed to a hex color. */
function resolve(name: string): string {
  let value = tokens.get(name)!;
  for (let i = 0; i < 5 && value.startsWith("var("); i += 1) value = tokens.get(value.slice(4, -1).trim())!;
  return value;
}

const one = (css: string) => [{ file: "example.css", css }];

/** Declarations that use the workout (primary) accent directly (UX-8: meal areas take the area or meal accent). */
function workoutAccentIn(list: { file: string; css: string }[]): Declaration[] {
  return declarationsIn(list, "[a-z-]+").filter(({ value }) => /var\(--color-(primary|on-primary|workout|on-workout)\)/.test(value));
}

/** Every accent and on-accent token: the area accents, the brand and the state colours. */
const accentVar = /var\(--color-(?:on-)?(?:primary|secondary|tertiary|workout|meal|accent)\)/;
/**
 * UX-9 (PO): the parts every screen shares for secondary actions — outlined and text buttons, text
 * links, disclosure toggles, the focus ring, the loading spinner and the retrying state — are
 * neutral. Navigation items (the current place is an area mark) and the skip link (the brand) are not
 * secondary actions.
 */
function isNeutralPart(selector: string): boolean {
  if (/nav__link|skip-link/.test(selector)) return false;
  return /\.ui-button--(?:secondary|ghost)\b|(?:^|[\s>+~])a(?=$|[.:[\s])|link|__back\b|summary\b|\.ui-loading__spinner|--retrying\b|:focus/.test(selector);
}
/** Declarations in the rules of neutral parts (or any outline) that name an accent. */
function accentsOnNeutralParts(list: { file: string; css: string }[]): Declaration[] {
  const bad: Declaration[] = [];
  for (const { file, css } of list) {
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const neutral = selector!.split(",").some((part) => isNeutralPart(part.trim()));
      for (const declaration of declarationsIn([{ file, css: `{${body}}` }], "[a-z-]+")) {
        if (!accentVar.test(declaration.value)) continue;
        if (neutral || /^outline(?:-color)?$/.test(declaration.property)) bad.push({ ...declaration, file: `${file} ${selector!.trim()}` });
      }
    }
  }
  return bad;
}

/** Font weights written as a number instead of a --weight-* token (the token is the one switch, STYLE-2). */
function literalWeights(list: { file: string; css: string }[]): Declaration[] {
  const numeric = /(?:^|\s)(\d{3}|bold|bolder|lighter)(?:\s|$)/;
  const weights = declarationsIn(list, "font-weight").filter(({ value }) => !/^(var\(--weight-[a-z-]+\)|inherit|normal)$/.test(value));
  const shorthand = declarationsIn(list, "font").filter(({ value }) => numeric.test(value));
  return [...weights, ...shorthand];
}

/** `rgb(r g b …)`, `rgba(r, g, b, …)` and `#rrggbb` spellings of the accent colors outside tokens.css. */
function rawAccents(list: { file: string; css: string }[], accents: string[]): Declaration[] {
  const bad: Declaration[] = [];
  for (const hex of accents) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const pattern = new RegExp(`rgba?\\(\\s*${r}[\\s,]+${g}[\\s,]+${b}\\b|${hex}\\b`, "i");
    for (const declaration of declarationsIn(list, "[a-z-]+")) if (pattern.test(declaration.value)) bad.push(declaration);
  }
  return bad;
}

/** `color-mix(in srgb, a p%, b)` of two `#rrggbb` colors, as the browser computes it (gamma-encoded sRGB). */
function mix(a: string, b: string, percent: number): string {
  const p = percent / 100;
  const channel = (hex: string, i: number) => parseInt(hex.slice(i, i + 2), 16);
  return `#${[1, 3, 5].map((i) => Math.round(channel(a, i) * p + channel(b, i) * (1 - p)).toString(16).padStart(2, "0")).join("")}`;
}


/*
 * UI-3: the shared screen parts live in src/ui (components.css). A feature sheet may place one
 * (margins, gaps, alignment) but never draws its own or restyles the shared one: no back link,
 * badge, checkbox, notice, floating action or submit bar of its own, under any name.
 */
const SHARED_PARTS = ["backLink", "badge", "checkbox", "notice", "floatingAction", "submitBar", "page", "readState", "archiveSection", "listRow", "layout"] as const;
type SharedPart = (typeof SHARED_PARTS)[number];
/** The shared part's own classes (and their `__` elements), which only components.css styles. */
const UI_CLASSES: Record<SharedPart, RegExp> = {
  backLink: /\.ui-back-link(?:(?:--|__)[a-z0-9-]+)*(?![a-z0-9-])/,
  badge: /\.ui-badges?(?:(?:--|__)[a-z0-9-]+)*(?![a-z0-9-])/,
  checkbox: /\.ui-checkbox(?:(?:--|__)[a-z0-9-]+)*(?![a-z0-9-])/,
  notice: /\.ui-notice(?:(?:--|__)[a-z0-9-]+)*(?![a-z0-9-])/,
  floatingAction: /\.ui-floating-action(?:(?:--|__)[a-z0-9-]+)*(?![a-z0-9-])/,
  submitBar: /\.ui-submit-bar(?:(?:--|__)[a-z0-9-]+)*(?![a-z0-9-])/,
  // UI-4: the page frame (and its title), the read states ResourceView shows, the archive section.
  page: /\.ui-page(?:-title)?(?:(?:--|__)[a-z0-9-]+)*(?![a-z0-9-])/,
  readState: /\.ui-(?:loading|unavailable|empty)(?:(?:--|__)[a-z0-9-]+)*(?![a-z0-9-])/,
  archiveSection: /\.ui-archive-section(?:(?:--|__)[a-z0-9-]+)*(?![a-z0-9-])/,
  // UI-5: the list and its rows.
  listRow: /\.ui-list(?:-row)?(?:(?:--|__)[a-z0-9-]+)*(?![a-z0-9-])/,
  // UI-7: the page layouts (log, dashboard; the form layout is the page frame's modifier).
  layout: /\.ui-layout(?:(?:--|__)[a-z0-9-]+)*(?![a-z0-9-])/,
};
/** A word of a feature class name (between `-`, `__` or the ends) that names a shared part. */
const word = (words: string) => new RegExp(`(?:^|[-_])(?:${words})(?=$|[-_])`);
const PART_NAMES: Record<SharedPart, RegExp> = {
  backLink: word("back|back-?link|backlink"),
  badge: word("badges?|pills?|status-?chips?"),
  checkbox: word("check|checkbox|checks"),
  notice: /(?:^|[-_])(?:notice|hint|callout)(?=$|[-_])|(?:^|[-_])note$/,
  floatingAction: word("create|floating|floating-action|fab-button|primary"),
  submitBar: word("submit|submit-?bar|save-?bar|form-?bar|form-submit"),
  // A screen-level header or body stack (`.ex-header`, `.tp-stack`: the block itself, not a row's `__header`) or a title row.
  page: /^[a-z]+-(?:header|stack)(?:$|__title$)|(?:^|[-_])(?:page-?header|page-?title|title-?row)(?=$|[-_])/,
  readState: word("unavailable|loading|not-?found"),
  archiveSection: word("archive|archive-?section|archive-?controls"),
  // A block named as a row (`.ex-row`, `.wk-day-row__name`, `.x-list-item`), or one of the record blocks the rows replaced.
  // UI-9: and a list container named as the ones the rows replaced (`.ex-list`, `.ml-entries`, `.wk-day-list`), a whole block only:
  // a two-word block (`.wk-entry-list`, `.fd-serving-list`) is a list of another kind.
  listRow:
    /^(?:[a-z0-9-]*-)?(?:rows?|list-?rows?|list-?items?)(?=$|__|--)|^(?:ml-entry|body-record|wh-session)(?=$|__|--)|^[a-z0-9]+-(?:day-|template-)?(?:list|entries|records|sessions)$/,
  // UI-7: a block named as a layout (`.x-layout`, `.x-columns`), or one of the page grids the shared layouts replaced (whole blocks).
  layout: /(?:^|[-_])(?:layout|columns|page-?grid)(?=$|[-_])|^(?:goal-screen|body-screen|ml-targets|wk-day|td-grid|pg-layout)$/,
};

/** Declarations that draw a row or a list's surface: padding, a radius or a background. */
const rowSurface = /^(?:padding(?:-[a-z]+)*|border(?:-[a-z]+)*-radius|background(?:-[a-z]+)*)$/;

/**
 * The opening tags of `<List` and `<ListRow` in a source, each bounded to its own element: the tag ends at the
 * first `>` outside strings, comments and braces, so a prop holding JSX or an arrow (`actions={<Button …>}`)
 * stays inside it. `classNames` are the tag's own `className=` values (a nested element's are left out).
 */
function listTags(source: string): Array<{ tag: string; classNames: string[] }> {
  const out: Array<{ tag: string; classNames: string[] }> = [];
  for (const match of source.matchAll(/<(List(?:Row)?)\b/g)) {
    let depth = 0;
    const classNames: string[] = [];
    for (let i = match.index! + match[0].length; i < source.length; i++) {
      const char = source[i]!;
      if (char === '"' || char === "'" || char === "`") {
        i = source.indexOf(char, i + 1);
        if (i < 0) break;
      } else if (depth > 0 && source.startsWith("//", i)) i = source.indexOf("\n", i);
      else if (depth > 0 && source.startsWith("/*", i)) i = source.indexOf("*/", i) + 1;
      else if (char === "{") depth += 1;
      else if (char === "}") depth -= 1;
      else if (char === ">" && depth === 0) {
        out.push({ tag: match[1]!, classNames });
        break;
      } else if (depth === 0 && source.startsWith("className=", i) && /\s/.test(source[i - 1]!)) {
        const value = /^className=(?:"([^"]*)"|\{\s*"([^"]*)"\s*\}|\{\s*`([^`]*)`\s*\})/.exec(source.slice(i));
        if (value) classNames.push((value[1] ?? value[2] ?? value[3] ?? "").replace(/\$\{[^}]*\}/g, " "));
      }
      if (i < 0) break;
    }
  }
  return out;
}

/** Feature classes handed to the shared list or row (`className="…"`, `{"…"}` or a template's static words). */
function classNamesPassedToLists(sources: Array<{ file: string; source: string }>): Set<string> {
  const out = new Set<string>();
  for (const { source } of sources) {
    for (const { classNames } of listTags(source)) {
      for (const name of classNames.join(" ").split(/\s+/)) if (/^[a-z][a-z0-9_-]*$/.test(name) && !name.startsWith("ui-")) out.add(name);
    }
  }
  return out;
}

const PASSED_CLASSES = classNamesPassedToLists(
  execFileSync("git", ["ls-files", "src/*.tsx"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter((file) => file && !file.endsWith(".test.tsx"))
    .map((file) => ({ file, source: readFileSync(`${root}/${file}`, "utf8") })),
);

/** The classes of each selector's subject (its last compound), the element the rule draws. */
const subjectClasses = (selector: string) =>
  selector.split(",").flatMap((part) => [...(part.trim().split(/\s*[\s>+~]\s*/).at(-1) ?? "").matchAll(/\.([a-z][a-z0-9_-]*)/g)].map((m) => m[1]!));

/** The four sides of an `inset` shorthand (top, right, bottom, left), CSS's 1–4 value rules. */
function insetSides(value: string): [string, string, string, string] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of value.trim()) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (/\s/.test(char) && depth === 0) {
      if (current) parts.push(current);
      current = "";
    } else current += char;
  }
  if (current) parts.push(current);
  const [top = "auto", right = top, bottom = top, left = right] = parts;
  return [top, right, bottom, left];
}
/** A length small enough for a chip's vertical padding: 4px or less (0.25rem/em). */
const smallLength = (value: string) => {
  const match = /^(\d*\.?\d+)(px|rem|em)?\b/.exec(value.trim());
  if (!match) return false;
  const px = Number(match[1]) * (match[2] === "rem" || match[2] === "em" ? 16 : 1);
  return px <= 4;
};
/** A radius that draws a pill: the pill token or 99px/6rem and more. */
const pillRadius = (value: string) =>
  /var\(--radius-pill\)/.test(value) || [...value.matchAll(/(\d*\.?\d+)(px|rem|em)/g)].some(([, n, unit]) => Number(n) * (unit === "px" ? 1 : 16) >= 99);

/** Declarations that only place a part in its parent. */
const placement = /^(?:margin(?:-[a-z]+)*|gap|order|flex(?:-(?:grow|shrink|basis))?|justify-self|align-self|grid-(?:column|row|area))$/;
/**
 * Feature rules whose name reads like a part but that are not one, each with the reason. Settings'
 * status lines are error/result text in a live region, not a standing note (B-007, SEC-7).
 */
const NOT_PARTS: Record<string, string> = {
  "src/features/settings/delete-account.css .settings-delete__warning,\n.settings-delete__notice": "error-coloured status line of the delete flow",
  "src/features/settings/metabolism.css .settings-metabolism__basis,\n.settings-metabolism__notice": "the calculator's result and status lines",
  "src/features/settings/settings.css .settings-account__unavailable": "the Google account line's error text, not a read state",
  "src/features/meals/meals.css .ml-header": "the Meals day screen's own header (a day screen keeps its layout, UX-1)",
  "src/features/today/today.css .td-header": "the Today screen's own header (a dashboard keeps its layout, UX-5)",
  "src/features/today/today.css .td-grid > .td-records": "Today's records group (a Section lending its grid to the page, UX-5), not a list",
  "src/features/workouts/history/history.css .wh-list": "the history's wrapper around the shared list and its load-more button, not the list",
  "src/features/settings/settings.css .settings-layout": "Settings' two equal columns of cards (audit P4 keeps them), not a log or dashboard",
  "src/features/today/today.css .td-grid": "Today's own measured placement of its groups from 1024px on the dashboard layout (UX-5)",
};

/** Rules of feature sheets that draw one of the shared parts again (by name or by look), or restyle a shared one. */
function redefinedParts(
  list: { file: string; css: string }[],
  exceptions: Record<string, string> = NOT_PARTS,
  passed: Set<string> = PASSED_CLASSES,
): Array<{ file: string; part: SharedPart; why: string }> {
  const bad: Array<{ file: string; part: SharedPart; why: string }> = [];
  for (const { file, css } of list) {
    for (const [, rawSelector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = rawSelector!.trim();
      if (selector.startsWith("@")) continue;
      const own = [...selector.matchAll(/\.((?!ui-)[a-z][a-z0-9_-]*)/g)].map((m) => m[1]!);
      const found = declarationsIn([{ file, css: `{${body}}` }], "[a-z-]+");
      const visual = found.filter(({ property }) => !placement.test(property));
      const has = (property: RegExp, value: RegExp) => found.some((d) => property.test(d.property) && value.test(d.value));
      const value = (property: string) => found.filter((d) => d.property === property).at(-1)?.value;
      const nav = /var\(--bottom-nav-height\)/;
      const inset = value("inset") ? insetSides(value("inset")!) : null;
      // The bottom edge, however it is written: bottom, inset-block-end or the inset shorthand.
      const bottomEdge = [value("bottom"), value("inset-block-end"), inset?.[2]].filter(Boolean) as string[];
      const navBottom = bottomEdge.some((edge) => nav.test(edge));
      // A left edge pinned to a length (a bar across the width), not auto.
      const leftEdge = [value("left"), value("inset-inline-start"), inset?.[3], value("inset-inline")?.split(/\s+/)[0]].filter(Boolean) as string[];
      const pinnedLeft = leftEdge.some((edge) => edge !== "auto");
      const smallPadding =
        found.some((d) => /^padding(?:-top|-block|-block-start)?$/.test(d.property) && smallLength(d.value));
      const pill = found.some((d) => /^border(?:-[a-z]+)*-radius$/.test(d.property) && pillRadius(d.value));
      const looks: Record<SharedPart, boolean> = {
        backLink: false,
        badge: pill && (smallPadding || has(/^text-transform$/, /uppercase/)),
        checkbox: has(/^accent-color$/, /./) || (/type=["']?checkbox/.test(selector) && visual.length > 0),
        notice: has(/^box-shadow$/, /^inset 3px 0 0 /) || has(/^border-(?:left|inline-start)(?:-width)?$/, /^3px\b/),
        floatingAction: has(/^position$/, /^fixed$/) && navBottom && !pinnedLeft,
        submitBar: has(/^position$/, /^sticky$/) && navBottom,
        page: false,
        readState: false,
        archiveSection: false,
        // Surface tiles are everywhere (figures, macros, set rows of the session): a row copy is caught by its name.
        listRow: false,
        // UI-7: the log's 2:3 (or a 3:2) page columns, however written (`2fr 3fr`, `minmax(0, 3fr) minmax(0, 2fr)`).
        layout: has(/^grid-template-columns$/, /\b2fr\b.*\b3fr\b|\b3fr\b.*\b2fr\b/),
      };
      for (const part of SHARED_PARTS) {
        // The frame's spacing is what keeps every title at one place: no feature rule changes it, placement included.
        // The gap between rows is the list's own spacing (one for every list), not a placement.
        const restyles = part === "page" || part === "layout" ? found.length > 0 : part === "listRow" ? visual.length > 0 || found.some((d) => d.property === "gap") : visual.length > 0;
        // A container named as a list draws the list's spacing too (its gap is the list's own, as for `.ui-list`).
        const named = part === "listRow" ? restyles : visual.length > 0;
        // UI-9: a class passed into List or ListRow (className) draws the shared list or row when it paints its surface.
        const passedRestyle = part === "listRow" && subjectClasses(selector).some((name) => passed.has(name)) && found.some((d) => rowSurface.test(d.property));
        const why = (UI_CLASSES[part].test(selector) && restyles) || passedRestyle
          ? "restyles the shared part"
          : // A layout is the rule's subject itself: cards inside a feature's own columns are not the columns.
            (part === "layout" ? subjectClasses(selector).filter((name) => !name.startsWith("ui-")) : own).some((name) => PART_NAMES[part].test(name)) && named
            ? "named as the part"
            : looks[part]
              ? "drawn like the part"
              : null;
        if (why && !(`${file} ${selector}` in exceptions)) bad.push({ file: `${file} ${selector}`, part, why });
      }
    }
  }
  return bad;
}

const accentNames = ["--color-primary", "--color-secondary", "--color-tertiary", "--color-error"];
const surfaceNames = [...tokens.keys()].filter((name) => name === "--color-bg" || name.startsWith("--color-surface"));

describe("style contract", () => {
  it("reads every tracked stylesheet", () => {
    expect(files).toContain("src/ui/styles/components.css");
    expect(files.length).toBeGreaterThan(10);
  });

  it("uses one Inter family for headings and body (no Space Grotesk)", () => {
    expect(layout).not.toMatch(/space-grotesk/i);
    expect(packageJson).not.toMatch(/space-grotesk/i);
    expect(tokensCss).not.toMatch(/Space Grotesk/);
    expect(tokens.get("--font-display-stack")).toBe("var(--font-body-stack)");
  });

  it("keeps weights at 600 or below", () => {
    expect(heavyWeights(sheets)).toEqual([]);
    expect([...tokens].filter(([name]) => name.startsWith("--weight-")).length).toBeGreaterThan(0);
  });

  it("catches a heavy weight in font-weight, the font shorthand and a --weight-* token", () => {
    expect(heavyWeights(one(".x { font-weight: 650; }"))).toHaveLength(1);
    expect(heavyWeights(one(".x { font-weight: bold; }"))).toHaveLength(1);
    expect(heavyWeights(one(".x { font: 700 1rem/1.2 Inter, sans-serif; }"))).toHaveLength(1);
    expect(heavyWeights(one(":root { --weight-heavy: 800; }"))).toHaveLength(1);
    expect(heavyWeights(one(".x { font: inherit; font-weight: 600; }"))).toEqual([]);
  });

  it("sets tabular figures on the whole page", () => {
    expect(componentsCss).toMatch(/html\s*\{[^}]*font-variant-numeric:\s*tabular-nums/);
  });

  it("has no glow, glass or decorative gradient", () => {
    expect(tokensCss).not.toMatch(/--glow|--glass/);
    for (const { file, css } of sheets) expect(css, file).not.toMatch(/--glow|--glass|radial-gradient/);
    expect(glowingShadows(sheets)).toEqual([]);
  });

  it("catches a glow in any shadow layer, a text shadow and a drop-shadow filter", () => {
    expect(glowingShadows(one(".x { box-shadow: 0 0 32px rgb(202 253 0 / 18%); }"))).toHaveLength(1);
    expect(glowingShadows(one(".x { box-shadow: inset 0 0 0 1px red, 0 0 24px rgb(202 253 0 / 30%); }"))).toHaveLength(1);
    expect(glowingShadows(one(".x { text-shadow: 0 0 8px rgb(0 244 254 / 50%); }"))).toHaveLength(1);
    expect(glowingShadows(one(".x { filter: drop-shadow(0 0 12px rgb(202 253 0 / 40%)); }"))).toHaveLength(1);
    expect(glowingShadows(one(".x { box-shadow: inset 0 -2px 0 var(--color-primary), 0 8px 24px rgb(0 0 0 / 35%); }"))).toEqual([]);
  });

  it("keeps radii between 6px and 10px (circles are written 50%; pills only through --radius-pill)", () => {
    expect(tokens.get("--radius-control")).toBe("6px");
    expect(tokens.get("--radius-card")).toBe("8px");
    expect(tokens.get("--radius-panel")).toBe("10px");
    expect(largeRadii(sheets)).toEqual([]);
  });

  it("catches a large radius in px, rem, em and a percentage other than a circle", () => {
    expect(largeRadii(one(".x { border-radius: 24px; }"))).toHaveLength(1);
    expect(largeRadii(one(".x { border-radius: 1rem; }"))).toHaveLength(1);
    expect(largeRadii(one(".x { border-top-left-radius: 0.75em; }"))).toHaveLength(1);
    expect(largeRadii(one(".x { border-radius: 30%; }"))).toHaveLength(1);
    expect(largeRadii(one(".x { border-radius: 50%; } .y { border-radius: 0.5rem; }"))).toEqual([]);
  });

  it("separates surfaces with a faint 1px line token", () => {
    expect(tokens.get("--color-line")).toMatch(/^rgb\(255 255 255 \/ ([6-9]|10)%\)$/);
  });

  it("draws input boundaries at 3:1 or more against every surface (WCAG 1.4.11)", () => {
    const line = resolve("--color-input-line");
    expect(line).toMatch(/^#[0-9a-f]{6}$/);
    const surfaces = [...tokens.keys()].filter((name) => name === "--color-bg" || name.startsWith("--color-surface"));
    expect(surfaces.length).toBeGreaterThanOrEqual(5);
    for (const surface of surfaces) {
      expect(contrast(line, resolve(surface)), surface).toBeGreaterThanOrEqual(3);
    }
    expect(componentsCss).toMatch(/\.ui-field__input\s*\{[^}]*box-shadow:\s*inset 0 0 0 1px var\(--color-input-line\)/);
  });

  it("keeps transitions short (150ms or less)", () => {
    expect(slowMotion(sheets)).toEqual([]);
    expect(slowMotion([{ file: "tokens.css", css: tokensCss }])).toEqual([]);
  });

  it("catches a slow transition in s or ms, a duration property, an animation and a --motion-* token", () => {
    expect(slowMotion(one(".x { transition: color 0.3s ease; }"))).toHaveLength(1);
    expect(slowMotion(one(".x { transition: color 300ms ease; }"))).toHaveLength(1);
    expect(slowMotion(one(".x { transition-duration: 200ms; }"))).toHaveLength(1);
    expect(slowMotion(one(".x { animation: fade 400ms ease-out; }"))).toHaveLength(1);
    expect(slowMotion(one(":root { --motion-slow: 250ms; }"))).toHaveLength(1);
    expect(slowMotion(one(".x { transition: color 120ms ease 0s; animation: spin 0.8s linear infinite; }"))).toEqual([]);
  });

  it("loads Inter 4 variable (the font of linear.app) with the cv01, ss03 and zero features and the opsz axis", () => {
    const src = layout.match(/localFont\(\{\s*src:\s*"([^"]+)"/)?.[1];
    expect(src).toBe("../../node_modules/inter-ui/variable-latin/InterVariable-subset.woff2");
    const file = readFileSync(new URL(src!, new URL("../app/", import.meta.url)));
    expect([...gsubFeatures(file)]).toEqual(expect.arrayContaining(["cv01", "ss03", "zero", "tnum"]));
    expect(variationAxes(file).sort()).toEqual(["opsz", "wght"]);
    expect(JSON.parse(packageJson).dependencies["inter-ui"]).toBe("4.1.1");
    expect(packageJson).not.toMatch(/@fontsource/);
  });

  it("reads font features through a token that matches linear.app (cv01, ss03; zero in tables)", () => {
    expect(tokens.get("--font-features")).toBe('"cv01", "ss03"');
    expect(tokens.get("--font-features-table")).toBe('"cv01", "ss03", "zero"');
    expect(componentsCss).toMatch(/html\s*\{[^}]*font-feature-settings:\s*var\(--font-features\)/);
    expect(componentsCss).toMatch(/table\s*\{[^}]*font-feature-settings:\s*var\(--font-features-table\)/);
    expect(declarations("font-feature-settings").filter(({ value }) => !value.startsWith("var(--font-features"))).toEqual([]);
  });

  it("uses linear.app's weights (400, 510, 590) and heading tracking (-0.022em) from tokens", () => {
    expect(tokens.get("--weight-regular")).toBe("400");
    expect(tokens.get("--weight-medium")).toBe("510");
    expect(tokens.get("--weight-strong")).toBe("590");
    expect(tokens.get("--tracking-heading")).toBe("-0.022em");
    expect(componentsCss).toMatch(/h1,\s*h2,\s*h3\s*\{[^}]*letter-spacing:\s*var\(--tracking-heading\)/);
    expect(literalWeights(sheets)).toEqual([]);
  });

  it("catches a number weight in font-weight and the font shorthand", () => {
    expect(literalWeights(one(".x { font-weight: 600; }"))).toHaveLength(1);
    expect(literalWeights(one(".x { font-weight: bold; }"))).toHaveLength(1);
    expect(literalWeights(one(".x { font: 500 1rem/1.2 sans-serif; }"))).toHaveLength(1);
    expect(literalWeights(one(".x { font: inherit; font-weight: var(--weight-strong); } .y { font-weight: normal; }"))).toEqual([]);
  });

  it("falls back to a Japanese system font before any generic or western system font", () => {
    const stack = layers(tokens.get("--font-body-stack")!);
    expect(stack.slice(0, 2)).toEqual(["var(--font-body)", '"Inter Variable"']);
    const japanese = stack.findIndex((family) => /Hiragino Sans/.test(family));
    const western = stack.findIndex((family) => /SF Pro|-apple-system|BlinkMacSystemFont|system-ui|Segoe UI|Roboto|sans-serif/.test(family));
    expect(japanese).toBeGreaterThan(1);
    expect(western).toBeGreaterThan(japanese);
    expect(stack.at(-1)).toBe("sans-serif");
  });

  it("keeps every accent readable as text (4.5:1) on every surface, and the primary button's text on its fill", () => {
    expect(surfaceNames).toHaveLength(5);
    for (const accent of accentNames) {
      for (const surface of surfaceNames) {
        expect(contrast(resolve(accent), resolve(surface)), `${accent} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(contrast(resolve("--color-on-primary"), resolve("--color-primary"))).toBeGreaterThanOrEqual(4.5);
  });

  it("draws the focus ring at 3:1 or more on every surface", () => {
    for (const surface of surfaceNames) {
      expect(contrast(resolve("--focus-ring-color"), resolve(surface)), surface).toBeGreaterThanOrEqual(3);
    }
  });

  it("keeps every heatmap level mark at 3:1 or more on the card, one step apart from the next, in each map's area accent (UX-7, UX-8)", () => {
    const heatmap = sheets.find((s) => s.file === "src/features/heatmap/heatmap.css")!.css;
    // Workouts in the workout accent (green), meals in the meal accent (sky blue): the areas' own colours (UX-8).
    const tones = [...heatmap.matchAll(/(\.hm(?:\[data-kind="([a-z]+)"\])?)\s*\{[^}]*--hm-tone:\s*([^;]+);/g)].map(([, , kind, tone]) => [kind ?? "default", tone]);
    expect(tones).toEqual([
      ["default", "var(--color-workout)"],
      ["meals", "var(--color-meal)"],
    ]);
    expect(resolve("--color-workout")).toBe(resolve("--color-primary"));
    expect(resolve("--color-meal")).toBe(resolve("--color-secondary"));
    const levels = [...heatmap.matchAll(/\[data-level="(\d)"\] > \.hm__mark \{([^}]*)\}/g)];
    expect(levels.map(([, level]) => level)).toEqual(["1", "2", "3", "4"]);
    // Shade only: no level sets its own size (UX-7).
    for (const [, level, body] of levels) expect(body, `level ${level}`).not.toMatch(/\b(width|height)\s*:/);
    for (const tone of ["--color-workout", "--color-meal"]) {
      const colors = levels.map(([, level, body]) => {
        const background = body!.match(/background:\s*([^;]+);/)![1]!;
        const share = background.match(/color-mix\(in srgb, var\(--hm-tone\) (\d+)%, var\((--color-[a-z-]+)\)\)/);
        if (!share) expect(background, `level ${level}`).toBe("var(--hm-tone)");
        return share ? mix(resolve(tone), resolve(share[2]!), Number(share[1])) : resolve(tone);
      });
      for (const [i, color] of colors.entries()) {
        expect(contrast(color, resolve("--color-surface-low")), `${tone} level ${i + 1} on the card`).toBeGreaterThanOrEqual(3);
        // Neighbouring levels are told apart by shade alone: each a visible step brighter than the one below.
        if (i > 0) expect(contrast(color, colors[i - 1]!), `${tone} level ${i + 1} against level ${i}`).toBeGreaterThanOrEqual(1.4);
      }
    }
  });

  /*
   * UX-8 (PO): workouts are green, meals sky blue. The shared parts take the area accent
   * (--color-accent, green by default), and a meal area (.ui-area--meal) switches it to the meal
   * accent, whose filled button carries dark text at 4.5:1 or more.
   */
  it("gives the meal accent a dark text colour at 4.5:1 on its fill, as the primary has (UX-8)", () => {
    expect(contrast(resolve("--color-on-meal"), resolve("--color-meal"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(resolve("--color-on-workout"), resolve("--color-workout"))).toBeGreaterThanOrEqual(4.5);
    expect(resolve("--color-accent")).toBe(resolve("--color-workout"));
    expect(resolve("--color-on-accent")).toBe(resolve("--color-on-workout"));
  });

  it("switches the area accent to the meal accent inside a meal area (UX-8)", () => {
    const area = componentsCss.match(/\.ui-area--meal\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(area).toMatch(/--color-accent:\s*var\(--color-meal\)/);
    expect(area).toMatch(/--color-on-accent:\s*var\(--color-on-meal\)/);
    // The shared parts that mark an area read the area accent, not the primary.
    for (const selector of [".ui-button--primary", '.ui-nav__link[aria-current="page"]', ".ui-segment__option.is-selected", ".ui-save-status--saved"]) {
      const bodies = [...componentsCss.matchAll(/([^{}]+)\{([^}]*)\}/g)]
        .filter(([, sel]) => sel!.split(",").some((s) => s.trim().endsWith(selector)))
        .map(([, , body]) => body!)
        .join(";");
      const save = sheets.find((s) => s.file === "src/ui/save/save.css")!.css;
      const all = selector.startsWith(".ui-save") ? [...save.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter(([, sel]) => sel!.trim() === selector).map(([, , b]) => b).join(";") : bodies;
      expect(all, selector).toMatch(/var\(--color-accent\)/);
      expect(all, selector).not.toMatch(/var\(--color-primary\)|var\(--color-on-primary\)/);
    }
  });

  it("never uses the workout accent in the meal features' stylesheets (UX-8)", () => {
    const mealSheets = sheets.filter((s) => /^src\/features\/(meals|foods|menus)\//.test(s.file));
    expect(mealSheets.map((s) => s.file).sort()).toEqual(["src/features/foods/foods.css", "src/features/meals/meals.css", "src/features/menus/menus.css"]);
    expect(workoutAccentIn(mealSheets)).toEqual([]);
    expect(workoutAccentIn(one(".x { color: var(--color-primary); }"))).toHaveLength(1);
    expect(workoutAccentIn(one(".x { background: color-mix(in srgb, var(--color-workout) 12%, transparent); }"))).toHaveLength(1);
    expect(workoutAccentIn(one(".x { color: var(--color-accent); }"))).toEqual([]);
  });

  it("tints with the accent tokens (color-mix), never a copied rgb() or hex of an accent", () => {
    const accents = accentNames.filter((name) => name !== "--color-error").map(resolve);
    const others = sheets.filter((s) => s.file !== "src/ui/styles/tokens.css");
    expect(rawAccents(others, accents)).toEqual([]);
    const [primary] = accents;
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(primary!.slice(i, i + 2), 16));
    expect(rawAccents(one(`.x { background: rgb(${r} ${g} ${b} / 12%); }`), accents)).toHaveLength(1);
    expect(rawAccents(one(`.x { color: rgba(${r}, ${g}, ${b}, 0.5); }`), accents)).toHaveLength(1);
    expect(rawAccents(one(`.x { border-color: ${primary}; }`), accents)).toHaveLength(1);
    expect(rawAccents(one(".x { background: color-mix(in srgb, var(--color-primary) 12%, transparent); }"), accents)).toEqual([]);
  });

  /*
   * UX-9 (PO, 2026-11-29): accents mark the areas, the primary action and states only. Outlined
   * buttons, text links, the focus ring and the spinner are neutral on every screen.
   */
  it("draws secondary buttons, links, disclosure toggles, the spinner and the focus ring without an accent (UX-9)", () => {
    expect(accentsOnNeutralParts(sheets)).toEqual([]);
    for (const name of ["--focus-ring-color", "--color-link", "--color-link-underline"]) {
      expect(tokens.get(name), name).not.toMatch(accentVar);
      const value = resolve(name);
      expect(value, name).toMatch(/^#[0-9a-f]{6}$/);
      for (const accent of accentNames) expect(value, `${name} is not ${accent}`).not.toBe(resolve(accent));
    }
    const secondary = componentsCss.match(/\.ui-button--secondary\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(secondary).toMatch(/color:\s*var\(--color-text\)/);
    expect(secondary).toMatch(/box-shadow:\s*inset 0 0 0 1px var\(--color-line-strong\)/);
    expect(componentsCss).toMatch(/\.ui-loading__spinner\s*\{[^}]*border-top-color:\s*var\(--color-text-muted\)/);
  });

  it("keeps the neutral focus ring at 3:1 and link text at 4.5:1 on every surface (UX-9)", () => {
    for (const surface of surfaceNames) {
      expect(contrast(resolve("--focus-ring-color"), resolve(surface)), `ring on ${surface}`).toBeGreaterThanOrEqual(3);
      expect(contrast(resolve("--color-link"), resolve(surface)), `link on ${surface}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(resolve("--color-text-muted"), resolve(surface)), `spinner on ${surface}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("catches an accent on a secondary button, a link, a summary, the spinner, a focus rule and an outline (UX-9)", () => {
    expect(accentsOnNeutralParts(one(".ui-button--secondary { color: var(--color-secondary); }"))).toHaveLength(1);
    expect(accentsOnNeutralParts(one(".x .ui-button--ghost:hover { color: var(--color-accent); }"))).toHaveLength(1);
    expect(accentsOnNeutralParts(one(".pg-table tbody th a { color: var(--color-secondary); }"))).toHaveLength(1);
    expect(accentsOnNeutralParts(one(".wh-session__date a:hover { color: var(--color-primary); }"))).toHaveLength(1);
    expect(accentsOnNeutralParts(one(".settings-metabolism__link { color: var(--color-primary); }"))).toHaveLength(1);
    expect(accentsOnNeutralParts(one(".body-screen__back { color: var(--color-meal); }"))).toHaveLength(1);
    expect(accentsOnNeutralParts(one(".wp-table summary { color: var(--color-secondary); }"))).toHaveLength(1);
    expect(accentsOnNeutralParts(one(".ui-loading__spinner { border-top-color: var(--color-secondary); }"))).toHaveLength(1);
    expect(accentsOnNeutralParts(one(".ui-save-status--retrying { color: var(--color-secondary); }"))).toHaveLength(1);
    expect(accentsOnNeutralParts(one(".x:focus-visible { outline-color: var(--color-workout); }"))).toHaveLength(1);
    expect(accentsOnNeutralParts(one(".x { outline: 2px solid var(--color-secondary); }"))).toHaveLength(1);
    expect(accentsOnNeutralParts(one(".x { background: color-mix(in srgb, var(--color-accent) 12%, transparent); }"))).toEqual([]);
    expect(accentsOnNeutralParts(one('.ui-nav__link[aria-current="page"] { color: var(--color-accent); } .ui-skip-link { background: var(--color-primary); }'))).toEqual([]);
    expect(accentsOnNeutralParts(one(".ui-button--primary { background: var(--color-accent); } .badge { color: var(--color-tertiary); }"))).toEqual([]);
  });
  it("draws the shared screen parts only in src/ui: feature sheets place them but never redefine them (UI-3)", () => {
    const featureSheets = sheets.filter((s) => s.file.startsWith("src/features/"));
    expect(featureSheets.length).toBeGreaterThan(8);
    expect(redefinedParts(featureSheets)).toEqual([]);
    // Every exception is needed: without the list, the real sheets flag exactly those selectors.
    expect([...new Set(redefinedParts(featureSheets, {}).map((d) => d.file))].sort()).toEqual(Object.keys(NOT_PARTS).sort());
    // Every exception still names a rule that exists (no stale entry hides a later copy).
    for (const where of Object.keys(NOT_PARTS)) {
      const [file, ...selector] = where.split(" ");
      expect(featureSheets.find((sheet) => sheet.file === file)?.css, where).toContain(`${selector.join(" ")} {`);
    }
    for (const part of [".ui-back-link", ".ui-badge", ".ui-checkbox", ".ui-notice", ".ui-floating-action", ".ui-submit-bar"]) {
      expect(componentsCss, part).toMatch(new RegExp(`\\${part}\\s*\\{`));
    }
  });

  it("catches a feature back link, badge, checkbox, notice, floating action and submit bar: legacy, renamed, restyled or copied (UI-3)", () => {
    const partsOf = (css: string) => [...new Set(redefinedParts(one(css)).map((d) => d.part))];
    const cases: Array<[SharedPart, string]> = [
      // Every class the audit lists (G2, G9, P7), as it was written.
      ...[".ex-back", ".fd-back", ".tp-back", ".wk-back", ".wp-back", ".goal-screen__back", ".body-screen__back"].map((sel) => ["backLink", `${sel} { color: var(--color-text-muted); }`] as [SharedPart, string]),
      ...[".ex-badge", ".fd-badge", ".tp-badge", ".wk-badge", ".ml-badge", ".fd-badge--own"].map((sel) => ["badge", `${sel} { padding: 2px 8px; }`] as [SharedPart, string]),
      ...[".ex-check", ".fd-check", ".tp-check input"].map((sel) => ["checkbox", `${sel} { cursor: pointer; }`] as [SharedPart, string]),
      ...[".ex-notice", ".fd-notice", ".tp-notice", ".tp-hint", ".wp-hint", ".wk-notice", ".wp-note"].map((sel) => ["notice", `${sel} { color: var(--color-text-muted); }`] as [SharedPart, string]),
      ...[".ex-create", ".fd-create", ".tp-create", ".wk-primary"].map((sel) => ["floatingAction", `${sel} { z-index: 25; }`] as [SharedPart, string]),
      ...[".ex-form__submit", ".fd-form__submit", ".ml-form__submit", ".goal-form__submit"].map((sel) => ["submitBar", `${sel} { display: flex; }`] as [SharedPart, string]),
      // One renamed copy per part.
      ["backLink", ".ex-backlink { color: var(--color-link); }"],
      ["badge", ".x-pill { color: var(--color-text-muted); }"],
      ["checkbox", ".ex-checkbox { min-height: var(--tap-target); }"],
      ["notice", ".x-callout { padding: 12px 16px; }"],
      ["floatingAction", ".x-fab-button { position: fixed; }"],
      ["submitBar", ".goal-form-submit { display: flex; }"],
      // The same look under a neutral name.
      ["badge", ".x-status { padding: 2px 10px; border-radius: var(--radius-pill); }"],
      ["badge", ".x-tagline { border-radius: var(--radius-pill); text-transform: uppercase; }"],
      ["checkbox", ".x-filter input { accent-color: var(--color-accent); }"],
      ["checkbox", '.x-filter input[type="checkbox"] { width: 20px; }'],
      ["notice", ".x-box { box-shadow: inset 3px 0 0 var(--color-tertiary); }"],
      ["notice", ".x-box { border-left: 3px solid var(--color-tertiary); }"],
      ["floatingAction", ".x-go { position: fixed; right: 16px; bottom: calc(var(--bottom-nav-height) + 16px); }"],
      ["submitBar", ".x-save { position: sticky; bottom: calc(var(--bottom-nav-height) + 8px); }"],
      // Restyling the shared part from a feature sheet, its elements and descendants included.
      ["badge", ".ex-list .ui-badge { background: red; }"],
      ["badge", ".x .ui-badges { flex-wrap: nowrap; }"],
      ["backLink", ".fd-page .ui-back-link { text-decoration: none; }"],
      ["backLink", ".x .ui-back-link__text { color: red; }"],
      ["checkbox", ".x .ui-checkbox input { width: 24px; }"],
      ["notice", ".mn-unsent > .ui-notice__body { display: grid; }"],
      ["floatingAction", ".x .ui-floating-action { box-shadow: none; }"],
      ["submitBar", ".x .ui-submit-bar__state { color: red; }"],
      // Modifiers of the shared parts, one per part.
      ["backLink", ".x .ui-back-link--quiet { color: red; }"],
      ["badge", ".x .ui-badge--accent { color: red; }"],
      ["badge", ".ui-badge--archived { background: none; }"],
      ["checkbox", ".x .ui-checkbox--large { min-height: 0; }"],
      ["notice", ".x .ui-notice--alert { background: red; }"],
      ["notice", ".ui-notice--plain { color: red; }"],
      ["floatingAction", ".x .ui-floating-action--secondary { box-shadow: none; }"],
      ["submitBar", ".x .ui-submit-bar--wide { padding: 0; }"],
      // Other spellings of the looks.
      ["badge", ".x-status { padding: 2px 10px; border-radius: 999px; }"],
      ["badge", ".x-status { padding: 0.125rem 0.5rem; border-radius: var(--radius-pill); }"],
      ["floatingAction", ".x-go { position: fixed; inset: auto 16px calc(var(--bottom-nav-height) + 16px) auto; }"],
      ["floatingAction", ".x-go { position: fixed; left: auto; right: 16px; bottom: calc(var(--bottom-nav-height) + 16px); }"],
      ["submitBar", ".x-save { position: sticky; inset-block-end: calc(var(--bottom-nav-height) + 8px); }"],
    ];
    for (const [part, css] of cases) expect(partsOf(css), css).toContain(part);
    // Placing a shared part, other pills (a bar), action bars of several buttons and the session's own sticky bar are fine.
    expect(partsOf(".mn-item__badge { margin-left: 8px; } .x .ui-badge { margin: 0; } .wk-day-row__meta .ui-badge { margin-right: 6px; }")).toEqual([]);
    expect(partsOf(".ml-bar { height: 6px; border-radius: var(--radius-pill); } .wk-actionbar { position: sticky; bottom: 16px; }")).toEqual([]);
    expect(partsOf(".td-actions { position: fixed; right: 16px; left: 16px; bottom: calc(var(--bottom-nav-height) + 16px); }")).toEqual([]);
    expect(partsOf(".x-bar { position: fixed; inset: auto 16px calc(var(--bottom-nav-height) + 16px) 16px; }")).toEqual([]);
    expect(partsOf(".ui-badgesque { color: red; } .x .ui-noticeboard { color: red; }")).toEqual([]);
    expect(partsOf(".ex-tag { border-radius: var(--radius-control); } .ex-tags { display: flex; }")).toEqual([]);
  });

  it("draws the page frame, the read states and the archive section only in src/ui (UI-4)", () => {
    for (const part of [".ui-page", ".ui-page__header", ".ui-page__body", ".ui-archive-section__body", ".ui-loading", ".ui-unavailable", ".ui-empty"]) {
      expect(componentsCss, part).toMatch(new RegExp(`\\${part}\\s*[{,]`));
    }
  });

  it("catches a feature page header, title row, body stack, read state or archive section: legacy, renamed or restyled (UI-4)", () => {
    const partsOf = (css: string, file = "example.css") => [...new Set(redefinedParts([{ file, css }]).map((d) => d.part))];
    const cases: Array<[SharedPart, string]> = [
      // Every class the frame replaced (audit P1, G3), as it was written.
      ...[".ex-header", ".fd-header", ".tp-header", ".ex-header__title", ".fd-header__title", ".tp-header__title", ".ex-stack", ".tp-stack"].map(
        (sel) => ["page", `${sel} { display: flex; }`] as [SharedPart, string],
      ),
      ...[".ex-archive", ".fd-archive", ".tp-archive", ".mn-archive"].map((sel) => ["archiveSection", `${sel} { display: grid; }`] as [SharedPart, string]),
      // One renamed copy per part.
      ["page", ".x-page-header { display: flex; }"],
      ["page", ".x-title-row { justify-content: space-between; }"],
      ["readState", ".x-unavailable { padding: 28px 24px; }"],
      ["readState", ".x-not-found { padding: 28px 24px; }"],
      ["archiveSection", ".x-archive-controls { display: grid; }"],
      // Restyling the shared part from a feature sheet, its elements and modifiers included.
      ["page", ".x .ui-page__header { justify-content: flex-start; }"],
      ["page", ".ui-page__body { gap: 24px; }"],
      ["page", ".x .ui-page__header { margin-bottom: 0; }"],
      ["page", ".x .ui-page-title { font-size: 2rem; }"],
      ["page", ".ui-page--wide { max-width: none; }"],
      ["readState", ".x .ui-unavailable { padding: 0; }"],
      ["readState", ".x .ui-loading__spinner { border-color: red; }"],
      ["readState", ".x .ui-empty__title { font-size: 2rem; }"],
      ["archiveSection", ".x .ui-archive-section__actions { display: block; }"],
    ];
    for (const [part, css] of cases) expect(partsOf(css), css).toContain(part);
    // Placing them, a row header inside a list and the page error (a save part) are fine.
    expect(partsOf(".wk-entry__head { display: flex; justify-content: space-between; } .x .ui-badge { margin: 0; }")).toEqual([]);
    expect(partsOf(".ui-page-error { margin: 0; } .goal-past__empty { color: red; } .x .ui-archive-section { grid-column: 2; }")).toEqual([]);
    // An exception is one selector of one sheet: the same header in another sheet, or another rule, is still caught.
    expect(partsOf(".td-header { display: flex; }", "src/features/today/today.css")).toEqual([]);
    expect(partsOf(".td-header { display: flex; }", "src/features/meals/meals.css")).toEqual(["page"]);
    expect(partsOf(".x .ui-page__header { gap: 0; }", "src/features/today/today.css")).toEqual(["page"]);
  });

  it("draws the list and its rows only in src/ui (UI-5)", () => {
    for (const part of [".ui-list", ".ui-list--columns", ".ui-list-row", ".ui-list-row__target", ".ui-list-row__title", ".ui-list-row__meta", ".ui-list-row__actions"]) {
      expect(componentsCss, part).toMatch(new RegExp(`\\${part}\\s*[{,]`));
    }
  });

  it("catches a feature list row: legacy, renamed, drawn like one or restyled (UI-5)", () => {
    const partsOf = (css: string) => [...new Set(redefinedParts(one(css)).map((d) => d.part))];
    const cases: string[] = [
      // Every row class the audit lists (P2), as it was written.
      ".ex-row__target { display: grid; gap: 6px; padding: 14px 16px; border-radius: var(--radius-card); background: var(--color-surface); }",
      ".ex-row__name { font-size: 1.0625rem; }",
      ".ex-row__meta { color: var(--color-text-muted); }",
      ".fd-row__target { padding: 14px 16px; border-radius: var(--radius-card); background: var(--color-surface); }",
      ".fd-row__name { font-weight: var(--weight-strong); }",
      ".fd-row__meta { color: var(--color-text-muted); }",
      ".tp-row__target { padding: 14px 16px; border-radius: var(--radius-card); background: var(--color-surface); }",
      ".tp-row__meta { color: var(--color-text-muted); }",
      ".mn-row { display: grid; padding: 0 0 12px; border-radius: var(--radius-card); background: var(--color-surface); }",
      ".mn-row__actions { display: flex; justify-content: flex-end; padding: 0 16px; }",
      ".wh-session { padding: 16px 20px; border: 1px solid var(--color-line); border-radius: var(--radius-card); background: var(--color-surface-low); }",
      ".wh-session__name { font-weight: var(--weight-strong); }",
      ".wk-day-row { padding: 12px 16px; border-radius: var(--radius-card); background: var(--color-surface); }",
      ".wk-day-row__meta { font-size: 0.8125rem; }",
      ".wk-day-row__action { font-weight: var(--weight-strong); }",
      ".ml-entry { padding: 12px; border-radius: var(--radius-card); background: var(--color-surface); }",
      ".ml-entry__kcal { white-space: nowrap; }",
      ".ml-entry__actions { display: flex; }",
      ".body-record { padding: 12px; border-radius: var(--radius-control); background: var(--color-surface); }",
      ".body-record__actions { display: flex; grid-row: 1 / span 2; }",
      // Renamed copies.
      ".x-list-row { display: grid; }",
      ".x-list-item { padding: 12px; }",
      ".goal-row__name { font-weight: var(--weight-strong); }",
      ".x-rows > li { padding: 12px; }",
      // A modifier of a row block, as an element is.
      ".ex-row--archived { opacity: 0.6; }",
      // Restyling the shared list or row from a feature sheet, its elements and modifiers included.
      ".ex-list .ui-list-row { padding: 0; }",
      ".x .ui-list-row__title { font-size: 1rem; }",
      ".x .ui-list-row__actions { justify-content: flex-start; }",
      ".x .ui-list-row--pending { background: none; }",
      ".x .ui-list { gap: 0; }",
      ".ui-list--columns { grid-template-columns: 1fr; }",
    ];
    for (const css of cases) expect(partsOf(css), css).toContain("listRow");
    // Placing a row or a list, content inside a slot, a filter row and a dashed list of another kind are fine.
    expect(partsOf(".x .ui-list-row { grid-column: 1 / -1; } .x > .ui-list { margin-top: 8px; }")).toEqual([]);
    expect(partsOf(".ex-filters__row { display: flex; } .body-value { font-size: 1.125rem; } .wh-exercise { padding: 0 12px; }")).toEqual([]);
    expect(partsOf(".mn-totals__item { padding: 8px 10px; border-radius: var(--radius-control); background: var(--color-surface-high); }")).toEqual([]);
    expect(partsOf(".ui-listbox { color: red; } .wk-set { padding: 8px; border-radius: var(--radius-card); background: var(--color-surface); }")).toEqual([]);
  });

  it("catches the list containers the rows replaced: legacy or renamed (UI-9)", () => {
    const partsOf = (css: string) => [...new Set(redefinedParts(one(css)).map((d) => d.part))];
    const cases: string[] = [
      // Every container UI-5 removed, as it was written.
      ".ex-list { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }",
      ".fd-list[aria-busy=\"true\"] { opacity: 0.7; }",
      ".tp-list { grid-template-columns: repeat(2, minmax(0, 1fr)); }",
      ".mn-list { display: grid; gap: 12px; margin: 0; padding: 0; list-style: none; }",
      ".ml-entries { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }",
      ".wh-sessions { display: grid; gap: 12px; margin: 0; padding: 0; list-style: none; }",
      ".wk-day-list { display: grid; gap: 8px; }",
      ".wk-template-list { display: grid; gap: 8px; list-style: none; }",
      // Renamed copies, the list's own spacing included.
      ".body-records { padding: 0; }",
      ".x-list { gap: 0; }",
      ".goal-entries { list-style: none; }",
      ".x-sessions { grid-template-columns: 1fr; }",
    ];
    for (const css of cases) expect(partsOf(css), css).toContain("listRow");
    // Placing a container, and lists of another kind (a two-word block: the session's entries, a food's servings), are fine.
    expect(partsOf(".body-records { margin-bottom: 16px; } .x > .ex-list { grid-column: 1 / -1; }")).toEqual([]);
    expect(partsOf(".wk-entry-list { display: grid; gap: 16px; list-style: none; } .fd-serving-list { display: grid; }")).toEqual([]);
  });

  it("catches a feature class passed to List or ListRow that draws the row or list again (UI-9)", () => {
    const passed = classNamesPassedToLists([
      { file: "a.tsx", source: `<List className="x-rows" aria-label={t("a")}>\n  <ListRow\n    title="a"\n    className={"x-tile x-tile--wide"}\n    actions={<Button className="x-button" onClick={() => go(a > b)}>a</Button>}\n  />\n</List>` },
      { file: "b.tsx", source: "<ListRow className={`x-entry ${tone}`} title={name} />\n<Listing className=\"x-other\" />" },
    ]);
    expect([...passed].sort()).toEqual(["x-entry", "x-rows", "x-tile", "x-tile--wide"]);
    const partsOf = (css: string) => [...new Set(redefinedParts(one(css), NOT_PARTS, passed).map((d) => d.part))];
    for (const css of [
      ".x-tile { padding: 0; }",
      ".x .x-tile:hover { background: none; }",
      ".x-tile--wide { border-radius: 0; }",
      ".x-entry { background-color: transparent; }",
      ".x-rows { padding-inline: 8px; }",
      ".x-other, .x-tile { border-top-left-radius: 0; }",
    ]) {
      expect(partsOf(css), css).toContain("listRow");
    }
    // Placing it, content inside it, and a class passed elsewhere are fine.
    expect(partsOf(".x-tile { margin-top: 8px; grid-column: 1 / -1; } .x-tile .x-value { padding: 4px; background: none; } .x-button { padding: 0; }")).toEqual([]);
  });

  it("reads every className passed to List and ListRow in the app's components (UI-9)", () => {
    const sources = execFileSync("git", ["ls-files", "src/*.tsx"], { cwd: root, encoding: "utf8" })
      .split("\n")
      .filter((file) => file && !file.endsWith(".test.tsx"))
      .map((file) => ({ file, source: readFileSync(`${root}/${file}`, "utf8") }));
    expect(sources.length).toBeGreaterThan(50);
    for (const { file, source } of sources) {
      // One parsed opening tag per raw `<List` / `<ListRow`, each bounded to its own element.
      expect(listTags(source).length, file).toBe(source.match(/<List(?:Row)?\b/g)?.length ?? 0);
    }
    expect(PASSED_CLASSES.size).toBeGreaterThan(0);
  });

  it("draws the page layouts only in src/ui (UI-7)", () => {
    for (const part of [".ui-page--form", ".ui-layout--log", ".ui-layout__side", ".ui-layout__main", ".ui-layout--dashboard"]) {
      expect(componentsCss, part).toMatch(new RegExp(`\\${part}\\)?\\s*[{,]`));
    }
    // The dashboard's base has zero specificity: Today's own placement wins whatever order the sheets load in.
    expect(componentsCss).toMatch(/:where\(\.ui-layout--dashboard\)\s*\{/);
    expect(componentsCss).not.toMatch(/(?<!:where\()\.ui-layout--dashboard\s*[{,]/);
  });

  it("catches a feature page grid: legacy, renamed, drawn like the log or restyling a shared layout (UI-7)", () => {
    const partsOf = (css: string, file = "example.css") => [...new Set(redefinedParts([{ file, css }]).map((d) => d.part))];
    const cases: Array<[SharedPart, string]> = [
      // Every page grid the layouts replaced (audit P4), as it was written.
      ["layout", ".goal-screen { display: grid; gap: 16px; align-items: start; }"],
      ["layout", ".body-screen { display: grid; gap: 16px; align-items: start; }"],
      ["layout", ".ml-targets { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }"],
      ["layout", ".ml-layout { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }"],
      ["layout", ".wk-day { display: grid; gap: 16px; }"],
      ["layout", ".pg-layout { grid-template-columns: minmax(0, 1fr); display: grid; gap: 32px; min-width: 0; }"],
      ["layout", ".td-grid { display: grid; gap: 32px; }"],
      // Renamed copies.
      ["layout", ".x-layout { display: grid; }"],
      ["layout", ".x-columns { display: grid; }"],
      ["layout", ".x-page-grid { display: grid; }"],
      // Drawn like the log (or its old 3:2 swap) under a neutral name.
      ["layout", ".x-screen { grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); }"],
      ["layout", ".x-screen { grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); }"],
      ["layout", ".x-screen { grid-template-columns: 2fr 3fr; }"],
      // Restyling or placing a shared layout from a feature sheet, its elements and modifiers included.
      ["layout", ".x .ui-layout--log { grid-template-columns: 1fr 1fr; }"],
      ["layout", ".ui-layout__side { gap: 8px; }"],
      ["layout", ".x > .ui-layout__main { grid-column: 1 / -1; }"],
      ["layout", ".ui-layout--dashboard { gap: 24px; }"],
      ["page", ".x .ui-page--form { max-width: none; }"],
    ];
    for (const [part, css] of cases) expect(partsOf(css), css).toContain(part);
    // Grids inside a card, a block that only places, and a column of another kind are fine.
    expect(partsOf(".goal-screen__end-first { margin: 0; color: red; } .x-fields { grid-template-columns: repeat(2, minmax(0, 1fr)); }")).toEqual([]);
    expect(partsOf(".fd-serving-inputs { grid-template-columns: minmax(0, 1fr) minmax(0, 2fr) minmax(0, 1fr); } .ui-layoutish { color: red; }")).toEqual([]);
    expect(partsOf(".wk-day-head { display: flex; } .wk-day__start { display: grid; gap: 16px; } .td-column { display: grid; }")).toEqual([]);
    // An exception is one selector of one sheet: the same grid in another sheet is still caught.
    expect(partsOf(".td-grid { grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); }", "src/features/today/today.css")).toEqual([]);
    expect(partsOf(".td-grid { grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); }", "src/features/progress/progress.css")).toEqual(["layout"]);
    expect(partsOf(".settings-layout { display: grid; }", "src/features/meals/meals.css")).toEqual(["layout"]);
    expect(partsOf(".x-layout .ui-card { display: grid; gap: 20px; }")).toEqual([]);
  });
});

/*
 * The mechanical anti-AI rules (STYLE-3, PO 2026-12-26): what makes a screen read as generated
 * (gradients, glows, glass, bubbly radii, motion on load) is caught here. Every allow list is
 * explicit, keyed `file selector`, and each entry must still be needed.
 */
type RuleDeclaration = Declaration & { selector: string };

/**
 * Every declaration with the selector of the rule it sits in: the innermost one, so an @media block's
 * rules keep their own, and a nested rule (`.a { .b { … } … }`) neither hides nor takes the
 * declarations of the rule around it. Strings and comments are not parsed (comments are stripped).
 */
function ruleDeclarationsIn(list: { file: string; css: string }[], property: string): RuleDeclaration[] {
  const out: RuleDeclaration[] = [];
  for (const { file, css } of list) {
    const frames: Array<{ selector: string; body: string }> = [{ selector: "", body: "" }];
    for (const char of css) {
      const frame = frames.at(-1)!;
      if (char === "{") {
        // The text since the frame's last declaration is the nested rule's selector, not a declaration.
        const cut = Math.max(frame.body.lastIndexOf(";"), -1) + 1;
        const selector = frame.body.slice(cut).trim().replace(/\s+/g, " ");
        frame.body = frame.body.slice(0, cut);
        frames.push({ selector, body: "" });
      } else if (char === "}") {
        if (frames.length === 1) continue;
        const { selector, body } = frames.pop()!;
        for (const declaration of declarationsIn([{ file, css: `{${body}}` }], property)) out.push({ ...declaration, selector });
      } else frame.body += char;
    }
  }
  return out;
}
const at = ({ file, selector }: RuleDeclaration) => `${file} ${selector}`;

/** An exemption: one selector of one sheet (the key, `file selector`), the value it may hold, and why. */
type Allowed = Record<string, { value: RegExp; reason: string }>;
const allowedHere = (d: RuleDeclaration, allowed: Allowed) => at(d) in allowed && allowed[at(d)]!.value.test(d.value);
/** Declarations whose value is not `none` and that no entry of `allowed` covers (selector and value both). */
function outside(found: RuleDeclaration[], allowed: Allowed): string[] {
  return found.filter((d) => d.value !== "none" && !allowedHere(d, allowed)).map((d) => `${at(d)} { ${d.property}: ${d.value} }`);
}
/** Allow-list entries no declaration uses any more. */
function stale(found: RuleDeclaration[], allowed: Allowed): string[] {
  const used = new Set(found.filter((d) => allowedHere(d, allowed)).map(at));
  return Object.keys(allowed).filter((key) => !used.has(key));
}
/** Vendor prefixes a property or function may carry. */
const VENDOR = "(?:-(?:webkit|moz|ms|o)-)?";

/** AI-1: a gradient function, vendor-prefixed and the old `-webkit-gradient()` included. */
const GRADIENT = new RegExp(`(?:^|[^a-z-])(?:${VENDOR}(?:repeating-)?(?:linear|radial|conic)-gradient|-webkit-gradient)\\(`, "g");
/** AI-1: any gradient image, in any property (custom properties included). */
const gradients = (list: { file: string; css: string }[]) => ruleDeclarationsIn(list, "[a-z-]+").filter(({ value }) => new RegExp(GRADIENT.source).test(value));
/** A hard-stop linear gradient layer between `transparent` and a colour token: a drawn shape (a chevron half), not a blend. */
const hardStop = String.raw`linear-gradient\(\d+deg, (?:transparent 50%, var\(--color-[a-z-]+\) 50%|var\(--color-[a-z-]+\) 50%, transparent 50%)\)`;
const CHEVRON = new RegExp(`^${hardStop}, ${hardStop}$`);
/**
 * AI-1: no gradient on a surface, button, text or border. The two native selects draw their
 * chevron from two hard-stop gradients (a shape, not a colour blend) until they share a chevron part.
 */
const GRADIENTS_ALLOWED: Allowed = {
  "src/features/exercises/exercises.css .ex-select": { value: CHEVRON, reason: "select chevron (hard stops)" },
  "src/features/foods/foods.css .fd-select": { value: CHEVRON, reason: "select chevron (hard stops)" },
};

/** AI-3: blur behind a surface. */
const BACKDROP = `${VENDOR}backdrop-filter`;
const backdropBlurs = (list: { file: string; css: string }[]) => ruleDeclarationsIn(list, BACKDROP);
/** AI-3: translucency only for UI over moving content: the sticky mobile header and the fixed bottom nav. Never a card. */
const BACKDROP_ALLOWED: Allowed = {
  "src/ui/styles/components.css .ui-mobile-header": { value: /^blur\(var\(--header-blur\)\)$/, reason: "sticky bar over scrolling content" },
  "src/ui/styles/components.css .ui-bottom-nav": { value: /^blur\(var\(--header-blur\)\)$/, reason: "fixed bar over scrolling content" },
};

/** Every radius property, the prefixed ones (`-webkit-border-radius`, `-moz-border-radius-topleft`) included. */
const RADIUS = `${VENDOR}border(?:-[a-z]+)*-radius(?:-[a-z]+)*`;
/** AI-10: radius values that are not built from the scale (the radius tokens, 0, 50% for a circle, inherit). */
function offScaleRadii(list: { file: string; css: string }[]): RuleDeclaration[] {
  const term = /^(?:var\(--radius-(?:control|card|panel|pill)\)|0|50%|inherit)$/;
  return ruleDeclarationsIn(list, RADIUS).filter(({ value }) =>
    value.split(/\s+|\s*\/\s*/).some((part) => !term.test(part)),
  );
}
/** AI-10: the 2px rounding of two small marks (a heatmap cell, the bottom nav's current-place bar). */
const RADII_ALLOWED: Allowed = {
  "src/features/heatmap/heatmap.css .hm__mark": { value: /^2px$/, reason: "heatmap cell" },
  "src/ui/styles/components.css .ui-bottom-nav .ui-nav__link[aria-current=\"page\"]::before": { value: /^0 0 2px 2px$/, reason: "current-place bar" },
};
/** AI-10: the pill radius, on chips (badges, the save state's glyph) and the meal bar's track; never a button. */
const pills = (list: { file: string; css: string }[]) =>
  ruleDeclarationsIn(list, RADIUS).filter(({ value }) => /var\(--radius-pill\)/.test(value));
const pill = /^var\(--radius-pill\)$/;
const PILLS_ALLOWED: Allowed = {
  "src/ui/styles/components.css .ui-badge": { value: pill, reason: "chip" },
  "src/ui/styles/components.css .ui-daynav__badge": { value: pill, reason: "chip" },
  "src/ui/save/save.css .ui-save-status__glyph": { value: pill, reason: "state mark" },
  "src/features/meals/meals.css .ml-bar": { value: pill, reason: "progress track" },
};

/** AI-14: animations (and keyframes) that run without an action. */
const ANIMATION = `${VENDOR}animation(?:-name)?`;
const animations = (list: { file: string; css: string }[]) => ruleDeclarationsIn(list, ANIMATION);
/** AI-14: the loading spinner is the one animation (a status, not decoration). */
const ANIMATIONS_ALLOWED: Allowed = {
  "src/ui/styles/components.css .ui-loading__spinner": { value: /^ui-spin \d*\.?\d+m?s linear infinite$/, reason: "loading state" },
};
const keyframes = (list: { file: string; css: string }[]) =>
  list.flatMap(({ css }) => [...css.matchAll(new RegExp(`@${VENDOR}keyframes\\s+([a-z0-9-]+)`, "gi"))].map((m) => m[1]!));
/** AI-14: `@starting-style` runs a transition when an element first renders, i.e. on load. */
const startingStyles = (list: { file: string; css: string }[]) => list.filter(({ css }) => /@starting-style\b/i.test(css)).map(({ file }) => file);

/** AI-1/2/3/10/14 in inline styles: the app's components set none of these in a style prop (prefixed spellings included). */
const INLINE_STYLE = /\b(?:Webkit|Moz|ms)?(?:boxShadow|BoxShadow|textShadow|backdropFilter|BackdropFilter|borderRadius|BorderRadius|animation|Animation|animationName|AnimationName|filter|Filter)\s*:|gradient\(/;
/** The object literals of every `style={{ … }}` prop of a source, each bounded by its own braces. */
function styleProps(source: string): string[] {
  const out: string[] = [];
  for (const match of source.matchAll(/\bstyle=\{\{/g)) {
    let depth = 2;
    let i = match.index! + match[0].length;
    for (; i < source.length && depth > 0; i++) {
      if (source[i] === "{") depth += 1;
      else if (source[i] === "}") depth -= 1;
    }
    out.push(source.slice(match.index!, i));
  }
  return out;
}
const components = execFileSync("git", ["ls-files", "src/*.tsx"], { cwd: root, encoding: "utf8" })
  .split("\n")
  .filter((file) => file && !file.endsWith(".test.tsx"))
  .map((file) => ({ file, source: readFileSync(`${root}/${file}`, "utf8") }));
const inlineStyled = (list: { file: string; source: string }[]) =>
  list.filter(({ source }) => styleProps(source).some((style) => INLINE_STYLE.test(style))).map(({ file }) => file);

describe("anti-AI patterns (mechanical rules)", () => {
  it("draws no gradient outside the allow list (AI-1)", () => {
    expect(outside(gradients(sheets), GRADIENTS_ALLOWED)).toEqual([]);
    expect(stale(gradients(sheets), GRADIENTS_ALLOWED)).toEqual([]);
  });

  it("catches a linear, radial, conic and repeating gradient, in a token too, and exempts one selector of one sheet (AI-1)", () => {
    expect(outside(gradients(one(".x { background: linear-gradient(90deg, var(--color-primary), var(--color-meal)); }")), GRADIENTS_ALLOWED)).toHaveLength(1);
    expect(outside(gradients(one(".x { background-image: radial-gradient(circle, red, blue); }")), GRADIENTS_ALLOWED)).toHaveLength(1);
    expect(outside(gradients(one(".x { border-image: conic-gradient(red, blue) 1; }")), GRADIENTS_ALLOWED)).toHaveLength(1);
    expect(outside(gradients(one(":root { --aurora: repeating-linear-gradient(red, blue 4px); }")), GRADIENTS_ALLOWED)).toHaveLength(1);
    expect(outside(gradients(one("@media (min-width: 1px) { .x { background: linear-gradient(red, blue); } }")), GRADIENTS_ALLOWED)).toHaveLength(1);
    const chevron = ".ex-select { background-image: linear-gradient(45deg, transparent 50%, var(--color-text-muted) 50%), linear-gradient(135deg, var(--color-text-muted) 50%, transparent 50%); }";
    expect(outside(gradients([{ file: "src/features/exercises/exercises.css", css: chevron }]), GRADIENTS_ALLOWED)).toEqual([]);
    expect(outside(gradients([{ file: "src/features/meals/meals.css", css: chevron }]), GRADIENTS_ALLOWED)).toHaveLength(1);
    expect(outside(gradients(one(".x { background: var(--color-surface); }")), GRADIENTS_ALLOWED)).toEqual([]);
    // Vendor-prefixed spellings, and the old WebKit syntax.
    expect(outside(gradients(one(".x { background: -webkit-linear-gradient(red, blue); }")), GRADIENTS_ALLOWED)).toHaveLength(1);
    expect(outside(gradients(one(".x { background: -moz-repeating-radial-gradient(red, blue 4px); }")), GRADIENTS_ALLOWED)).toHaveLength(1);
    expect(outside(gradients(one(".x { background: -webkit-gradient(linear, left top, right top, from(red), to(blue)); }")), GRADIENTS_ALLOWED)).toHaveLength(1);
    // An allow-listed selector keeps its hard-stop chevron: a colour blend there is caught.
    const blend = ".ex-select { background-image: linear-gradient(45deg, var(--color-primary) 0%, var(--color-meal) 100%), linear-gradient(135deg, var(--color-meal) 50%, transparent 50%); }";
    expect(outside(gradients([{ file: "src/features/exercises/exercises.css", css: blend }]), GRADIENTS_ALLOWED)).toHaveLength(1);
  });

  it("reads every declaration of every sheet, those after a nested rule included (AI-1, AI-3, AI-10, AI-14)", () => {
    const gradientCalls = (css: string) => [...css.matchAll(GRADIENT)].length;
    for (const sheet of sheets) {
      for (const property of [BACKDROP, RADIUS, ANIMATION]) {
        expect(ruleDeclarationsIn([sheet], property).length, `${sheet.file} ${property}`).toBe(declarationsIn([sheet], property).length);
      }
      const parsed = gradients([sheet]).reduce((sum, { value }) => sum + gradientCalls(value), 0);
      expect(parsed, `${sheet.file} gradients`).toBe(gradientCalls(sheet.css));
    }
    const nested = one(".a { color: red; .b { color: blue; } background: linear-gradient(red, blue); border-radius: 16px; }");
    expect(gradients(nested).map(at)).toEqual(["example.css .a"]);
    expect(offScaleRadii(nested).map(at)).toEqual(["example.css .a"]);
    expect(ruleDeclarationsIn(nested, "color").map((d) => `${d.selector} ${d.value}`)).toEqual([".b blue", ".a red"]);
    expect(ruleDeclarationsIn(one("@media (min-width: 1px) { .x { animation: a 1s; } }"), ANIMATION).map(at)).toEqual(["example.css .x"]);
  });

  it("casts no coloured shadow or glow, in a shadow token either (AI-2)", () => {
    const shadowTokens = declarations("--[a-z-]*shadow[a-z-]*").map((d) => ({ file: d.file, css: `.x { box-shadow: ${d.value}; }` }));
    expect(glowingShadows(shadowTokens)).toEqual([]);
    expect(glowingShadows(sheets)).toEqual([]);
    expect(glowingShadows(one(".x { box-shadow: 0 4px 12px var(--color-primary); }"))).toHaveLength(1);
    expect(glowingShadows(one(".x { box-shadow: 0 4px 12px color-mix(in srgb, var(--color-meal) 40%, transparent); }"))).toHaveLength(1);
    expect(glowingShadows(one(".x { box-shadow: 0 8px 24px rgb(0 0 0 / 35%); }"))).toEqual([]);
    expect(glowingShadows(one(".x { -webkit-box-shadow: 0 0 12px var(--color-primary); }"))).toHaveLength(1);
    expect(glowingShadows(one(".x { -webkit-filter: drop-shadow(0 0 12px var(--color-primary)); }"))).toHaveLength(1);
  });

  it("blurs behind a surface only on the sticky and fixed bars (AI-3)", () => {
    expect(outside(backdropBlurs(sheets), BACKDROP_ALLOWED)).toEqual([]);
    expect(stale(backdropBlurs(sheets), BACKDROP_ALLOWED)).toEqual([]);
  });

  it("catches a glass card, the prefixed property, and the bars' blur in another sheet (AI-3)", () => {
    expect(outside(backdropBlurs(one(".ui-card { backdrop-filter: blur(16px); }")), BACKDROP_ALLOWED)).toHaveLength(1);
    expect(outside(backdropBlurs(one(".x { -webkit-backdrop-filter: saturate(180%) blur(20px); }")), BACKDROP_ALLOWED)).toHaveLength(1);
    expect(outside(backdropBlurs(one(".ui-bottom-nav { backdrop-filter: blur(var(--header-blur)); }")), BACKDROP_ALLOWED)).toHaveLength(1);
    expect(outside(backdropBlurs([{ file: "src/ui/styles/components.css", css: ".ui-bottom-nav { backdrop-filter: blur(var(--header-blur)); }" }]), BACKDROP_ALLOWED)).toEqual([]);
    expect(outside(backdropBlurs(one(".x { backdrop-filter: none; }")), BACKDROP_ALLOWED)).toEqual([]);
    expect(outside(backdropBlurs([{ file: "src/ui/styles/components.css", css: ".ui-bottom-nav { backdrop-filter: blur(24px) saturate(180%); }" }]), BACKDROP_ALLOWED)).toHaveLength(1);
    expect(outside(backdropBlurs(one(".x { -moz-backdrop-filter: blur(8px); }")), BACKDROP_ALLOWED)).toHaveLength(1);
  });

  it("takes every radius from the scale (6/8/10px, pill, circle), and the pill only for chips (AI-10)", () => {
    const radiusTokens = [...tokens.keys()].filter((name) => name.startsWith("--radius-"));
    expect(Object.fromEntries(radiusTokens.map((name) => [name, tokens.get(name)]))).toEqual({
      "--radius-control": "6px",
      "--radius-card": "8px",
      "--radius-panel": "10px",
      "--radius-pill": "999px",
    });
    expect(outside(offScaleRadii(sheets), RADII_ALLOWED)).toEqual([]);
    expect(stale(offScaleRadii(sheets), RADII_ALLOWED)).toEqual([]);
    expect(outside(pills(sheets), PILLS_ALLOWED)).toEqual([]);
    expect(stale(pills(sheets), PILLS_ALLOWED)).toEqual([]);
  });

  it("catches an off-scale radius (a literal, a calc, a bubbly token) and a pill button (AI-10)", () => {
    expect(outside(offScaleRadii(one(".x { border-radius: 8px; }")), RADII_ALLOWED)).toHaveLength(1);
    expect(outside(offScaleRadii(one(".x { border-radius: calc(var(--radius-control) + 2px); }")), RADII_ALLOWED)).toHaveLength(1);
    expect(outside(offScaleRadii(one(".x { border-top-left-radius: var(--radius-bubble); }")), RADII_ALLOWED)).toHaveLength(1);
    expect(outside(offScaleRadii(one(".x { border-radius: 4px / 2px; }")), RADII_ALLOWED)).toHaveLength(1);
    expect(outside(offScaleRadii(one(".hm__mark { border-radius: 2px; }")), RADII_ALLOWED)).toHaveLength(1);
    expect(outside(offScaleRadii(one(".x { border-radius: var(--radius-card) var(--radius-card) 0 0; } .y { border-radius: 50%; }")), RADII_ALLOWED)).toEqual([]);
    expect(outside(offScaleRadii(one(".x { -webkit-border-radius: 16px; }")), RADII_ALLOWED)).toHaveLength(1);
    expect(outside(offScaleRadii(one(".x { -moz-border-radius-topleft: 12px; }")), RADII_ALLOWED)).toHaveLength(1);
    expect(outside(offScaleRadii([{ file: "src/features/heatmap/heatmap.css", css: ".hm__mark { border-radius: 16px; }" }]), RADII_ALLOWED)).toHaveLength(1);
    expect(outside(offScaleRadii([{ file: "src/features/heatmap/heatmap.css", css: ".hm__mark { border-radius: 2px; }" }]), RADII_ALLOWED)).toEqual([]);
    expect(outside(pills(one(".ui-button { border-radius: var(--radius-pill); }")), PILLS_ALLOWED)).toHaveLength(1);
    expect(outside(pills(one(".ui-button { -webkit-border-radius: var(--radius-pill); }")), PILLS_ALLOWED)).toHaveLength(1);
    expect(outside(pills([{ file: "src/ui/styles/components.css", css: ".ui-badge { border-radius: var(--radius-pill); }" }]), PILLS_ALLOWED)).toEqual([]);
  });

  it("animates nothing on its own but the loading spinner (AI-14)", () => {
    expect(outside(animations(sheets), ANIMATIONS_ALLOWED)).toEqual([]);
    expect(stale(animations(sheets), ANIMATIONS_ALLOWED)).toEqual([]);
    expect(keyframes(sheets)).toEqual(["ui-spin"]);
    expect(startingStyles(sheets)).toEqual([]);
  });

  it("catches a fade-in on load, a named animation, a shimmer keyframe and the spinner's animation on another part (AI-14)", () => {
    expect(outside(animations(one(".ui-card { animation: fade-in-up 120ms ease-out; }")), ANIMATIONS_ALLOWED)).toHaveLength(1);
    expect(outside(animations(one(".x { animation-name: shimmer; }")), ANIMATIONS_ALLOWED)).toHaveLength(1);
    expect(outside(animations(one(".ui-loading__spinner { animation: ui-spin 0.8s linear infinite; }")), ANIMATIONS_ALLOWED)).toHaveLength(1);
    expect(keyframes(one("@keyframes shimmer { from { opacity: 0; } to { opacity: 1; } }"))).toEqual(["shimmer"]);
    expect(outside(animations(one("* { animation: none !important; }")), ANIMATIONS_ALLOWED)).toEqual([]);
    expect(outside(animations(one(".x { -webkit-animation: pulse 1s infinite; }")), ANIMATIONS_ALLOWED)).toHaveLength(1);
    expect(keyframes(one("@-webkit-keyframes pulse { to { opacity: 0; } }"))).toEqual(["pulse"]);
    const spinner = (value: string) => [{ file: "src/ui/styles/components.css", css: `.ui-loading__spinner { animation: ${value}; }` }];
    expect(outside(animations(spinner("ui-spin 0.8s linear infinite")), ANIMATIONS_ALLOWED)).toEqual([]);
    expect(outside(animations(spinner("pulse 1s ease-in-out infinite")), ANIMATIONS_ALLOWED)).toHaveLength(1);
    // A transition from @starting-style runs when the element first renders: motion on load.
    expect(startingStyles(one(".ui-card { transition: opacity 120ms; @starting-style { opacity: 0; } }"))).toEqual(["example.css"]);
    expect(startingStyles(one("@starting-style { .ui-card { opacity: 0; } }"))).toEqual(["example.css"]);
  });

  it("sets no shadow, blur, radius, filter, animation or gradient in a component's inline style (AI-1, AI-2, AI-3, AI-10, AI-14)", () => {
    expect(components.length).toBeGreaterThan(20);
    expect(inlineStyled(components)).toEqual([]);
    for (const source of ["style={{ borderRadius: 16 }}", "style={{ boxShadow: \"0 0 8px red\" }}", "style={{ backdropFilter: \"blur(8px)\" }}", "style={{ animation: \"pulse 1s\" }}", "style={{ background: \"linear-gradient(red, blue)\" }}"]) {
      expect(inlineStyled([{ file: "x.tsx", source }]), source).toEqual(["x.tsx"]);
    }
    expect(inlineStyled([{ file: "x.tsx", source: "style={{ width: \"40%\" }}" }])).toEqual([]);
    expect(inlineStyled([{ file: "x.tsx", source: "style={{ WebkitBoxShadow: \"0 0 8px red\" }}" }])).toEqual(["x.tsx"]);
    expect(inlineStyled([{ file: "x.tsx", source: "style={{ width: 1, ...(open ? { borderRadius: 16 } : {}) }}" }])).toEqual(["x.tsx"]);
    // Only style props are read: the same words elsewhere in a component are not styles.
    expect(inlineStyled([{ file: "x.tsx", source: "const filter: Filter = { animation: true };\n<p style={{ width: 1 }}>{filter.animation}</p>" }])).toEqual([]);
  });
});
