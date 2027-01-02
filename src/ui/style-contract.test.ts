import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { gsubFeatures, variationAxes } from "../../tests/support/woff2";
import { MOMENTS, MOTION_EXIT_MS } from "./motion";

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

/** DESIGN.md Tokens > Motion (DESIGN-5, MOTION-1): the expressive tier, only for Motion > Moments. */
const EXPRESSIVE_TOKENS: Record<string, string> = {
  "--motion-reveal": "320ms",
  "--motion-fill": "480ms",
  "--motion-draw": "640ms",
  "--motion-stagger": "40ms",
  "--motion-spread": "460ms",
  "--ease-emphasized": "cubic-bezier(0.05, 0.7, 0.1, 1)",
};
const EXPRESSIVE_NAME = new RegExp(`(?:${Object.keys(EXPRESSIVE_TOKENS).join("|")})(?![a-z0-9-])`, "g");
/** How many times a text names an expressive token. */
const namesExpressive = (text: string) => (text.match(EXPRESSIVE_NAME) ?? []).length;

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
    // A --shadow-* token is read as its value (tokens.css; the token itself is checked as a declaration too).
    const value = declaration.value.replace(/^var\((--shadow-[a-z-]+)\)$/, (whole, name: string) => tokens.get(name) ?? whole);
    // Inset layers of a box draw lines and bars; every other layer, each on its own, must be a dark drop.
    const isLine = (layer: string) => declaration.property.endsWith("box-shadow") && /\binset\b/.test(layer);
    if (layers(value).some((layer) => !isLine(layer) && !drop.test(layer))) bad.push(declaration);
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

/**
 * Durations over the cap of their tier (DESIGN.md Motion, M1) in transitions, animations and --motion-* tokens: a
 * productive one over 240ms, an expressive one (a layer naming an expressive token, or the token itself) over 640ms.
 * A --motion-* token in a layer is read as its value. An infinite loop (a spinner) is a status, not a transition.
 */
function slowMotion(list: { file: string; css: string }[]): Declaration[] {
  const seconds = (value: string) =>
    [...value.matchAll(/(?:^|[\s,(])(\d*\.?\d+)(ms|s)\b/g)].map(([, n, unit]) => Number(n) / (unit === "ms" ? 1000 : 1));
  return declarationsIn(list, `${VENDOR}(?:transition|animation)(?:-duration)?|--motion-[a-z-]+`).filter(({ property, value }) =>
    layers(value).some((layer) => {
      if (/^(?:-[a-z]+-)?animation/.test(property) && /\binfinite\b/.test(layer)) return false;
      const expressive = property.startsWith("--") ? property in EXPRESSIVE_TOKENS : namesExpressive(layer) > 0;
      const read = layer.replace(/var\((--motion-[a-z-]+)\)/g, (whole, name: string) => tokens.get(name) ?? whole);
      return seconds(read).some((s) => s > (expressive ? 0.64 : 0.24));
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

/** Every innermost rule of the sheets (those inside @media too), with its selector and declarations. */
function rulesOf(list: { file: string; css: string }[]): Array<{ file: string; selector: string; body: string }> {
  return list.flatMap(({ file, css }) =>
    [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({ file, selector: match[1]!.trim(), body: match[2]! })),
  );
}

/** A box property: any border, fill, shadow, outline or inset (padding), vendor-prefixed or not. */
const boxProperty = /(?:^|[;\s])((?:-[a-z]+-)?(?:border(?:-[a-z]+)*|background(?:-[a-z]+)*|box-shadow|outline(?:-[a-z]+)*|padding(?:-[a-z]+)*))\s*:/g;

/** Declarations that would draw a box around an empty state or its parts (FIX-27: empty states are unboxed). */
function boxedEmptyStates(list: { file: string; css: string }[]): string[] {
  return rulesOf(list)
    .filter((rule) => /\.ui-empty(?:__[\w-]+)?(?![\w-])/.test(rule.selector))
    .flatMap((rule) => [...rule.body.matchAll(boxProperty)].map((match) => `${rule.file}: ${rule.selector} ${match[1]}`));
}

/** The class names of elements that directly wrap an <EmptyState> in TSX sources (a feature box around it, AI-9). */
function emptyStateWrappers(sources: Array<{ file: string; source: string }>): Set<string> {
  const out = new Set<string>();
  const pattern = /<[a-z][a-z0-9]*\b[^<>]*?\bclassName="([^"]+)"[^<>]*>\s*(?:\{\/\*[\s\S]*?\*\/\}\s*)?<EmptyState\b/g;
  for (const { source } of sources) for (const match of source.matchAll(pattern)) for (const name of match[1]!.split(/\s+/)) out.add(name);
  return out;
}

/** Border, fill, shadow or outline declarations (not none/0/transparent) on rules whose subject carries one of `classes`. */
function boxedWrappers(list: { file: string; css: string }[], classes: Set<string>): string[] {
  const box = /(?:^|[;\s])((?:-[a-z]+-)?(?:border(?:-[a-z]+)*|background(?:-[a-z]+)*|box-shadow|outline(?:-[a-z]+)*))\s*:\s*([^;}]+)/g;
  return rulesOf(list)
    .filter((rule) =>
      rule.selector.split(",").some((selector) => {
        const subject = selector.trim().split(/[\s>+~]+/).pop() ?? "";
        return [...classes].some((name) => new RegExp(`\\.${name}(?![\\w-])`).test(subject));
      }),
    )
    .flatMap((rule) =>
      [...rule.body.matchAll(box)]
        .filter((match) => !/^(?:none|0|0px|transparent)$/.test(match[2]!.replace(/!important/, "").trim()))
        .map((match) => `${rule.file}: ${rule.selector} ${match[1]}`),
    );
}

const tsxSources = execFileSync("git", ["ls-files", "src/**/*.tsx"], { cwd: root, encoding: "utf8" })
  .split("\n")
  .filter(Boolean)
  .map((file) => ({ file, source: readFileSync(`${root}/${file}`, "utf8") }));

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

  /*
   * FIX-26: Inter's tabular figures widen the hyphen too ("invite-only", "Ready-to-eat", addresses), so the
   * page sets none; the parts that hold figures do (tables, number inputs, a row's trailing figure).
   */
  it("sets tabular figures on the figures, not on the whole page (FIX-26)", () => {
    const rule = (selector: string) => new RegExp(`(?:^|[},])\\s*${selector}\\s*\\{[^}]*font-variant-numeric:\\s*tabular-nums`);
    expect(componentsCss).not.toMatch(rule("html"));
    expect(componentsCss).not.toMatch(rule("body"));
    for (const selector of ["table", "\\.ui-field__input--number", "\\.ui-list-row__aside"]) expect(componentsCss, selector).toMatch(rule(selector));
  });

  // Feature figures that change in place or line up in a grid relied on the old page-wide setting; each sets its own.
  it("keeps tabular figures on the feature figures that update or line up (FIX-26)", () => {
    const rule = (selector: string) => new RegExp(`(?:^|[},])\\s*${selector}\\s*\\{[^}]*font-variant-numeric:\\s*tabular-nums`);
    const figures: [file: string, selector: string][] = [
      ["src/features/workouts/session/session.css", "\\.wk-summary dd"],
      ["src/features/menus/menus.css", "\\.mn-totals__value"],
      ["src/features/foods/foods.css", "\\.fd-nutrients__item dd"],
      ["src/features/meals/meals.css", "\\.ml-total"],
      ["src/features/goals/goals.css", "\\.goal-figure dd"],
      ["src/features/body/body.css", "\\.body-values"],
    ];
    for (const [file, selector] of figures) {
      const sheet = sheets.find((candidate) => candidate.file === file);
      expect(sheet, file).toBeDefined();
      expect(sheet!.css, `${file} ${selector}`).toMatch(rule(selector));
    }
    // The detector's positive case: the same rule without the setting is caught.
    expect(".wk-summary dd { margin: 0; }").not.toMatch(rule("\\.wk-summary dd"));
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

  it("keeps transitions short (240ms or less, M1)", () => {
    expect(slowMotion(sheets)).toEqual([]);
    expect(slowMotion([{ file: "tokens.css", css: tokensCss }])).toEqual([]);
  });

  it("catches a slow transition in s or ms, a duration property, an animation and a --motion-* token", () => {
    expect(slowMotion(one(".x { transition: color 0.3s ease; }"))).toHaveLength(1);
    expect(slowMotion(one(".x { transition: color 300ms ease; }"))).toHaveLength(1);
    expect(slowMotion(one(".x { transition-duration: 250ms; }"))).toHaveLength(1);
    expect(slowMotion(one(".x { animation: fade 400ms ease-out; }"))).toHaveLength(1);
    expect(slowMotion(one(":root { --motion-slow: 250ms; }"))).toHaveLength(1);
    expect(slowMotion(one(":root { --motion-sheet: 241ms; }"))).toHaveLength(1);
    expect(slowMotion(one(".x { transition: color 240ms ease 0s; animation: spin 0.8s linear infinite; }"))).toEqual([]);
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
    // The shared grid (MOTION-2) shades its squares in --ui-grid-tone, which each map sets to its own tone.
    expect(heatmap.match(/\.hm\s*\{([^}]*)\}/)![1]).toMatch(/--ui-grid-tone:\s*var\(--hm-tone\);/);
    expect(resolve("--color-workout")).toBe(resolve("--color-primary"));
    expect(resolve("--color-meal")).toBe(resolve("--color-secondary"));
    const levels = [...componentsCss.matchAll(/\.ui-grid__mark\[data-level="(\d)"\] \{([^}]*)\}/g)];
    expect(levels.map(([, level]) => level)).toEqual(["1", "2", "3", "4"]);
    // Shade only: no level sets its own size (UX-7).
    for (const [, level, body] of levels) expect(body, `level ${level}`).not.toMatch(/\b(width|height)\s*:/);
    const TONE = "var(--ui-grid-tone, var(--color-accent))";
    for (const tone of ["--color-workout", "--color-meal"]) {
      const colors = levels.map(([, level, body]) => {
        const background = body!.match(/--ui-grid-fill:\s*([^;]+);/)![1]!;
        const share = background.match(/^color-mix\(in srgb, var\(--ui-grid-tone, var\(--color-accent\)\) (\d+)%, var\((--color-[a-z-]+)\)\)$/);
        if (!share) expect(background, `level ${level}`).toBe(TONE);
        return share ? mix(resolve(tone), resolve(share[2]!), Number(share[1])) : resolve(tone);
      });
      for (const [i, color] of colors.entries()) {
        expect(contrast(color, resolve("--color-surface-low")), `${tone} level ${i + 1} on the card`).toBeGreaterThanOrEqual(3);
        // Neighbouring levels are told apart by shade alone: each a visible step brighter than the one below.
        if (i > 0) expect(contrast(color, colors[i - 1]!), `${tone} level ${i + 1} against level ${i}`).toBeGreaterThanOrEqual(1.4);
      }
    }
  });

  it("rings today's square in the map's tone at 3:1 or more on the empty square, and keeps the selected square's line (MOTION-2)", () => {
    const rule = (selector: string) => componentsCss.match(new RegExp(`(?:^|\\})\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
    // A square is drawn in its fill (--ui-grid-fill), the empty one's on the base rule, each level's on its own.
    const base = rule(".ui-grid__mark");
    expect(base).toMatch(/background:\s*var\(--ui-grid-fill\);/);
    const empty = base.match(/--ui-grid-fill:\s*var\((--color-[a-z-]+)\);/)![1]!;
    expect(empty).toBe("--color-surface-highest");
    const today = rule(".ui-grid__mark[data-today]");
    expect(today).toMatch(/color:\s*var\(--ui-grid-tone, var\(--color-accent\)\);/);
    expect(today).toMatch(/box-shadow:\s*inset 0 0 0 1px currentColor;/);
    // The ring in either area's accent: green 6.31:1, sky 6.77:1 on the empty square.
    const ratios = ["--color-workout", "--color-meal"].map((tone) => Number(contrast(resolve(tone), resolve(empty)).toFixed(2)));
    expect(ratios).toEqual([6.31, 6.77]);
    for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(3);
    // On a filled square the tone would vanish into the fill (level 3 is the tone itself): the edge keeps the fill
    // (the square keeps its size) and a page-colour line runs one pixel inside it, 3:1 or more against every filled
    // level of both areas.
    const filledToday = rule('.ui-grid__mark[data-today]:not([data-level="0"])');
    expect(filledToday).toMatch(/color:\s*var\(--ui-grid-fill\);/);
    expect(filledToday).toMatch(/box-shadow:\s*inset 0 0 0 1px currentColor, inset 0 0 0 2px var\(--color-bg\);/);
    const filled = [...componentsCss.matchAll(/\.ui-grid__mark\[data-level="(\d)"\] \{\s*--ui-grid-fill:\s*([^;]+);/g)];
    expect(filled.map(([, level]) => level)).toEqual(["1", "2", "3", "4"]);
    const rows: string[] = [];
    for (const [tone, area] of [
      ["--color-workout", "workouts"],
      ["--color-meal", "meals"],
    ] as const) {
      for (const [, level, background] of filled) {
        const share = background!.match(/^color-mix\(in srgb, var\(--ui-grid-tone, var\(--color-accent\)\) (\d+)%, var\((--color-[a-z-]+)\)\)$/);
        const fill = share ? mix(resolve(tone), resolve(share[2]!), Number(share[1])) : resolve(tone);
        const ratio = contrast(resolve("--color-bg"), fill);
        rows.push(`${area} ${level}: ${ratio >= 3 ? "ok" : ratio.toFixed(2)}`);
      }
    }
    expect(rows).toEqual(["workouts 1: ok", "workouts 2: ok", "workouts 3: ok", "workouts 4: ok", "meals 1: ok", "meals 2: ok", "meals 3: ok", "meals 4: ok"]);
    // The hovered (selected) square keeps its muted line, today's included: the same 1px line, no fill lost.
    expect(rule(".ui-grid__link:hover > .ui-grid__mark")).toMatch(/box-shadow:\s*inset 0 0 0 1px var\(--color-text-muted\);/);
    expect(rule(".ui-grid__link:hover > .ui-grid__mark[data-today]")).toMatch(/^\s*box-shadow:\s*inset 0 0 0 1px var\(--color-text-muted\);\s*$/);
  });

  it("strokes the Pulse line in the map's tone, the area accent by default (MOTION-2)", () => {
    expect(componentsCss.match(/(?:^|\})\s*\.ui-pulse path\s*\{([^}]*)\}/)![1]).toMatch(/stroke:\s*var\(--ui-grid-tone, var\(--color-accent\)\);/);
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

  it("draws every empty state unboxed: no border, fill, shadow or inset on .ui-empty or its parts, in any sheet (FIX-27)", () => {
    expect(boxedEmptyStates(sheets)).toEqual([]);
    // The rule itself is in the shared sheet, so the sweep reads something.
    expect(rulesOf(one(componentsCss)).some((rule) => /\.ui-empty(?![\w-])/.test(rule.selector))).toBe(true);
  });

  it("draws no box around an empty state either: the elements wrapping one have no border, fill or shadow (FIX-27)", () => {
    const wrappers = emptyStateWrappers(tsxSources);
    // The day summary's no-target note wraps one, so the scan reads real wrappers.
    expect(wrappers).toContain("ml-notarget");
    expect(boxedWrappers(sheets, wrappers)).toEqual([]);
  });

  it("catches a feature box wrapped around an empty state (FIX-27)", () => {
    const source = [{ file: "x.tsx", source: `<div className="x-note" role="note">\n  {/* why */}\n  <EmptyState title="t" />\n</div><section className="x-other"><p /></section>` }];
    const wrappers = emptyStateWrappers(source);
    expect([...wrappers]).toEqual(["x-note"]);
    for (const css of [".x-note { background: var(--color-surface-high); }", ".a .x-note { border: 1px solid red; }", ".x-note:hover{box-shadow:0 0 0 1px red}", ".x-note { -webkit-box-shadow: 0 1px red; }"]) {
      expect(boxedWrappers(one(css), wrappers).length, css).toBeGreaterThan(0);
    }
    // Spacing, a cleared box, a box on a child of it or on another class are fine.
    expect(boxedWrappers(one(".x-note { margin-bottom: 16px; background: none; border: 0; } .x-note > p { border: 1px solid red; } .x-notes { background: red; }"), wrappers)).toEqual([]);
  });

  it("catches a box on an empty state: shared with another selector, nested, prefixed, or on its parts (FIX-27)", () => {
    const cases = [
      ".ui-empty,\n.ui-unavailable { padding: 28px 24px; border: 1px solid var(--color-line); background: var(--color-surface-low); }",
      ".x .ui-empty { background-color: red; }",
      "@media (min-width: 1024px) { .ui-empty { border-top: 1px solid red; } }",
      ".ui-empty { -webkit-box-shadow: 0 0 0 1px red; }",
      ".ui-empty { outline: 1px solid red; }",
      ".ui-empty__action { padding-block: 12px; }",
      ".ui-empty:hover{background:red}",
    ];
    for (const css of cases) expect(boxedEmptyStates(one(css)).length, css).toBeGreaterThan(0);
    // Layout of the empty state, the unavailable box, and a class that only starts with the name are fine.
    expect(boxedEmptyStates(one(".ui-empty { display: grid; gap: 8px; } .ui-empty__action { margin-top: 8px; } .ui-unavailable { padding: 28px; border: 1px solid red; } .ui-emptyish { border: 1px solid red; }"))).toEqual([]);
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

/** A rule's body with its selector and the preludes of the blocks around it, outermost first (`@media …`, a parent rule). */
type Rule = { file: string; selector: string; within: string[]; body: string };
/** A block's prelude (a selector or an at-rule) with the preludes around it, outermost first. */
type Block = { file: string; prelude: string; within: string[] };

/**
 * Every rule and block of each sheet. A rule's selector is its innermost one, so an @media block's rules keep
 * their own, and a nested rule (`.a { .b { … } … }`) neither hides nor takes the declarations of the rule
 * around it. Strings and comments are not parsed (comments are stripped).
 */
function cssTree(list: { file: string; css: string }[]): { rules: Rule[]; blocks: Block[] } {
  const rules: Rule[] = [];
  const blocks: Block[] = [];
  for (const { file, css } of list) {
    const frames: Array<{ selector: string; body: string }> = [{ selector: "", body: "" }];
    for (const char of css) {
      const frame = frames.at(-1)!;
      if (char === "{") {
        // The text since the frame's last declaration is the nested rule's selector, not a declaration.
        const cut = Math.max(frame.body.lastIndexOf(";"), -1) + 1;
        const selector = frame.body.slice(cut).trim().replace(/\s+/g, " ");
        frame.body = frame.body.slice(0, cut);
        blocks.push({ file, prelude: selector, within: frames.slice(1).map((f) => f.selector) });
        frames.push({ selector, body: "" });
      } else if (char === "}") {
        if (frames.length === 1) continue;
        const within = frames.slice(1, -1).map((f) => f.selector);
        const { selector, body } = frames.pop()!;
        rules.push({ file, selector, within, body });
      } else frame.body += char;
    }
  }
  return { rules, blocks };
}

type LocatedDeclaration = RuleDeclaration & { within: string[] };
/** Every declaration whose property matches `property`, with its rule's selector and the blocks around it. */
function locatedDeclarationsIn(list: { file: string; css: string }[], property: string): LocatedDeclaration[] {
  return cssTree(list).rules.flatMap(({ file, selector, within, body }) =>
    declarationsIn([{ file, css: `{${body}}` }], property).map((declaration) => ({ ...declaration, selector, within })),
  );
}

/** Every declaration with the selector of the rule it sits in (see cssTree). */
function ruleDeclarationsIn(list: { file: string; css: string }[], property: string): RuleDeclaration[] {
  return locatedDeclarationsIn(list, property).map(({ file, property: name, value, selector }) => ({ file, property: name, value, selector }));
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
/**
 * AI-1: no gradient anywhere, with no exemption: not on a surface, button, text or border, and not as
 * a drawn shape either (FIX-13: the select arrow is the shared `SelectField`'s icon, not two hard stops).
 */

/** AI-3: blur behind a surface. */
const BACKDROP = `${VENDOR}backdrop-filter`;
const backdropBlurs = (list: { file: string; css: string }[]) => ruleDeclarationsIn(list, BACKDROP);
/**
 * AI-3, DESIGN.md Layers (DESIGN-2): translucency only on the layers over moving content — the chrome
 * (mobile top bar, bottom navigation), the bars (phone submit bar, live-session action bar, unsent
 * notice) and the dialog scrim — each with its own blur token. Never a card, dialog, sheet or toast.
 */
const LAYERS = {
  chrome: { blur: "--blur-chrome", background: "--layer-chrome", selectors: ["src/ui/styles/components.css .ui-mobile-header", "src/ui/styles/components.css .ui-bottom-nav"] },
  bar: {
    blur: "--blur-bar",
    background: "--layer-bar",
    selectors: ["src/ui/styles/components.css .ui-submit-bar", "src/ui/styles/components.css .ui-action-bar", "src/ui/save/save.css .ui-unsent"],
  },
  scrim: { blur: "--blur-scrim", background: "--layer-scrim", selectors: ["src/ui/styles/components.css .ui-dialog::backdrop"] },
} as const;
const BACKDROP_ALLOWED: Allowed = Object.fromEntries(
  Object.entries(LAYERS).flatMap(([layer, { blur, selectors }]) =>
    selectors.map((key) => [key, { value: new RegExp(`^blur\\(var\\(${blur}\\)\\)$`), reason: `${layer} layer` }]),
  ),
);

/** Every radius property, the prefixed ones (`-webkit-border-radius`, `-moz-border-radius-topleft`) included. */
const RADIUS = `${VENDOR}border(?:-[a-z]+)*-radius(?:-[a-z]+)*`;
/** AI-10: radius values that are not built from the scale (the radius tokens, 0, 50% for a circle, inherit). */
function offScaleRadii(list: { file: string; css: string }[]): RuleDeclaration[] {
  const term = /^(?:var\(--radius-(?:control|card|panel|pill)\)|0|50%|inherit)$/;
  return ruleDeclarationsIn(list, RADIUS).filter(({ value }) =>
    value.split(/\s+|\s*\/\s*/).some((part) => !term.test(part)),
  );
}
/** AI-10: the pill radius, on chips (badges, the save state's glyph) only; never a button or a bar (FIX-13). */
const pills = (list: { file: string; css: string }[]) =>
  ruleDeclarationsIn(list, RADIUS).filter(({ value }) => /var\(--radius-pill\)/.test(value));
const pill = /^var\(--radius-pill\)$/;
/** FIX-13: rules that drop a select's native arrow; only the shared select part may, as it draws its own. */
const nativeArrowsDropped = (list: { file: string; css: string }[]) =>
  ruleDeclarationsIn(list, `${VENDOR}appearance`).filter(({ value }) => value === "none").map(at);
const PILLS_ALLOWED: Allowed = {
  "src/ui/styles/components.css .ui-badge": { value: pill, reason: "chip" },
  "src/ui/styles/components.css .ui-daynav__badge": { value: pill, reason: "chip" },
  "src/ui/save/save.css .ui-save-status__glyph": { value: pill, reason: "state mark" },
};

/** AI-14: animations (and keyframes) that run without an action. */
const ANIMATION = `${VENDOR}animation(?:-name)?`;
const animations = (list: { file: string; css: string }[]) => ruleDeclarationsIn(list, ANIMATION);
/** A value matched as written, whole. */
const exactly = (value: string) => new RegExp(`^${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
/** AI-14: the loading spinner is the one animation (a status, not decoration). */
const ANIMATIONS_ALLOWED: Allowed = {
  "src/ui/styles/components.css .ui-loading__spinner": { value: /^ui-spin \d*\.?\d+m?s linear infinite$/, reason: "loading state" },
  // MOTION-2: the Moments parts, each played only on a moment's trigger (data-play or the cascade modifier, M6).
  "src/ui/styles/components.css .ui-reveal[data-play] > *": { value: exactly("ui-reveal var(--motion-reveal) var(--ease-emphasized) both"), reason: "Moments E1" },
  'src/ui/styles/components.css .ui-stepper[data-play] .ui-stepper__segment[data-state="current"] > .ui-stepper__fill': {
    value: exactly("ui-stepper-fill var(--motion-fill) var(--ease-emphasized) both"),
    reason: "Moments E1",
  },
  "src/ui/styles/components.css .ui-grid--cascade .ui-grid__mark": { value: exactly("ui-grid-cascade var(--motion-base) var(--ease-out) both"), reason: "Moments E2" },
  "src/ui/styles/components.css .ui-pulse[data-play] path": { value: exactly("ui-pulse-draw var(--motion-draw) var(--ease-emphasized) both"), reason: "Moments E2, E5" },
};
const keyframes = (list: { file: string; css: string }[]) =>
  list.flatMap(({ css }) => [...css.matchAll(new RegExp(`@${VENDOR}keyframes\\s+([a-z0-9-]+)`, "gi"))].map((m) => m[1]!));
/**
 * AI-14: `@starting-style` runs a transition when an element first renders, so it may only start what an
 * action renders (DESIGN.md Motion, M6): every rule inside one, or wrapping one, as `file selector`.
 */
function startingStyles(list: { file: string; css: string }[]): string[] {
  const out = new Set<string>();
  for (const { file, css } of list) {
    const stack: string[] = [];
    let text = "";
    for (const char of css) {
      if (char === "{") {
        const selector = text.slice(Math.max(text.lastIndexOf(";"), text.lastIndexOf("}")) + 1).trim().replace(/\s+/g, " ");
        const inside = stack.some((s) => /^@starting-style\b/i.test(s));
        if (/^@starting-style\b/i.test(selector)) {
          // Nested in a rule (`.a { @starting-style { … } }`): that rule; at the top, its own rules (below).
          const owner = [...stack].reverse().find((s) => !s.startsWith("@"));
          for (const one of owner ? layers(owner) : []) out.add(`${file} ${one}`);
        } else if (inside && !selector.startsWith("@")) {
          for (const one of layers(selector)) out.add(`${file} ${one}`);
        }
        stack.push(selector);
        text = "";
      } else if (char === "}") {
        stack.pop();
        text = "";
      } else text += char;
    }
  }
  return [...out];
}
/** What a user's action renders: a dialog opened, a row they added, a toast they caused, a save state that changed. */
const STARTING_STYLES_ALLOWED = [
  "src/ui/styles/components.css .ui-dialog[open]",
  "src/ui/styles/components.css .ui-dialog[open]::backdrop",
  "src/ui/styles/components.css .ui-list-row[data-entered]",
  "src/ui/styles/components.css .ui-list-item[data-entered]",
  "src/ui/styles/components.css .ui-figure[data-changed]",
  "src/ui/styles/components.css .ui-toast",
  "src/ui/styles/components.css .ui-submit-bar__state[data-changed][data-state=\"saving\"]",
  "src/ui/styles/components.css .ui-submit-bar__state[data-changed][data-state=\"saved\"]",
  "src/ui/save/save.css .ui-save-status[data-changed][data-state=\"saving\"] > *",
  "src/ui/save/save.css .ui-save-status[data-changed][data-state=\"saved\"] > *",
];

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
/** FIX-13: components that render a `<select>` of their own instead of the shared SelectField (the one select arrow). */
const ownSelects = (list: { file: string; source: string }[]) =>
  list.filter(({ file, source }) => file !== "src/ui/field.tsx" && /<select\b/.test(source)).map(({ file }) => file);
const inlineStyled = (list: { file: string; source: string }[]) =>
  list.filter(({ source }) => styleProps(source).some((style) => INLINE_STYLE.test(style))).map(({ file }) => file);

describe("anti-AI patterns (mechanical rules)", () => {
  it("draws no gradient at all (AI-1)", () => {
    expect(gradients(sheets).map((d) => `${at(d)} { ${d.property}: ${d.value} }`)).toEqual([]);
  });

  it("drops the native select arrow only in the shared select part (FIX-13)", () => {
    expect(nativeArrowsDropped(sheets)).toEqual(["src/ui/styles/components.css .ui-field__input--select"]);
    expect(nativeArrowsDropped(one(".ex-select { appearance: none; }"))).toEqual(["example.css .ex-select"]);
    expect(nativeArrowsDropped(one(".fd-select { -webkit-appearance: none; }"))).toEqual(["example.css .fd-select"]);
    expect(nativeArrowsDropped(one(".settings-select { appearance: auto; }"))).toEqual([]);
  });

  it("renders every select through SelectField, so there is one select look (FIX-13)", () => {
    expect(components.filter(({ source }) => /<select\b/.test(source)).map(({ file }) => file)).toEqual(["src/ui/field.tsx"]);
    expect(ownSelects(components)).toEqual([]);
    expect(ownSelects([{ file: "src/features/settings/profile-fields.tsx", source: '<select id="settings-time-zone" className="ui-field__input">' }])).toEqual(["src/features/settings/profile-fields.tsx"]);
    expect(ownSelects([{ file: "x.tsx", source: "<select\n  value={v}>" }])).toEqual(["x.tsx"]);
    expect(ownSelects([{ file: "x.tsx", source: "<SelectField label={l}>" }])).toEqual([]);
  });

  it("catches a linear, radial, conic and repeating gradient, in a token too, and a hard-stop chevron (AI-1)", () => {
    expect(gradients(one(".x { background: linear-gradient(90deg, var(--color-primary), var(--color-meal)); }"))).toHaveLength(1);
    expect(gradients(one(".x { background-image: radial-gradient(circle, red, blue); }"))).toHaveLength(1);
    expect(gradients(one(".x { border-image: conic-gradient(red, blue) 1; }"))).toHaveLength(1);
    expect(gradients(one(":root { --aurora: repeating-linear-gradient(red, blue 4px); }"))).toHaveLength(1);
    expect(gradients(one("@media (min-width: 1px) { .x { background: linear-gradient(red, blue); } }"))).toHaveLength(1);
    // The chevron the two selects used to draw from two hard stops, in the sheet it lived in.
    const chevron = ".ex-select { background-image: linear-gradient(45deg, transparent 50%, var(--color-text-muted) 50%), linear-gradient(135deg, var(--color-text-muted) 50%, transparent 50%); }";
    expect(gradients([{ file: "src/features/exercises/exercises.css", css: chevron }])).toHaveLength(1);
    expect(gradients([{ file: "src/features/foods/foods.css", css: chevron.replace(".ex-", ".fd-") }])).toHaveLength(1);
    expect(gradients(one(".x { background: var(--color-surface); }"))).toEqual([]);
    // Vendor-prefixed spellings, and the old WebKit syntax.
    expect(gradients(one(".x { background: -webkit-linear-gradient(red, blue); }"))).toHaveLength(1);
    expect(gradients(one(".x { background: -moz-repeating-radial-gradient(red, blue 4px); }"))).toHaveLength(1);
    expect(gradients(one(".x { background: -webkit-gradient(linear, left top, right top, from(red), to(blue)); }"))).toHaveLength(1);
  });

  it("reads every declaration of every sheet, those after a nested rule included (AI-1, AI-3, AI-10, AI-14)", () => {
    const gradientCalls = (css: string) => [...css.matchAll(GRADIENT)].length;
    for (const sheet of sheets) {
      for (const property of [BACKDROP, RADIUS, ANIMATION, `${VENDOR}appearance`, `${VENDOR}transition(?:-[a-z]+)*`, `${VENDOR}(?:transform|translate|rotate|scale)`]) {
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

  it("blurs behind a surface only on the DESIGN.md Layers selectors (AI-3)", () => {
    expect(outside(backdropBlurs(sheets), BACKDROP_ALLOWED)).toEqual([]);
    expect(stale(backdropBlurs(sheets), BACKDROP_ALLOWED)).toEqual([]);
  });

  it("catches a glass card, the prefixed property, and the bars' blur in another sheet (AI-3)", () => {
    expect(outside(backdropBlurs(one(".ui-card { backdrop-filter: blur(16px); }")), BACKDROP_ALLOWED)).toHaveLength(1);
    expect(outside(backdropBlurs(one(".x { -webkit-backdrop-filter: saturate(180%) blur(20px); }")), BACKDROP_ALLOWED)).toHaveLength(1);
    expect(outside(backdropBlurs(one(".ui-bottom-nav { backdrop-filter: blur(var(--blur-chrome)); }")), BACKDROP_ALLOWED)).toHaveLength(1);
    expect(outside(backdropBlurs([{ file: "src/ui/styles/components.css", css: ".ui-bottom-nav { backdrop-filter: blur(var(--blur-chrome)); -webkit-backdrop-filter: blur(var(--blur-chrome)); }" }]), BACKDROP_ALLOWED)).toEqual([]);
    // The retired token, another layer's blur, a dialog or toast surface, the desktop sidebar.
    expect(outside(backdropBlurs([{ file: "src/ui/styles/components.css", css: ".ui-bottom-nav { backdrop-filter: blur(var(--header-blur)); }" }]), BACKDROP_ALLOWED)).toHaveLength(1);
    expect(outside(backdropBlurs([{ file: "src/ui/styles/components.css", css: ".ui-submit-bar { backdrop-filter: blur(var(--blur-chrome)); }" }]), BACKDROP_ALLOWED)).toHaveLength(1);
    expect(outside(backdropBlurs([{ file: "src/ui/styles/components.css", css: ".ui-dialog { backdrop-filter: blur(var(--blur-scrim)); }" }]), BACKDROP_ALLOWED)).toHaveLength(1);
    expect(outside(backdropBlurs([{ file: "src/ui/styles/components.css", css: ".ui-toast { backdrop-filter: blur(var(--blur-bar)); }" }]), BACKDROP_ALLOWED)).toHaveLength(1);
    expect(outside(backdropBlurs([{ file: "src/ui/styles/components.css", css: ".ui-sidebar { backdrop-filter: blur(var(--blur-chrome)); }" }]), BACKDROP_ALLOWED)).toHaveLength(1);
    expect(outside(backdropBlurs([{ file: "src/ui/save/save.css", css: ".ui-unsent { backdrop-filter: blur(var(--blur-bar)); }" }]), BACKDROP_ALLOWED)).toEqual([]);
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
    expect(offScaleRadii(sheets).map((d) => `${at(d)} { ${d.property}: ${d.value} }`)).toEqual([]);
    expect(outside(pills(sheets), PILLS_ALLOWED)).toEqual([]);
    expect(stale(pills(sheets), PILLS_ALLOWED)).toEqual([]);
  });

  it("catches an off-scale radius (a literal, a calc, a bubbly token, the old 2px marks) and a pill button or bar (AI-10)", () => {
    expect(offScaleRadii(one(".x { border-radius: 8px; }"))).toHaveLength(1);
    expect(offScaleRadii(one(".x { border-radius: calc(var(--radius-control) + 2px); }"))).toHaveLength(1);
    expect(offScaleRadii(one(".x { border-top-left-radius: var(--radius-bubble); }"))).toHaveLength(1);
    expect(offScaleRadii(one(".x { border-radius: 4px / 2px; }"))).toHaveLength(1);
    expect(offScaleRadii(one(".hm__mark { border-radius: 2px; }"))).toHaveLength(1);
    expect(offScaleRadii(one(".x { border-radius: var(--radius-card) var(--radius-card) 0 0; } .y { border-radius: 50%; }"))).toEqual([]);
    expect(offScaleRadii(one(".x { -webkit-border-radius: 16px; }"))).toHaveLength(1);
    expect(offScaleRadii(one(".x { -moz-border-radius-topleft: 12px; }"))).toHaveLength(1);
    // The two 2px marks STYLE-3 exempted, in their own sheets: no exemption left (FIX-13).
    expect(offScaleRadii([{ file: "src/features/heatmap/heatmap.css", css: ".hm__mark { border-radius: 2px; }" }])).toHaveLength(1);
    expect(offScaleRadii([{ file: "src/ui/styles/components.css", css: '.ui-bottom-nav .ui-nav__link[aria-current="page"]::before { border-radius: 0 0 2px 2px; }' }])).toHaveLength(1);
    expect(outside(pills(one(".ui-button { border-radius: var(--radius-pill); }")), PILLS_ALLOWED)).toHaveLength(1);
    expect(outside(pills(one(".ui-button { -webkit-border-radius: var(--radius-pill); }")), PILLS_ALLOWED)).toHaveLength(1);
    expect(outside(pills([{ file: "src/ui/styles/components.css", css: ".ui-badge { border-radius: var(--radius-pill); }" }]), PILLS_ALLOWED)).toEqual([]);
    // The meal bar's pill track (FIX-13: a bar is not a chip).
    expect(outside(pills([{ file: "src/features/meals/meals.css", css: ".ml-bar { border-radius: var(--radius-pill); }" }]), PILLS_ALLOWED)).toHaveLength(1);
  });

  it("animates nothing on its own but the loading spinner (AI-14)", () => {
    expect(outside(animations(sheets), ANIMATIONS_ALLOWED)).toEqual([]);
    expect(stale(animations(sheets), ANIMATIONS_ALLOWED)).toEqual([]);
    expect(keyframes(sheets)).toEqual(["ui-spin", "ui-reveal", "ui-stepper-fill", "ui-grid-cascade", "ui-pulse-draw"]);
    expect(startingStyles(sheets).filter((key) => !STARTING_STYLES_ALLOWED.includes(key))).toEqual([]);
    expect(STARTING_STYLES_ALLOWED.filter((key) => !startingStyles(sheets).includes(key))).toEqual([]);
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
    expect(startingStyles(one(".ui-card { transition: opacity 120ms; @starting-style { opacity: 0; } }"))).toEqual(["example.css .ui-card"]);
    expect(startingStyles(one("@starting-style { .ui-card { opacity: 0; } }"))).toEqual(["example.css .ui-card"]);
    expect(startingStyles(one("@media (min-width: 1px) { @starting-style { .a, .b { opacity: 0; } } }"))).toEqual(["example.css .a", "example.css .b"]);
    // Allowed only on the selectors an action renders, in their own sheet.
    const inComponents = (css: string) => startingStyles([{ file: "src/ui/styles/components.css", css }]);
    expect(inComponents("@starting-style { .ui-dialog[open] { opacity: 0; } }").every((key) => STARTING_STYLES_ALLOWED.includes(key))).toBe(true);
    expect(inComponents("@starting-style { .ui-dialog { opacity: 0; } }").every((key) => STARTING_STYLES_ALLOWED.includes(key))).toBe(false);
    expect(inComponents(".ui-list-row { @starting-style { opacity: 0; } }").every((key) => STARTING_STYLES_ALLOWED.includes(key))).toBe(false);
    expect(startingStyles(one("@starting-style { .ui-list-row[data-entered] { opacity: 0; } }")).every((key) => STARTING_STYLES_ALLOWED.includes(key))).toBe(false);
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

/*
 * DESIGN.md Layers and Motion (DESIGN-2, implemented by DESIGN-3): the tokens, the limits M1-M8, the
 * contrast of text over the translucent layers and their solid fallbacks. Each detector is fed a
 * planted violation below.
 */
const DURATION = String.raw`var\(--motion-(?:press|fast|exit|base|sheet)\)`;
const EASING = String.raw`var\(--ease-(?:out|in|standard)\)`;
/** M5: the only properties that move. */
const MOVING = "opacity|transform|color|background-color|box-shadow";
const TRANSITION_LAYER = new RegExp(`^(?:(?:${MOVING}) ${DURATION} ${EASING}|(?:overlay|display) ${DURATION}(?: ${EASING})? allow-discrete)$`);

/** M1, M2, M5: transitions name a moving property, a --motion-* duration and an --ease-* easing, and nothing else. */
function offContractTransitions(list: { file: string; css: string }[]): string[] {
  const every = (value: string, pattern: RegExp) => layers(value).every((layer) => pattern.test(layer));
  return ruleDeclarationsIn(list, `${VENDOR}transition(?:-[a-z]+)*`)
    .filter(({ property, value }) => {
      if (value === "none") return false;
      switch (property.replace(/^-[a-z]+-/, "")) {
        case "transition":
          return !every(value, TRANSITION_LAYER);
        case "transition-duration":
          return !every(value, new RegExp(`^${DURATION}$`));
        case "transition-timing-function":
          return !every(value, new RegExp(`^${EASING}$`));
        case "transition-property":
          return !every(value, new RegExp(`^(?:${MOVING}|overlay|display)$`));
        case "transition-behavior":
          return !every(value, /^(?:normal|allow-discrete)$/);
        default:
          return true;
      }
    })
    .map((d) => `${at(d)} { ${d.property}: ${d.value} }`);
}

/** M2: easing written anywhere but the --ease-* tokens (the spinner's linear turn aside). */
function rawEasings(list: { file: string; css: string }[]): string[] {
  const raw = /cubic-bezier\(|steps\(|\blinear\(|\bstep-(?:start|end)\b|(?:^|[\s,])(?:ease|ease-in|ease-out|ease-in-out|linear)(?=$|[\s,])/;
  return ruleDeclarationsIn(list, "[a-z-]+")
    .filter(({ property }) => !/^--ease-/.test(property))
    .filter((d) => raw.test(d.value) && !allowedHere(d, ANIMATIONS_ALLOWED))
    .map((d) => `${at(d)} { ${d.property}: ${d.value} }`);
}

/** M2: an --ease-* token is a cubic-bezier with every control point inside 0-1 (no overshoot). */
function overshootingEasings(css: string): string[] {
  return [...tokenValues(css)]
    .filter(([name]) => name.startsWith("--ease-"))
    .filter(([, value]) => {
      const points = /^cubic-bezier\(([^)]*)\)$/.exec(value)?.[1]?.split(",").map(Number);
      return !points || points.length !== 4 || points.some((n) => !(n >= 0 && n <= 1));
    })
    .map(([name, value]) => `${name}: ${value}`);
}

/** M3: on :active only the press scales, each on its own kind of part; no translate or rotate. */
const PRESS_SCALES: Array<{ value: string; parts: RegExp }> = [
  { value: "scale(var(--press-scale))", parts: /^\.ui-button(?:--[a-z]+)?:active|^\.ui-save-status__action:active|^\.ui-unsent__action:active/ },
  { value: "scale(var(--press-scale-small))", parts: /^\.ui-segment__option:active|^\.ui-area-nav__link:active|^\.ui-chip:active/ },
  { value: "scale(0.9)", parts: /^\.ui-bottom-nav \.ui-nav__link:active \.ui-nav__icon$|^\.ui-chrome-nav__link:active \.ui-nav__icon$/ },
];
/** The "Press:" rows of the DESIGN.md Motion table, each part they name (a parenthesised list names parts too). */
function pressPartsNamed(md: string): string[] {
  return [...md.matchAll(/^\| Press: ([^|]+?) \|/gm)].flatMap(([, cell]) =>
    cell!
      .replace(/\(([^)]*)\)/g, ",$1")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean),
  );
}
/** Where each part DESIGN.md names is pressed: the :active selectors and what they must set. */
const PRESS_PARTS: Record<string, Array<{ selector: string; property: "transform" | "background"; value?: string }>> = {
  buttons: [{ selector: ".ui-button:active:not(:disabled)", property: "transform", value: "scale(var(--press-scale))" }],
  primary: [{ selector: ".ui-button--primary:active:not(:disabled)", property: "background" }],
  secondary: [{ selector: ".ui-button--secondary:active:not(:disabled)", property: "background" }],
  ghost: [{ selector: ".ui-button--ghost:active:not(:disabled)", property: "background" }],
  danger: [{ selector: ".ui-button--danger:active:not(:disabled)", property: "background" }],
  "save-status actions": [
    { selector: ".ui-save-status__action:active", property: "transform", value: "scale(var(--press-scale))" },
    { selector: ".ui-unsent__action:active", property: "transform", value: "scale(var(--press-scale))" },
  ],
  chips: [
    { selector: ".ui-chip:active", property: "transform", value: "scale(var(--press-scale-small))" },
    { selector: ".ui-chip:active", property: "background" },
  ],
  "segment options": [
    { selector: ".ui-segment__option:active", property: "transform", value: "scale(var(--press-scale-small))" },
    { selector: ".ui-segment__option:active", property: "background" },
  ],
  "area-nav items": [
    { selector: ".ui-area-nav__link:active", property: "transform", value: "scale(var(--press-scale-small))" },
    { selector: ".ui-area-nav__link:active", property: "background" },
  ],
  "list rows": [
    { selector: ".ui-list-row:has(> .ui-list-row__target--alone:active)", property: "background" },
    { selector: ".ui-list-row__target:not(.ui-list-row__target--alone):active", property: "background" },
  ],
  "sidebar items": [{ selector: ".ui-sidebar .ui-nav__link:active", property: "background" }],
  "bottom-navigation item": [{ selector: ".ui-bottom-nav .ui-nav__link:active .ui-nav__icon", property: "transform", value: "scale(0.9)" }],
  // The admin shield and the news bell are the two top-bar icon links (DESIGN-9): one rule presses both.
  "top-bar icon links": [{ selector: ".ui-chrome-nav__link:active .ui-nav__icon", property: "transform", value: "scale(0.9)" }],
  "admin shield": [{ selector: ".ui-chrome-nav__link:active .ui-nav__icon", property: "transform", value: "scale(0.9)" }],
  "news bell": [{ selector: ".ui-chrome-nav__link:active .ui-nav__icon", property: "transform", value: "scale(0.9)" }],
};
/** Press rules DESIGN.md asks for that no sheet has (`part: selector { property }`). */
function missingPresses(list: { file: string; css: string }[]): string[] {
  const missing: string[] = [];
  for (const [part, rules] of Object.entries(PRESS_PARTS)) {
    for (const { selector, property, value } of rules) {
      const found = ruleDeclarationsIn(list, property).some((d) => layers(d.selector).includes(selector) && (value === undefined || d.value === value));
      if (!found) missing.push(`${part}: ${selector} { ${property}${value ? `: ${value}` : ""} }`);
    }
  }
  return missing;
}
const designMd = readFileSync(`${root}/docs/design/DESIGN.md`, "utf8");
function offContractPresses(list: { file: string; css: string }[]): string[] {
  return ruleDeclarationsIn(list, `${VENDOR}(?:transform|translate|rotate|scale)`)
    .filter((d) => /:active\b/.test(d.selector) && d.value !== "none")
    .filter((d) => {
      if (d.property.replace(/^-[a-z]+-/, "") !== "transform") return true;
      const parts = layers(d.selector);
      return !PRESS_SCALES.some(({ value, parts: allowed }) => value === d.value && parts.every((part) => allowed.test(part)));
    })
    .map((d) => `${at(d)} { ${d.property}: ${d.value} }`);
}

/** The body of every at-rule block of a sheet whose prelude matches `prelude` (nested blocks included). */
function atRuleBodies(css: string, prelude: RegExp): string[] {
  return atRuleBlocks(css, prelude).map(({ body }) => body);
}
/** Like atRuleBodies, with where each block starts in the sheet. */
function atRuleBlocks(css: string, prelude: RegExp): Array<{ index: number; body: string }> {
  const out: Array<{ index: number; body: string }> = [];
  for (const match of css.matchAll(new RegExp(prelude.source, "g"))) {
    let i = css.indexOf("{", match.index!);
    if (i === -1) continue;
    const start = ++i;
    for (let depth = 1; i < css.length && depth > 0; i++) {
      if (css[i] === "{") depth += 1;
      else if (css[i] === "}") depth -= 1;
    }
    out.push({ index: match.index!, body: css.slice(start, i - 1) });
  }
  return out;
}
const NO_BACKDROP_SUPPORT = /@supports not \(\(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\)\)/;
const PREFERS_SOLID = /@media \(prefers-reduced-transparency: reduce\), \(prefers-contrast: more\)/;

/**
 * Layers: each selector of each layer draws its token and blurs with its own token (prefixed for Safari),
 * and both fallbacks (no backdrop-filter; reduced transparency or more contrast) give it the solid token,
 * the second one with no filter. Returns what is missing.
 */
function layerGaps(list: { file: string; css: string }[]): string[] {
  const gaps: string[] = [];
  for (const [layer, { blur, background, selectors }] of Object.entries(LAYERS)) {
    for (const key of selectors) {
      const file = key.slice(0, key.indexOf(" "));
      const selector = key.slice(key.indexOf(" ") + 1);
      const sheet = list.find((s) => s.file === file);
      if (!sheet) {
        gaps.push(`${key}: sheet missing`);
        continue;
      }
      const rulesOf = (css: string, property: string) =>
        ruleDeclarationsIn([{ file, css }], property).filter((d) => layers(d.selector).includes(selector));
      const has = (css: string, property: string, value: string) => rulesOf(css, property).some((d) => d.value === value);
      if (!has(sheet.css, "background", `var(${background})`)) gaps.push(`${key}: background var(${background})`);
      for (const property of ["backdrop-filter", "-webkit-backdrop-filter"]) {
        if (!has(sheet.css, property, `blur(var(${blur}))`)) gaps.push(`${key}: ${property} blur(var(${blur}))`);
      }
      const unsupported = atRuleBodies(sheet.css, NO_BACKDROP_SUPPORT).join("\n");
      if (!has(unsupported, "background", `var(${background}-solid)`)) gaps.push(`${key}: @supports not → var(${background}-solid)`);
      const solid = atRuleBodies(sheet.css, PREFERS_SOLID).join("\n");
      if (!has(solid, "background", `var(${background}-solid)`)) gaps.push(`${key}: reduced transparency / more contrast → var(${background}-solid)`);
      for (const property of ["backdrop-filter", "-webkit-backdrop-filter"]) {
        if (!has(solid, property, "none")) gaps.push(`${key}: reduced transparency / more contrast → ${property}: none`);
      }
      // A fallback wins by coming later (same specificity): after the last rule that draws the layer.
      const lastDrawn = sheet.css.lastIndexOf(`background: var(${background});`);
      for (const [name, prelude] of [["@supports not", NO_BACKDROP_SUPPORT], ["reduced transparency / more contrast", PREFERS_SOLID]] as const) {
        const blocks = atRuleBlocks(sheet.css, prelude).filter(({ body }) => rulesOf(body, "background").length > 0);
        if (blocks.some(({ index }) => index < lastDrawn)) gaps.push(`${key}: ${name} fallback before the rule it overrides`);
      }
      void layer;
    }
  }
  return gaps;
}

/** `rgb(r g b / a%)` composited over an opaque `#rrggbb`, as `#rrggbb`. */
function over(layer: string, below: string): string {
  const m = /^rgb\((\d+) (\d+) (\d+) \/ (\d+)%\)$/.exec(layer);
  if (!m) throw new Error(`not an rgb() with alpha: ${layer}`);
  const alpha = Number(m[4]) / 100;
  return (
    "#" +
    [1, 2, 3]
      .map((i) => Math.round(Number(m[i]) * alpha + parseInt(below.slice(1 + (i - 1) * 2, 3 + (i - 1) * 2), 16) * (1 - alpha)))
      .map((n) => n.toString(16).padStart(2, "0"))
      .join("")
  );
}
/** The brightest content that can pass beneath a layer (DESIGN.md Layers). */
const BRIGHTEST_BELOW = "#f9f9fd";
const TEXT_ON_LAYERS = ["--color-text", "--color-text-muted", "--color-primary", "--color-secondary", "--color-tertiary", "--color-error"];
/** Text colors that read under 4.5:1 on a layer over the brightest content, with no credit for the blur. */
function weakTextOn(layer: string): string[] {
  const ground = over(layer, BRIGHTEST_BELOW);
  return TEXT_ON_LAYERS.filter((name) => contrast(resolve(name), ground) < 4.5);
}

describe("layers and motion (DESIGN.md v2, DESIGN-3)", () => {
  it("defines the motion, press and layer tokens with the DESIGN.md values, and no --header-blur", () => {
    expect(Object.fromEntries([...tokens].filter(([name]) => /^--(?:motion|ease|press|layer|blur)-/.test(name)))).toEqual({
      "--motion-press": "80ms",
      "--motion-fast": "120ms",
      "--motion-exit": "140ms",
      "--motion-base": "180ms",
      "--motion-sheet": "220ms",
      "--ease-out": "cubic-bezier(0.2, 0, 0, 1)",
      "--ease-in": "cubic-bezier(0.4, 0, 1, 1)",
      "--ease-standard": "cubic-bezier(0.2, 0, 0.2, 1)",
      ...EXPRESSIVE_TOKENS,
      "--press-scale": "0.98",
      "--press-scale-small": "0.96",
      "--layer-chrome": "rgb(12 14 17 / 85%)",
      "--layer-chrome-solid": "var(--color-bg)",
      "--layer-bar": "rgb(29 32 36 / 90%)",
      "--layer-bar-solid": "var(--color-surface-high)",
      "--layer-scrim": "rgb(6 7 9 / 56%)",
      "--layer-scrim-solid": "rgb(6 7 9 / 72%)",
      "--blur-chrome": "16px",
      "--blur-bar": "12px",
      "--blur-scrim": "4px",
    });
    for (const { file, css } of sheets) expect(css, file).not.toMatch(/--header-blur/);
  });

  it("keeps the exit duration the components wait for equal to --motion-exit", () => {
    expect(`${MOTION_EXIT_MS}ms`).toBe(tokens.get("--motion-exit"));
  });

  it("caps every productive duration at 240ms, every expressive one at 640ms, and every blur at 16px (M1, Layers)", () => {
    for (const [name, value] of tokens) {
      if (name.startsWith("--motion-")) expect(Number.parseFloat(value), name).toBeLessThanOrEqual(name in EXPRESSIVE_TOKENS ? 640 : 240);
      if (name.startsWith("--blur-")) expect(Number.parseFloat(value), name).toBeLessThanOrEqual(16);
    }
  });

  it("writes every transition with a moving property, a --motion-* duration and an --ease-* easing (M1, M2, M5)", () => {
    expect(offContractTransitions(sheets)).toEqual([]);
    expect(rawEasings(sheets)).toEqual([]);
    expect(overshootingEasings(tokensCss)).toEqual([]);
  });

  it("catches a literal duration, a keyword easing, a raw curve, a layout property and an overshoot (M1, M2, M5)", () => {
    expect(offContractTransitions(one(".x { transition: color 120ms ease; }"))).toHaveLength(1);
    expect(offContractTransitions(one(".x { transition: color var(--motion-fast) ease; }"))).toHaveLength(1);
    expect(offContractTransitions(one(".x { transition: color var(--motion-fast) ease-in-out; }"))).toHaveLength(1);
    expect(offContractTransitions(one(".x { transition: height var(--motion-base) var(--ease-out); }"))).toHaveLength(1);
    expect(offContractTransitions(one(".x { transition: backdrop-filter var(--motion-base) var(--ease-out); }"))).toHaveLength(1);
    expect(offContractTransitions(one(".x { transition: outline-color var(--motion-fast) var(--ease-standard); }"))).toHaveLength(1);
    expect(offContractTransitions(one(".x { transition: all var(--motion-fast) var(--ease-standard); }"))).toHaveLength(1);
    expect(offContractTransitions(one(".x { transition-duration: 300ms; }"))).toHaveLength(1);
    expect(offContractTransitions(one(".x { transition-timing-function: linear; }"))).toHaveLength(1);
    expect(offContractTransitions(one(".x { transition-delay: 1s; }"))).toHaveLength(1);
    expect(offContractTransitions(one(".x { -webkit-transition: color 1s ease; }"))).toHaveLength(1);
    expect(
      offContractTransitions(
        one(
          ".x { transition: color var(--motion-fast) var(--ease-standard), transform var(--motion-fast) var(--ease-out); } .x:active { transition-duration: var(--motion-press); } dialog { transition: overlay var(--motion-exit) allow-discrete, display var(--motion-exit) allow-discrete; } * { transition: none !important; }",
        ),
      ),
    ).toEqual([]);
    expect(rawEasings(one(".x { transition-timing-function: cubic-bezier(0.3, 1.6, 0.6, 1); }"))).toHaveLength(1);
    expect(rawEasings(one(":root { --bounce: cubic-bezier(0.3, 1.6, 0.6, 1); }"))).toHaveLength(1);
    expect(rawEasings(one(".x { animation-timing-function: steps(4); }"))).toHaveLength(1);
    expect(rawEasings(one(".x { transition: color 1s ease; }"))).toHaveLength(1);
    expect(rawEasings(one(".x { background: linear-gradient(red, blue); }"))).toEqual([]);
    expect(rawEasings([{ file: "src/ui/styles/components.css", css: ".ui-loading__spinner { animation: ui-spin 0.8s linear infinite; }" }])).toEqual([]);
    expect(overshootingEasings(":root { --ease-spring: cubic-bezier(0.3, 1.6, 0.6, 1); }")).toHaveLength(1);
    expect(overshootingEasings(":root { --ease-back: cubic-bezier(0.3, -0.4, 0.6, 1); }")).toHaveLength(1);
    expect(overshootingEasings(":root { --ease-steps: steps(4); }")).toHaveLength(1);
    expect(overshootingEasings(":root { --ease-out: cubic-bezier(0.2, 0, 0, 1); }")).toEqual([]);
  });

  it("presses only by the three scales, each on its own kind of part, moving no edge more than 4px (M3)", () => {
    expect(offContractPresses(sheets)).toEqual([]);
    const pressed = (name: string) => Number(tokens.get(name));
    // The widest of each kind: a full-width 358px button at 390px, a 100px chip, a 20px bottom-nav icon.
    expect(((1 - pressed("--press-scale")) * 358) / 2).toBeLessThanOrEqual(4);
    expect(((1 - pressed("--press-scale-small")) * 100) / 2).toBeLessThanOrEqual(4);
    expect(((1 - 0.9) * 20) / 2).toBeLessThanOrEqual(4);
  });

  it("gives every part the DESIGN.md Motion table names its press, chips included (M3)", () => {
    // Read from the table, so a part added there without a press here fails.
    expect(pressPartsNamed(designMd).sort()).toEqual(Object.keys(PRESS_PARTS).sort());
    expect(missingPresses(sheets)).toEqual([]);
  });

  it("catches a part the table names with no press, and a part added to the table (M3)", () => {
    const without = (selector: string) =>
      sheets.map((s) => {
        let css = s.css;
        for (let at = css.indexOf(`${selector} {`); at !== -1; at = css.indexOf(`${selector} {`)) css = css.slice(0, at) + css.slice(css.indexOf("}", at) + 1);
        return { ...s, css };
      });
    expect(missingPresses(without(".ui-chip:active"))).toEqual([
      "chips: .ui-chip:active { transform: scale(var(--press-scale-small)) }",
      "chips: .ui-chip:active { background }",
    ]);
    expect(pressPartsNamed("| Press: toggles, chips | x | same |\n| Press: buttons (primary, save-status actions) | x | y |")).toEqual(["toggles", "chips", "buttons", "primary", "save-status actions"]);
    expect(pressPartsNamed(`${designMd}\n| Press: toggles | x | same |`).sort()).not.toEqual(Object.keys(PRESS_PARTS).sort());
  });

  it("catches a translate, a rotate, a bigger scale, a chip scale on a button and a scale on a row (M3)", () => {
    expect(offContractPresses(one(".ui-button:active { transform: translateY(1px); }"))).toHaveLength(1);
    expect(offContractPresses(one(".ui-button:active { transform: rotate(2deg); }"))).toHaveLength(1);
    expect(offContractPresses(one(".ui-button:active { transform: scale(0.9); }"))).toHaveLength(1);
    expect(offContractPresses(one(".ui-button:active { transform: scale(var(--press-scale-small)); }"))).toHaveLength(1);
    expect(offContractPresses(one(".ui-list-row__target:active { transform: scale(var(--press-scale)); }"))).toHaveLength(1);
    expect(offContractPresses(one(".ui-button:active { translate: 0 1px; }"))).toHaveLength(1);
    expect(offContractPresses(one(".ui-bottom-nav .ui-nav__link:active { transform: scale(0.9); }"))).toHaveLength(1);
    expect(
      offContractPresses(
        one(
          ".ui-button:active:not(:disabled) { transform: scale(var(--press-scale)); } .ui-segment__option:active { transform: scale(var(--press-scale-small)); } .ui-bottom-nav .ui-nav__link:active .ui-nav__icon { transform: scale(0.9); } .ui-skip-link { transform: translateY(-200%); }",
        ),
      ),
    ).toEqual([]);
  });

  it("turns every transition and animation off under prefers-reduced-motion, the dialog scrim's included (M7)", () => {
    const reduced = atRuleBodies(componentsCss, /@media \(prefers-reduced-motion: reduce\)/).join("\n");
    const off = ruleDeclarationsIn([{ file: "components.css", css: reduced }], "transition|animation");
    for (const property of ["transition", "animation"]) {
      const rule = off.find((d) => d.property === property && d.value === "none");
      expect(rule, property).toBeDefined();
      expect(layers(rule!.selector).sort()).toEqual(["*", "*::after", "*::backdrop", "*::before"]);
    }
  });

  it("drops the grey tap flash and lets iOS apply :active (M8)", () => {
    expect(componentsCss).toMatch(/html\s*\{[^}]*-webkit-tap-highlight-color:\s*transparent/);
  });

  it("draws each layer on its token with its own blur and a solid fallback (Layers)", () => {
    expect(layerGaps(sheets)).toEqual([]);
  });

  it("catches a layer on a raw colour, a missing prefix and missing fallbacks (Layers)", () => {
    const nav = (css: string) => layerGaps(sheets.map((s) => (s.file === "src/ui/styles/components.css" ? { ...s, css } : s))).filter((gap) => gap.includes(".ui-bottom-nav"));
    const good = `.ui-bottom-nav { background: var(--layer-chrome); -webkit-backdrop-filter: blur(var(--blur-chrome)); backdrop-filter: blur(var(--blur-chrome)); }
      @supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) { .ui-mobile-header, .ui-bottom-nav { background: var(--layer-chrome-solid); } }
      @media (prefers-reduced-transparency: reduce), (prefers-contrast: more) { .ui-bottom-nav { background: var(--layer-chrome-solid); -webkit-backdrop-filter: none; backdrop-filter: none; } }`;
    expect(nav(good)).toEqual([]);
    expect(nav(good.replace("var(--layer-chrome);", "rgb(12 14 17 / 92%);"))).toHaveLength(1);
    expect(nav(good.replace("-webkit-backdrop-filter: blur(var(--blur-chrome)); ", ""))).toHaveLength(1);
    expect(nav(good.replace(/@supports[^\n]*\n/, ""))).toHaveLength(1);
    expect(nav(good.replace(/@media[^\n]*/, ""))).toHaveLength(3);
    expect(nav(good.replace("backdrop-filter: none; }", "}"))).toHaveLength(1);
    // A fallback placed before the rule it overrides loses to it.
    const [base, ...fallbacks] = good.split("\n");
    expect(nav([...fallbacks, base].join("\n"))).toHaveLength(2);
  });

  it("keeps every text colour at 4.5:1 on the chrome and bar layers over the brightest content (Layers)", () => {
    for (const name of ["--layer-chrome", "--layer-bar"]) expect(weakTextOn(resolve(name)), name).toEqual([]);
    // DESIGN.md's figures, recomputed from the tokens.
    expect(contrast(resolve("--color-text"), over(resolve("--layer-chrome"), BRIGHTEST_BELOW))).toBeCloseTo(12.36, 1);
    expect(contrast(resolve("--color-error"), over(resolve("--layer-bar"), BRIGHTEST_BELOW))).toBeCloseTo(4.54, 1);
    // A lower alpha needs a new calculation: the bar at 88% fails for the error colour.
    expect(weakTextOn("rgb(29 32 36 / 88%)")).toEqual(["--color-error"]);
  });
});


/*
 * DESIGN-4: feature screens use only the v2 primitives. Motion, blur and translucency live in src/ui
 * (Button, Chip, ListRow and ListItem, Dialog, ActionBar, the save states, the busy dim): a feature sheet
 * moves nothing and blurs nothing, and takes every colour and shadow from a token.
 */
const featureSheets = sheets.filter(({ file }) => file.startsWith("src/features/"));

const LOCAL_MOTION = `${VENDOR}(?:transition|animation)(?:-[a-z]+)*|${VENDOR}backdrop-filter|${VENDOR}filter|will-change`;
const LOCAL_MOTION_AT_RULE = new RegExp(`@${VENDOR}keyframes\\b[^{]*|@starting-style\\b`, "gi");
/** Transitions, animations, filters (blur), will-change, keyframes and starting styles a feature sheet sets. */
function localMotion(list: { file: string; css: string }[]): string[] {
  const declared = ruleDeclarationsIn(list, LOCAL_MOTION).map((d) => `${at(d)} { ${d.property}: ${d.value} }`);
  const atRules = list.flatMap(({ file, css }) => [...css.matchAll(LOCAL_MOTION_AT_RULE)].map((m) => `${file} ${m[0].trim()}`));
  return [...declared, ...atRules];
}
/** The same, counted in the raw text with no rule parsing (brace-agnostic cross-check, STYLE-3). */
const LOCAL_MOTION_WORD = new RegExp(
  `(?:^|[^a-z-])(?:${VENDOR}(?:transition|animation|backdrop-filter|filter)(?:-[a-z]+)*\\s*:|will-change\\s*:|@${VENDOR}keyframes\\b|@starting-style\\b)`,
  "gi",
);
const localMotionWords = (css: string) => (css.match(LOCAL_MOTION_WORD) ?? []).length;

/** The CSS named colours (CSS Color 4, all 148 including the grey/gray pairs); `transparent` and `currentColor` are not literals of a colour. */
const NAMED_COLOURS = [
  "aliceblue", "antiquewhite", "aqua", "aquamarine", "azure", "beige", "bisque", "black", "blanchedalmond", "blue",
  "blueviolet", "brown", "burlywood", "cadetblue", "chartreuse", "chocolate", "coral", "cornflowerblue", "cornsilk",
  "crimson", "cyan", "darkblue", "darkcyan", "darkgoldenrod", "darkgray", "darkgreen", "darkgrey", "darkkhaki",
  "darkmagenta", "darkolivegreen", "darkorange", "darkorchid", "darkred", "darksalmon", "darkseagreen",
  "darkslateblue", "darkslategray", "darkslategrey", "darkturquoise", "darkviolet", "deeppink", "deepskyblue",
  "dimgray", "dimgrey", "dodgerblue", "firebrick", "floralwhite", "forestgreen", "fuchsia", "gainsboro",
  "ghostwhite", "gold", "goldenrod", "gray", "green", "greenyellow", "grey", "honeydew", "hotpink", "indianred",
  "indigo", "ivory", "khaki", "lavender", "lavenderblush", "lawngreen", "lemonchiffon", "lightblue", "lightcoral",
  "lightcyan", "lightgoldenrodyellow", "lightgray", "lightgreen", "lightgrey", "lightpink", "lightsalmon",
  "lightseagreen", "lightskyblue", "lightslategray", "lightslategrey", "lightsteelblue", "lightyellow", "lime",
  "limegreen", "linen", "magenta", "maroon", "mediumaquamarine", "mediumblue", "mediumorchid", "mediumpurple",
  "mediumseagreen", "mediumslateblue", "mediumspringgreen", "mediumturquoise", "mediumvioletred", "midnightblue",
  "mintcream", "mistyrose", "moccasin", "navajowhite", "navy", "oldlace", "olive", "olivedrab", "orange",
  "orangered", "orchid", "palegoldenrod", "palegreen", "paleturquoise", "palevioletred", "papayawhip", "peachpuff",
  "peru", "pink", "plum", "powderblue", "purple", "rebeccapurple", "red", "rosybrown", "royalblue", "saddlebrown",
  "salmon", "sandybrown", "seagreen", "seashell", "sienna", "silver", "skyblue", "slateblue", "slategray",
  "slategrey", "snow", "springgreen", "steelblue", "tan", "teal", "thistle", "tomato", "turquoise", "violet",
  "wheat", "white", "whitesmoke", "yellow", "yellowgreen",
];
/** A colour written as a literal (hex, a colour function, a named colour) instead of a token. A name inside a token (`--color-red`) or a longer word is not one. */
const COLOUR_LITERAL = new RegExp(`#[0-9a-f]{3,8}\\b|\\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\\(|(?<![\\w-])(?:${NAMED_COLOURS.join("|")})(?![\\w-])`, "i");
const localColours = (list: { file: string; css: string }[]) =>
  ruleDeclarationsIn(list, "-?-?[a-z][a-z-]*")
    .filter((d) => COLOUR_LITERAL.test(d.value))
    .map((d) => `${at(d)} { ${d.property}: ${d.value} }`);

/** Translucency: an opacity between 0 and 1 (0 hides, as a visually hidden input does; the busy dim is shared). */
const localTranslucency = (list: { file: string; css: string }[]) =>
  ruleDeclarationsIn(list, "opacity")
    .filter((d) => !/^(?:0|1)$/.test(d.value))
    .map((d) => `${at(d)} { ${d.property}: ${d.value} }`);

/** Shadows are lines and bars (an inset in a colour token or currentColor) or a --shadow-* token; nothing else. */
const LINE = /^inset(?: -?\d*\.?\d+(?:px)?){3,4} (?:var\(--color-[a-z-]+\)|currentColor)$/;
const localShadows = (list: { file: string; css: string }[]) =>
  ruleDeclarationsIn(list, `${VENDOR}box-shadow|text-shadow`)
    .filter((d) => d.value !== "none" && !layers(d.value).every((layer) => LINE.test(layer) || /^var\(--shadow-[a-z-]+\)$/.test(layer)))
    .map((d) => `${at(d)} { ${d.property}: ${d.value} }`);

/** DESIGN-9 (NEWS-3): the news dot appears and goes with no motion; any transition or animation on it, in any sheet. */
function newsDotMotion(list: { file: string; css: string }[]): string[] {
  return ruleDeclarationsIn(list, `${VENDOR}(?:transition|animation)(?:-[a-z-]+)?`)
    .filter((d) => d.value !== "none" && layers(d.selector).some((part) => /\.ui-news-dot(?![\w-])/.test(part)))
    .map((d) => `${at(d)} { ${d.property}: ${d.value} }`);
}

describe("the news dot does not animate (DESIGN-9, NEWS-3)", () => {
  it("draws the dot in the primary green at the token size, with no transition or animation in any sheet", () => {
    const own = ruleDeclarationsIn(sheets, "background|width|height").filter((d) => d.selector === ".ui-news-dot");
    expect(own.map((d) => [d.property, d.value]).sort()).toEqual([
      ["background", "var(--color-primary)"],
      ["height", "var(--news-dot-size)"],
      ["width", "var(--news-dot-size)"],
    ]);
    expect(tokens.get("--news-dot-size")).toBe("8px");
    expect(newsDotMotion(sheets)).toEqual([]);
  });

  it("catches a transition, an animation and their vendor-prefixed and longhand forms on the dot, wherever it sits", () => {
    for (const css of [
      ".ui-news-dot { transition: opacity var(--motion-fast) var(--ease-out); }",
      ".ui-chrome-nav__link .ui-news-dot { -webkit-animation: pulse var(--motion-base) infinite; }",
      ".ui-sidebar .ui-news-dot, .x { animation-name: pulse; }",
      ".ui-news-dot { -webkit-transition-property: transform; }",
      "@media (prefers-reduced-motion: no-preference) { .ui-news-label .ui-news-dot { transition-duration: var(--motion-fast); } }",
    ]) {
      expect(newsDotMotion(one(css)), css).toHaveLength(1);
    }
    expect(newsDotMotion(one(".ui-news-dot { transition: none; } .ui-news-dotted { transition: color var(--motion-fast) linear; } .ui-news-label { transition: color var(--motion-fast) linear; }"))).toEqual([]);
  });
});

describe("feature screens use only the v2 primitives (DESIGN-4)", () => {
  it("reads every feature stylesheet", () => {
    expect(featureSheets.map(({ file }) => file)).toContain("src/features/workouts/session/session.css");
    expect(featureSheets.length).toBeGreaterThan(10);
  });

  it("sets no transition, animation, blur, filter, keyframes or starting style in a feature sheet", () => {
    expect(localMotion(featureSheets)).toEqual([]);
    for (const { file, css } of featureSheets) expect(localMotionWords(css), file).toBe(0);
  });

  it("catches local motion and blur: prefixed, nested, and in the raw count too", () => {
    const planted = [
      ".x { transition: color var(--motion-fast) var(--ease-standard); }",
      ".x:active { transition-duration: var(--motion-press); }",
      ".x { -webkit-transition: opacity 1s; }",
      ".x { animation: pulse 1s; }",
      ".x { animation-name: pulse; }",
      ".x { backdrop-filter: blur(var(--blur-bar)); }",
      ".x { -webkit-backdrop-filter: blur(4px); }",
      ".x { filter: blur(2px); }",
      ".x { will-change: transform; }",
      "@media (min-width: 1px) { @supports (display: grid) { .x { transition: none; } } }",
      ".x { color: red; .y { transition: opacity 1s; } }",
    ];
    for (const css of planted) {
      expect(localMotion(one(css)), css).toHaveLength(1);
      expect(localMotionWords(css), css).toBe(1);
    }
    for (const css of ["@keyframes pulse { from { opacity: 0; } }", "@-webkit-keyframes pulse { to { opacity: 1; } }", "@starting-style { .x { opacity: 0; } }"]) {
      expect(localMotion(one(css)), css).toHaveLength(1);
      expect(localMotionWords(css), css).toBe(1);
    }
    expect(localMotion(one(".x { transform: translate(-50%, 50%); opacity: 0; } .ui-list-item { position: relative; }"))).toEqual([]);
    expect(localMotionWords(".x { transform: translateY(50%); text-transform: uppercase; }")).toBe(0);
  });

  it("writes no colour literal, translucency or own shadow in a feature sheet", () => {
    expect(localColours(featureSheets)).toEqual([]);
    expect(localTranslucency(featureSheets)).toEqual([]);
    expect(localShadows(featureSheets)).toEqual([]);
  });

  it("catches a hex, an rgb() or keyword colour, a half opacity and a drop shadow; lets lines, tints and tokens through", () => {
    expect(localColours(one(".x { color: #fff; }"))).toHaveLength(1);
    expect(localColours(one(".x { background: rgb(0 0 0 / 40%); }"))).toHaveLength(1);
    expect(localColours(one(".x { --tint: hsl(10 20% 30%); }"))).toHaveLength(1);
    expect(localColours(one(".x { border-color: white; }"))).toHaveLength(1);
    expect(localColours(one(".x { color: rebeccapurple; }"))).toHaveLength(1);
    expect(localColours(one(".x { outline: 1px solid Tomato; }"))).toHaveLength(1);
    expect(localColours(one(".x { background: lightgoldenrodyellow; }"))).toHaveLength(1);
    expect(NAMED_COLOURS).toHaveLength(148);
    expect(localColours(one(".x { color: var(--color-red); animation-name: none; transition-property: transform; }"))).toEqual([]);
    expect(localColours(one(".x { color: var(--color-text); background: color-mix(in srgb, var(--color-accent) 8%, transparent); border: 1px solid currentColor; }"))).toEqual([]);
    expect(localTranslucency(one(".x { opacity: 0.6; }"))).toHaveLength(1);
    expect(localTranslucency(one(".x { opacity: 0.55; }"))).toHaveLength(1);
    expect(localTranslucency(one(".x { opacity: 0; } .y { opacity: 1; }"))).toEqual([]);
    expect(localShadows(one(".x { box-shadow: 0 4px 16px rgb(0 0 0 / 40%); }"))).toHaveLength(1);
    expect(localShadows(one(".x { -webkit-box-shadow: 0 1px 2px var(--color-bg); }"))).toHaveLength(1);
    expect(localShadows(one(".x { text-shadow: 0 0 4px var(--color-accent); }"))).toHaveLength(1);
    expect(
      localShadows(
        one(".x { box-shadow: inset 0 0 0 1px var(--color-line); } .y { box-shadow: inset 3px 0 0 var(--color-tertiary), inset 0 -2px 0 currentColor; } .z { box-shadow: var(--shadow-float); }"),
      ),
    ).toEqual([]);
  });
});

/*
 * FIX-26: the shared sheets (src/ui) and the app's own (src/app) follow the rule DESIGN-4 set for feature
 * sheets: a tint is a color-mix() of a token, and an outer shadow is a named --shadow-* token. Only tokens.css
 * writes colour and shadow values.
 */
const sharedSheets = sheets.filter(({ file }) => (file.startsWith("src/ui/") || file.startsWith("src/app/")) && file !== "src/ui/styles/tokens.css");

describe("shared and app sheets take every colour and shadow from a token (FIX-26)", () => {
  it("reads the shared sheets and every sheet under src/app", () => {
    const names = sharedSheets.map(({ file }) => file);
    expect(names).toEqual(expect.arrayContaining(["src/ui/styles/components.css", "src/ui/save/save.css", "src/app/login/login.css"]));
    expect(names).not.toContain("src/ui/styles/tokens.css");
    expect(names.filter((file) => file.startsWith("src/app/"))).toEqual(files.filter((file) => file.startsWith("src/app/")));
  });

  it("writes no colour literal and no shadow of its own in src/ui or src/app", () => {
    expect(localColours(sharedSheets)).toEqual([]);
    expect(localShadows(sharedSheets)).toEqual([]);
  });

  it("catches the copied error tint and line, and the dialog's and toast's own drops", () => {
    expect(localColours(one(".login-error { background: rgb(255 115 81 / 10%); }"))).toHaveLength(1);
    expect(localShadows(one(".ui-button--danger { box-shadow: inset 0 0 0 1px rgb(255 115 81 / 35%); }"))).toHaveLength(1);
    expect(localShadows(one(".ui-dialog { box-shadow: 0 16px 48px rgb(0 0 0 / 50%); }"))).toHaveLength(1);
    expect(localShadows(one(".ui-toast { box-shadow: 0 8px 24px rgb(0 0 0 / 35%); }"))).toHaveLength(1);
    expect(localColours(one(".x { background: color-mix(in srgb, var(--color-error) 10%, transparent); }"))).toEqual([]);
    expect(localShadows(one(".x { box-shadow: inset 0 0 0 1px var(--color-error-line); } .y { box-shadow: var(--shadow-dialog); }"))).toEqual([]);
  });

  it("documents every shadow token in DESIGN.md with its value, each a faint dark drop", () => {
    const design = readFileSync(new URL("../../docs/design/DESIGN.md", import.meta.url), "utf8");
    const shadows = [...tokens].filter(([name]) => name.startsWith("--shadow-"));
    expect(shadows.map(([name]) => name)).toEqual(expect.arrayContaining(["--shadow-float", "--shadow-dialog"]));
    for (const [name, value] of shadows) expect(design, name).toContain(`\`${name}: ${value}\``);
  });
});


/*
 * DESIGN.md Motion > Moments (DESIGN-5, MOTION-1): the expressive tier. Only the moments of MOMENTS exist; their
 * tokens are named only by the Moments parts of src/ui (Reveal, Stepper, PulseLine, the grid's cascade), only under
 * prefers-reduced-motion: no-preference, and never by feature code. Only the Pulse line draws a stroke, and no curve
 * overshoots. Each detector is fed a planted violation below.
 */
/** The Moments table of DESIGN.md, each row's name slugged (`| E1 intro step |` → `intro-step`). */
function designMoments(md: string): string[] {
  const section = md.split(/^### Moments\b.*$/m)[1]?.split(/^#{1,3} /m)[0] ?? "";
  return [...section.matchAll(/^\| E\d+ ([^|]+?) \|/gm)].map(([, name]) => name!.trim().toLowerCase().replace(/\s+/g, "-"));
}

/** A compound that is a Moments part: one of the four classes, or an element or modifier of the first three. */
const MOMENT_PART = /\.(?:ui-(?:reveal|stepper|pulse)(?:(?:__|--)[a-z0-9-]+)?|ui-grid--cascade)(?![\w-])/;
/** A selector without :has(), :is(), :where() and :not(): their arguments name other elements, not the one styled. */
function withoutRelational(selector: string): string {
  let out = "";
  for (let i = 0; i < selector.length; ) {
    const open = /^:(?:has|is|where|not)\(/i.exec(selector.slice(i));
    if (!open) {
      out += selector[i];
      i += 1;
      continue;
    }
    i += open[0].length;
    for (let depth = 1; i < selector.length && depth > 0; i += 1) {
      if (selector[i] === "(") depth += 1;
      else if (selector[i] === ")") depth -= 1;
    }
  }
  return out;
}
/** A complex selector's compounds, each with the combinator after it (`" "`, `>`, `+`, `~`; `""` for the last). */
function compounds(selector: string): Array<{ compound: string; next: string }> {
  const out: Array<{ compound: string; next: string }> = [];
  let current = "";
  let combinator = " ";
  let nesting = 0;
  for (const char of withoutRelational(selector).trim()) {
    // Inside [attr] and an argument list (:nth-child(2n + 1)), a space, > + or ~ is not a combinator.
    if (char === "[" || char === "(") nesting += 1;
    if (char === "]" || char === ")") nesting -= 1;
    if (nesting === 0 && /[\s>+~]/.test(char)) {
      if (current) out.push({ compound: current, next: "" });
      current = "";
      if (char !== " " && char.trim() !== "") combinator = char;
      continue;
    }
    if (!current && out.length > 0) {
      out.at(-1)!.next = combinator;
      combinator = " ";
    }
    current += char;
  }
  if (current) out.push({ compound: current, next: "" });
  return out;
}
/**
 * A complex selector that styles a Moments part: the part is its last compound, or an ancestor of it reached only
 * through descendant or child combinators (`.ui-reveal .x`), never a sibling (`+`, `~`) or a :has()/:is()/:where()/
 * :not() argument.
 */
function stylesMomentPart(selector: string): boolean {
  const list = compounds(selector);
  return list.some(({ compound }, i) => MOMENT_PART.test(compound) && list.slice(i, -1).every(({ next }) => next === " " || next === ">"));
}
/** The full selectors a declaration's rule styles, nesting resolved (`&` replaced, or the parent as an ancestor). */
function composedSelectors(d: RuleDeclaration & { within: string[] }): string[] {
  let parts = [""];
  for (const selector of [...d.within, d.selector].filter((s) => s !== "" && !s.startsWith("@"))) {
    const next = layers(selector);
    parts = parts.flatMap((parent) => next.map((part) => (parent === "" ? part : part.includes("&") ? part.replace(/&/g, parent) : `${parent} ${part}`)));
  }
  return parts.filter(Boolean);
}
const inMomentPart = (d: LocatedDeclaration) => d.file.startsWith("src/ui/") && composedSelectors(d).length > 0 && composedSelectors(d).every(stylesMomentPart);
/** The token definitions themselves (tokens.css :root), which name no token in their values. */
const isTokenDefinition = (d: LocatedDeclaration) =>
  d.file === "src/ui/styles/tokens.css" && d.selector === ":root" && d.property in EXPRESSIVE_TOKENS && namesExpressive(d.value) === 0;
/** Every declaration that names an expressive token, as a property or in its value, the token definitions aside. */
const expressiveDeclarations = (list: { file: string; css: string }[]) =>
  locatedDeclarationsIn(list, "-?-?[a-z][a-z0-9-]*").filter((d) => namesExpressive(`${d.property}:${d.value}`) > 0 && !isTokenDefinition(d));
/** Raw mentions the rule parser did not read (brace-agnostic cross-check, STYLE-3), as `file: n unread`. */
function unread(list: { file: string; css: string }[], count: (text: string) => number, parsed: LocatedDeclaration[], skip = 0): string[] {
  return list.flatMap(({ file, css }) => {
    const read = parsed.filter((d) => d.file === file).reduce((n, d) => n + count(`${d.property}:${d.value}`), 0);
    const missed = count(css) - read - (file === "src/ui/styles/tokens.css" ? skip : 0);
    return missed > 0 ? [`${file}: ${missed} unread`] : [];
  });
}

/** An expressive token named anywhere but a Moments part's own rule in a shared sheet (src/ui), or redefined anywhere. */
function expressiveOutsideParts(list: { file: string; css: string }[]): string[] {
  const found = expressiveDeclarations(list);
  const outsideParts = found
    // A Moments part uses a token; it never redefines one (its value lives in tokens.css).
    .filter((d) => d.property in EXPRESSIVE_TOKENS || !inMomentPart(d))
    .map((d) => `${at(d)} { ${d.property}: ${d.value} }`);
  const definitions = list.flatMap(({ file, css }) =>
    locatedDeclarationsIn([{ file, css }], "--[a-z0-9-]+").filter(isTokenDefinition),
  ).length;
  return [...outsideParts, ...unread(list, namesExpressive, found, definitions)];
}

/** An expressive token named by feature code: a feature sheet, or a feature source (an inline style included). */
function expressiveInFeatures(featureCss: { file: string; css: string }[], featureSources: { file: string; source: string }[]): string[] {
  return [
    ...featureCss.filter(({ css }) => namesExpressive(css) > 0).map(({ file }) => file),
    ...featureSources.filter(({ source }) => namesExpressive(source) > 0).map(({ file }) => file),
  ];
}

/** The shared components that draw the Moments (MOTION-2); any other src/ui or src/app component is not one. */
const MOMENT_SOURCES = /^src\/ui\/(?:reveal|stepper|pulse-line)\.tsx$|^src\/ui\/contribution-grid\//;
/** The entries (`key: value`, `...spread`) of a `style={{ … }}` prop, split on its top-level commas. */
function styleEntries(style: string): string[] {
  const body = style.replace(/^style=\{\{/, "").replace(/\}\}$/, "");
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of body) {
    if ("([{".includes(char)) depth += 1;
    if (")]}".includes(char)) depth -= 1;
    if (char === "," && depth === 0) {
      out.push(current.trim());
      current = "";
    } else current += char;
  }
  out.push(current.trim());
  return out.filter(Boolean);
}
/** What a Moments component may set inline from an expressive token: a delay, or a custom property its sheet reads. */
const MOMENT_INLINE_KEY = /^(?:(?:Webkit)?(?:animationDelay|transitionDelay|AnimationDelay|TransitionDelay)|\[?\s*["'`]--[a-z0-9-]+["'`](?:\s+as\s+[\w.]+)?\s*\]?|["'`]--[a-z0-9-]+["'`])\s*:/;
/**
 * An expressive token in an inline style (`style={{ … }}`): in a shared or app component that draws no moment, any
 * mention; in a Moments component, any entry but a delay or a custom property (never a whole animation or transition).
 */
const expressiveInlineStyles = (sources: { file: string; source: string }[]) =>
  sources
    .filter(({ file }) => /^src\/(?:ui|app)\//.test(file))
    .filter(({ file, source }) =>
      styleProps(source).some((style) =>
        MOMENT_SOURCES.test(file)
          ? styleEntries(style).some((entry) => namesExpressive(entry) > 0 && !MOMENT_INLINE_KEY.test(entry))
          : namesExpressive(style) > 0,
      ),
    )
    .map(({ file }) => file);

/** M7: the only prelude expressive CSS may sit in (a media type and more media features may narrow it). */
const NO_PREFERENCE = /^@media (?:(?:only )?[a-z]+ and )?(?:\([^()]+\) and )*\(prefers-reduced-motion: no-preference\)(?: and \([^()]+\))*$/i;
const gated = (within: string[]) => within.some((prelude) => NO_PREFERENCE.test(prelude.replace(/\s*:\s*/g, ": ")));
const KEYFRAMES = new RegExp(`^@${VENDOR}keyframes\\s+([a-z0-9-]+)$`, "i");
const ANIMATION_KEYWORDS =
  /^(?:none|infinite|both|forwards|backwards|normal|reverse|alternate|alternate-reverse|running|paused|linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|initial|inherit|unset|revert)$/i;
/** The keyframes an animation or animation-name value runs. */
const animationNames = (value: string) =>
  layers(value).flatMap((layer) => layer.split(/\s+/).filter((word) => /^[a-z_][a-z0-9_-]*$/i.test(word) && !ANIMATION_KEYWORDS.test(word)));
/**
 * M7: the expressive CSS that is not inside @media (prefers-reduced-motion: no-preference): every declaration naming
 * an expressive token, every animation of a Moments part (whatever its tokens), and the keyframes those run.
 * A productive animation is not judged here: AI-14 allows none but the spinner.
 */
function ungatedMotion(list: { file: string; css: string }[]): string[] {
  const animation = new RegExp(`^${VENDOR}animation(?:-[a-z]+)*$`);
  const all = locatedDeclarationsIn(list, "-?-?[a-z][a-z0-9-]*").filter((d) => !isTokenDefinition(d));
  const expressiveAnimations = all.filter(
    (d) => animation.test(d.property) && d.value !== "none" && !allowedHere(d, ANIMATIONS_ALLOWED) && (namesExpressive(d.value) > 0 || inMomentPart(d)),
  );
  const run = new Set(expressiveAnimations.filter((d) => /^(?:-[a-z]+-)?animation(?:-name)?$/.test(d.property)).flatMap((d) => animationNames(d.value)));
  const keyframesOut = cssTree(list)
    .blocks.filter((b) => run.has(KEYFRAMES.exec(b.prelude)?.[1] ?? "") && !gated(b.within))
    .map((b) => `${b.file} ${b.prelude}`);
  const declarationsOut = all
    // A declaration written straight inside a nested @media has that block as its own selector.
    .filter((d) => (expressiveAnimations.includes(d) || namesExpressive(`${d.property}:${d.value}`) > 0) && !gated([...d.within, d.selector]))
    .map((d) => `${at(d)} { ${d.property}: ${d.value} }`);
  return [...keyframesOut, ...declarationsOut];
}

/** The one selector that may draw a stroke (Moments E2, E5): the Pulse line's path. */
const PULSE_PATH = /^\.ui-pulse(?:\[[^\]]*\]|[.:][\w-]+)*(?: | ?> ?)path$/;
const DASHOFFSET = /stroke-dashoffset/gi;
const namesDashoffset = (text: string) => (text.match(DASHOFFSET) ?? []).length;
/**
 * stroke-dashoffset anywhere but `.ui-pulse path` in a shared sheet, or keyframes only that selector runs; and any
 * component source that sets it (`strokeDashoffset`), since a component's stroke is drawn by its sheet.
 */
function strayDashoffsets(list: { file: string; css: string }[], sources: { file: string; source: string }[]): string[] {
  const pulsePath = (d: LocatedDeclaration) =>
    d.file.startsWith("src/ui/") && composedSelectors(d).length > 0 && composedSelectors(d).every((part) => PULSE_PATH.test(part.trim().replace(/\s+/g, " ")));
  const runners = new Map<string, boolean>();
  for (const d of locatedDeclarationsIn(list, `${VENDOR}animation(?:-name)?`)) {
    for (const name of animationNames(d.value)) runners.set(name, (runners.get(name) ?? true) && pulsePath(d));
  }
  const found = locatedDeclarationsIn(list, "-?-?[a-z][a-z0-9-]*").filter((d) => namesDashoffset(`${d.property}:${d.value}`) > 0);
  const stray = found
    .filter((d) => {
      if (pulsePath(d)) return false;
      const frames = d.within.map((prelude) => KEYFRAMES.exec(prelude)?.[1]).filter((name): name is string => name !== undefined);
      return !(frames.length > 0 && frames.every((name) => runners.get(name) === true));
    })
    .map((d) => `${at(d)} { ${d.property}: ${d.value} }`);
  return [...stray, ...unread(list, namesDashoffset, found), ...sources.filter(({ source }) => /strokeDashoffset|stroke-dashoffset/i.test(source)).map(({ file }) => file)];
}

/** M2: a cubic-bezier() anywhere (sheets and sources) that is not four numbers with x and y in 0–1 (no overshoot). */
function overshootingCurves(texts: { file: string; text: string }[]): string[] {
  return texts.flatMap(({ file, text }) =>
    [...text.matchAll(/cubic-bezier\(([^)]*)\)/gi)]
      .filter(([, args]) => {
        const points = args!.split(",").map((n) => n.trim());
        return points.length !== 4 || points.some((n) => !/^-?\d*\.?\d+$/.test(n) || Number(n) < 0 || Number(n) > 1);
      })
      .map(([whole]) => `${file} ${whole}`),
  );
}

const featureSources = execFileSync("git", ["ls-files", "src/features/*.ts", "src/features/*.tsx"], { cwd: root, encoding: "utf8" })
  .split("\n")
  .filter((file) => file && !/\.test\.tsx?$/.test(file))
  .map((file) => ({ file, source: readFileSync(`${root}/${file}`, "utf8") }));
const scriptSources = execFileSync("git", ["ls-files", "src/*.ts", "src/*.tsx"], { cwd: root, encoding: "utf8" })
  .split("\n")
  .filter((file) => file && !/\.test\.tsx?$/.test(file))
  .map((file) => ({ file, source: readFileSync(`${root}/${file}`, "utf8") }));
/** Feed a planted sheet in place of components.css, with every other sheet as it is. */
const withComponents = (css: string) => sheets.map((s) => (s.file === "src/ui/styles/components.css" ? { ...s, css: `${s.css}\n${css}` } : s));
const shared = (css: string) => [{ file: "src/ui/styles/components.css", css }];

describe("the expressive tier: Moments only (DESIGN-5, MOTION-1)", () => {
  it("lists in MOMENTS exactly the moments of the DESIGN.md Moments table, in its order", () => {
    expect(designMoments(designMd)).toEqual([...MOMENTS]);
    // A row DESIGN.md adds without MOMENTS (or the reverse) is caught.
    const added = designMd.replace(/^(\| E5 first records complete \|.*)$/m, "$1\n| E6 goal reached | x | y |");
    expect(designMoments(added)).not.toEqual([...MOMENTS]);
    expect(designMoments(added)).toEqual([...MOMENTS, "goal-reached"]);
  });

  it("names the expressive tokens only in the Moments parts of src/ui", () => {
    expect(expressiveOutsideParts(sheets)).toEqual([]);
  });

  it("catches an expressive token outside .ui-reveal, .ui-stepper, .ui-pulse and .ui-grid--cascade", () => {
    const inside = [
      "@media (prefers-reduced-motion: no-preference) { .ui-reveal { animation: ui-reveal var(--motion-reveal) var(--ease-emphasized) both; } }",
      ".ui-stepper__segment[aria-current] { animation-duration: var(--motion-fill); }",
      ".ui-pulse path { animation-duration: var(--motion-draw); }",
      ".ui-grid--cascade .ui-grid__col { animation-delay: calc(var(--col) * var(--motion-spread)); }",
      ".ui-reveal { .x { animation-delay: var(--motion-stagger); } }",
      ".ui-reveal .x, .ui-reveal > .y { animation-delay: var(--motion-stagger); }",
      ".ui-stepper { @media (prefers-reduced-motion: no-preference) { animation-duration: var(--motion-fill); } }",
      ".ui-pulse[data-play] path { animation-duration: var(--motion-draw); }",
      ".ui-reveal { & > .x { animation-delay: var(--motion-stagger); } }",
      // An argument list is not a combinator.
      ".ui-reveal:nth-child(2n + 1) .x { animation-delay: var(--motion-stagger); }",
      ".ui-reveal:nth-child(2n+1) > .x { animation-delay: var(--motion-stagger); }",
    ];
    for (const css of inside) expect(expressiveOutsideParts(shared(css)), css).toEqual([]);
    const planted = [
      ".ui-card { animation-duration: var(--motion-reveal); }",
      ".ui-button { transition: opacity var(--motion-fast) var(--ease-emphasized); }",
      ".ui-reveal, .ui-card { animation-duration: var(--motion-reveal); }",
      ".ui-card:not(.ui-reveal) { animation-duration: var(--motion-fill); }",
      ".ui-grid .ui-grid__col { animation-delay: var(--motion-spread); }",
      ".ui-revealed { animation-duration: var(--motion-reveal); }",
      ".ui-pulse { --motion-draw: 900ms; }",
      "@keyframes x { to { opacity: var(--motion-stagger); } }",
      // A rule that only mentions a part styles another element: a :has()/:is()/:where() argument, or a sibling.
      ".ui-card:has(.ui-reveal) { animation-duration: var(--motion-reveal); }",
      ".ui-reveal + .ui-card { animation-duration: var(--motion-reveal); }",
      ".ui-reveal ~ .ui-card { animation-duration: var(--motion-reveal); }",
      ".ui-reveal~.ui-card { animation-duration: var(--motion-reveal); }",
      ":is(.ui-reveal) ~ .ui-dialog { animation-duration: var(--motion-reveal); }",
      ":where(.ui-pulse) .x { animation-duration: var(--motion-draw); }",
      ".ui-reveal + .x .y { animation-delay: var(--motion-stagger); }",
      ".ui-reveal { & + .x { animation-delay: var(--motion-stagger); } }",
      ".ui-reveal { + .x { animation-delay: var(--motion-stagger); } }",
    ];
    for (const css of planted) expect(expressiveOutsideParts(shared(css)), css).toHaveLength(1);
    // The same rule outside src/ui is not a Moments part.
    expect(expressiveOutsideParts([{ file: "src/app/app.css", css: ".ui-reveal { animation-duration: var(--motion-reveal); }" }])).toHaveLength(1);
    // A mention the rule parser cannot read is still counted.
    expect(expressiveOutsideParts(shared(".ui-card { color: red; }\n/ var(--motion-draw) /"))).toEqual(["src/ui/styles/components.css: 1 unread"]);
    // The real sheets with one planted line.
    expect(expressiveOutsideParts(withComponents(".ui-card { transition: opacity var(--motion-reveal) var(--ease-out); }"))).toHaveLength(1);
  });

  it("names no expressive token in feature code: sheets, sources and inline styles (DESIGN-4)", () => {
    expect(featureSources.length).toBeGreaterThan(20);
    expect(expressiveInFeatures(featureSheets, featureSources)).toEqual([]);
  });

  it("catches an expressive token in a feature sheet, a feature source and a feature inline style", () => {
    const sheet = [{ file: "src/features/today/today.css", css: ".td-card { animation-delay: var(--motion-stagger); }" }];
    expect(expressiveInFeatures(sheet, [])).toEqual(["src/features/today/today.css"]);
    for (const source of [
      '<div style={{ animationDuration: "var(--motion-draw)" }} />',
      '<div style={{ ["--d" as string]: "var(--ease-emphasized)" }} />',
      'const delay = "calc(2 * var(--motion-stagger))";',
    ]) {
      expect(expressiveInFeatures([], [{ file: "src/features/x/x.tsx", source }]), source).toEqual(["src/features/x/x.tsx"]);
    }
    // A productive token is not expressive, and a longer name is not the token.
    expect(expressiveInFeatures([], [{ file: "src/features/x/x.tsx", source: '<div style={{ width: "var(--motion-base)" }} data-x="--motion-drawn" />' }])).toEqual([]);
  });

  it("names no expressive token in an inline style of a shared or app component that draws no moment", () => {
    expect(scriptSources.some(({ file }) => file.startsWith("src/app/"))).toBe(true);
    expect(expressiveInlineStyles(scriptSources)).toEqual([]);
  });

  it("catches an expressive token in an inline style under src/ui (outside the Moments parts) and src/app", () => {
    const style = '<div style={{ animationDelay: "var(--motion-stagger)" }} />';
    expect(expressiveInlineStyles([{ file: "src/ui/card.tsx", source: style }])).toEqual(["src/ui/card.tsx"]);
    expect(expressiveInlineStyles([{ file: "src/app/(app)/today/page.tsx", source: style }])).toEqual(["src/app/(app)/today/page.tsx"]);
    expect(expressiveInlineStyles([{ file: "src/ui/dialog.tsx", source: '<div style={{ ["--d" as string]: "var(--ease-emphasized)" }} />' }])).toHaveLength(1);
    // The Moments components set only a delay or a custom property inline from an expressive token.
    const moments = ["src/ui/reveal.tsx", "src/ui/stepper.tsx", "src/ui/pulse-line.tsx", "src/ui/contribution-grid/contribution-grid.tsx"];
    for (const file of moments) {
      expect(expressiveInlineStyles([{ file, source: style }]), file).toEqual([]);
      for (const source of [
        '<div style={{ transitionDelay: "calc(2 * var(--motion-stagger))", width: 1 }} />',
        '<div style={{ ["--reveal-delay" as string]: `calc(${i} * var(--motion-stagger))` }} />',
        '<div style={{ "--col-delay": "calc(var(--c) * var(--motion-spread))" } as CSSProperties} />',
      ]) {
        expect(expressiveInlineStyles([{ file, source }]), source).toEqual([]);
      }
      for (const source of [
        '<div style={{ animation: "ui-reveal var(--motion-reveal) var(--ease-emphasized) both" }} />',
        '<div style={{ transition: "opacity var(--motion-reveal) var(--ease-emphasized)" }} />',
        '<div style={{ animationTimingFunction: "var(--ease-emphasized)" }} />',
        '<div style={{ animationDelay: "0ms", ...{ animationDuration: "var(--motion-draw)" } }} />',
      ]) {
        expect(expressiveInlineStyles([{ file, source }]), source).toEqual([file]);
      }
    }
    expect(expressiveInlineStyles([{ file: "src/ui/card.tsx", source: '<div style={{ width: "var(--motion-base)" }} />' }])).toEqual([]);
  });

  it("caps a productive duration at 240ms and an expressive one at 640ms (M1)", () => {
    expect(slowMotion(withComponents(""))).toEqual([]);
    expect(slowMotion(one(":root { --motion-draw: 641ms; }"))).toHaveLength(1);
    expect(slowMotion(one(":root { --motion-reveal: 0.7s; }"))).toHaveLength(1);
    expect(slowMotion(one(":root { --motion-draw: 640ms; --motion-spread: 460ms; }"))).toEqual([]);
    expect(slowMotion(one(":root { --motion-linger: 300ms; }"))).toHaveLength(1);
    expect(slowMotion(one(".ui-pulse path { animation: ui-pulse-draw 700ms var(--ease-emphasized) both; }"))).toHaveLength(1);
    expect(slowMotion(one(".ui-pulse path { -webkit-animation: ui-pulse-draw var(--motion-draw) var(--ease-emphasized) 160ms both; }"))).toEqual([]);
    // A productive layer reads its token: a productive layer that names an expressive duration is expressive.
    expect(slowMotion(one(".x { transition: opacity 300ms var(--ease-out); }"))).toHaveLength(1);
    expect(slowMotion(one(".x { -webkit-transition: opacity 300ms var(--ease-out); }"))).toHaveLength(1);
    expect(slowMotion(one(".x { transition: opacity var(--motion-base) var(--ease-out), transform 300ms var(--ease-emphasized); }"))).toEqual([]);
    expect(slowMotion(one(".x { transition: opacity 250ms var(--ease-out), transform var(--motion-fill) var(--ease-emphasized); }"))).toHaveLength(1);
  });

  it("writes expressive keyframes and animations only inside @media (prefers-reduced-motion: no-preference) (M7)", () => {
    expect(ungatedMotion(sheets)).toEqual([]);
  });

  it("catches expressive keyframes, an animation and an expressive token outside the no-preference block", () => {
    const gatedCss = [
      "@media (prefers-reduced-motion: no-preference) { @keyframes ui-reveal { from { opacity: 0; } } .ui-reveal { animation: ui-reveal var(--motion-reveal) var(--ease-emphasized) both; } }",
      "@media (prefers-reduced-motion:no-preference) and (min-width: 1024px) { .ui-stepper__segment { animation-duration: var(--motion-fill); } }",
      ".ui-pulse { @media (prefers-reduced-motion: no-preference) { path { animation-name: ui-pulse-draw; } } }",
      ".ui-stepper { @media (prefers-reduced-motion: no-preference) { animation-duration: var(--motion-fill); } }",
      "@media (prefers-reduced-motion: reduce) { * { animation: none !important; } }",
      "@keyframes ui-spin { to { transform: rotate(360deg); } } .ui-loading__spinner { animation: ui-spin 0.8s linear infinite; }",
      "@media screen and (prefers-reduced-motion: no-preference) { .ui-reveal { animation-delay: var(--motion-stagger); } }",
      "@media only screen and (prefers-reduced-motion: no-preference) and (min-width: 1024px) { .ui-reveal { animation-delay: var(--motion-stagger); } }",
      // A productive animation and its keyframes are not judged here (AI-14 allows none but the spinner).
      "@keyframes fade { from { opacity: 0; } } .ui-card { animation: fade var(--motion-base) var(--ease-out); }",
    ];
    for (const css of gatedCss) expect(ungatedMotion(shared(css)), css).toEqual([]);
    const planted = [
      "@keyframes ui-reveal { from { opacity: 0; } } @media (prefers-reduced-motion: no-preference) { .ui-reveal { animation-name: ui-reveal; } }",
      "@-webkit-keyframes ui-draw { from { opacity: 0; } } @media (prefers-reduced-motion: no-preference) { .x { animation: ui-draw var(--motion-draw) var(--ease-emphasized); } }",
      "@media not screen and (prefers-reduced-motion: no-preference) { .ui-reveal { animation-delay: var(--motion-stagger); } }",
      ".ui-reveal { animation: ui-reveal var(--motion-reveal) var(--ease-emphasized) both; }",
      ".ui-reveal { animation-name: ui-reveal; }",
      ".ui-stepper__segment { transition: transform var(--motion-fill) var(--ease-emphasized); }",
      "@media (prefers-reduced-motion: reduce) { .ui-pulse path { animation-duration: var(--motion-draw); } }",
      "@media not (prefers-reduced-motion: no-preference) { .ui-reveal { animation-delay: var(--motion-stagger); } }",
      "@media (prefers-reduced-motion: no-preference), (min-width: 1px) { .ui-reveal { animation-delay: var(--motion-stagger); } }",
      "@supports (display: grid) { .ui-grid--cascade .ui-grid__col { animation-delay: var(--motion-spread); } }",
    ];
    for (const css of planted) expect(ungatedMotion(shared(css)), css).toHaveLength(1);
    expect(ungatedMotion(withComponents(".ui-reveal { animation: ui-reveal var(--motion-reveal) var(--ease-emphasized) both; }"))).toHaveLength(1);
    // A Moments part's animation is expressive even on a productive token.
    expect(ungatedMotion(shared(".ui-pulse path { animation: ui-pulse-draw var(--motion-base) var(--ease-out); } @keyframes ui-pulse-draw { to { opacity: 1; } }"))).toHaveLength(2);
  });

  it("draws a stroke (stroke-dashoffset) only on .ui-pulse path", () => {
    expect(scriptSources.length).toBeGreaterThan(50);
    expect(strayDashoffsets(sheets, scriptSources)).toEqual([]);
  });

  it("catches stroke-dashoffset anywhere else: another selector, keyframes another part runs, a feature sheet and a component", () => {
    const allowed = [
      ".ui-pulse path { stroke-dasharray: 1; stroke-dashoffset: 0; }",
      ".ui-pulse[data-play] > path { stroke-dashoffset: 0; }",
      ".ui-pulse.is-on>path { stroke-dashoffset: 0; }",
      ".ui-pulse { path { stroke-dashoffset: 0; } }",
      "@media (prefers-reduced-motion: no-preference) { @keyframes ui-pulse-draw { from { stroke-dashoffset: 1; } } .ui-pulse path { animation: ui-pulse-draw var(--motion-draw) var(--ease-emphasized) both; } }",
    ];
    for (const css of allowed) expect(strayDashoffsets(shared(css), []), css).toEqual([]);
    const planted = [
      ".ui-card path { stroke-dashoffset: 0; }",
      ".ui-pulse { stroke-dashoffset: 0; }",
      ".ui-pulse path, .ui-chart path { stroke-dashoffset: 0; }",
      ".ui-pulse-line path { stroke-dashoffset: 0; }",
      ".ui-pulse~path { stroke-dashoffset: 0; }",
      ".ui-pulse+path { stroke-dashoffset: 0; }",
      ".ui-pulse ~ path { stroke-dashoffset: 0; }",
      ".ui-pulse { & + path { stroke-dashoffset: 0; } }",
      "@keyframes draw { from { stroke-dashoffset: 1; } } .ui-chart path { animation: draw var(--motion-base) var(--ease-out); }",
      "@keyframes draw { from { stroke-dashoffset: 1; } } .ui-pulse path, .ui-chart path { animation-name: draw; }",
      "@keyframes orphan { from { stroke-dashoffset: 1; } }",
      ".ui-pulse path { transition-property: stroke-dashoffset; } .x { transition: stroke-dashoffset var(--motion-base) var(--ease-out); }",
    ];
    for (const css of planted) expect(strayDashoffsets(shared(css), []), css).toHaveLength(1);
    expect(strayDashoffsets([{ file: "src/features/progress/progress.css", css: ".ui-pulse path { stroke-dashoffset: 0; }" }], [])).toHaveLength(1);
    expect(strayDashoffsets([], [{ file: "src/ui/pulse-line.tsx", source: "<path strokeDashoffset={1} />" }])).toEqual(["src/ui/pulse-line.tsx"]);
    expect(strayDashoffsets([], [{ file: "src/features/x/x.tsx", source: '<path style={{ strokeDashoffset: 0 }} />' }])).toEqual(["src/features/x/x.tsx"]);
    expect(strayDashoffsets(shared(".x { color: red; }\n/ stroke-dashoffset /"), [])).toEqual(["src/ui/styles/components.css: 1 unread"]);
    expect(strayDashoffsets(withComponents(".ui-card path { stroke-dashoffset: 0; }"), scriptSources)).toHaveLength(1);
  });

  it("writes no cubic-bezier with a y value outside 0–1, in any sheet or source (M2)", () => {
    const texts = [...sheets.map(({ file, css }) => ({ file, text: css })), ...scriptSources.map(({ file, source }) => ({ file, text: source }))];
    expect(overshootingCurves(texts)).toEqual([]);
  });

  it("catches an overshooting or unreadable curve wherever it is written, and a linear() easing", () => {
    const sheet = (text: string) => [{ file: "x.css", text }];
    for (const text of [
      ":root { --ease-spring: cubic-bezier(0.3, 1.6, 0.6, 1); }",
      ".ui-reveal { --ease-local: cubic-bezier(0.2, -0.4, 0.2, 1); }",
      ".x { animation-timing-function: cubic-bezier(0.05, 0.7, 0.1, 1.01); }",
      ".x { transition-timing-function: CUBIC-BEZIER(0.1, 0.2, 0.3, 1.5); }",
      ".x { --e: cubic-bezier(0.1, var(--y), 0.3, 1); }",
      ".x { --e: cubic-bezier(1.2, 0.2, 0.3, 1); }",
    ]) {
      expect(overshootingCurves(sheet(text)), text).toHaveLength(1);
    }
    expect(overshootingCurves([{ file: "x.ts", text: 'el.animate(frames, { easing: "cubic-bezier(0.3, 1.6, 0.6, 1)" });' }])).toHaveLength(1);
    expect(overshootingCurves(sheet(":root { --ease-emphasized: cubic-bezier(0.05, 0.7, 0.1, 1); --ease-in: cubic-bezier(0.4, 0, 1, 1); }"))).toEqual([]);
    expect(overshootingCurves(withComponents(".x { --e: cubic-bezier(0.3, 1.6, 0.6, 1); }").map(({ file, css }) => ({ file, text: css })))).toHaveLength(1);
    expect(rawEasings(one(".x { animation-timing-function: linear(0, 1.2 60%, 1); }"))).toHaveLength(1);
    expect(rawEasings(one(".x { background: linear-gradient(red, blue); }"))).toEqual([]);
  });
});
