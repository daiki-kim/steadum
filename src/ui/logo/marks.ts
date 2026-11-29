/**
 * The one source of the Steadum mark, logo D "Calm Pulse" (PO 2026-11-29): a
 * flat line with one gentle peak. Both the `Logo` component and the icon files
 * in src/app (written by ./generate-icons.ts) are drawn from these paths.
 *
 * Three drawings on the same 48×48 grid: the regular one, and thicker ones
 * with a higher peak for 32px and 16px, where the regular 4-unit line would
 * thin out to a hairline.
 */

export type LogoMarkVariant = "regular" | "small" | "tiny";

export type LogoMarkDrawing = {
  /** Line width in viewBox units. */
  stroke: number;
  /** The two flat lines (text color). */
  lines: readonly [string, string];
  /** The peak between them (primary accent, the only green in the mark). */
  peak: string;
};

export const LOGO_MARKS: Readonly<Record<LogoMarkVariant, LogoMarkDrawing>> = {
  regular: { stroke: 4, lines: ["M5 30H19", "M32 30H43"], peak: "M19 30C22.5 30 22.5 15 25.5 15C28.5 15 28.5 30 32 30" },
  small: { stroke: 5.5, lines: ["M4 32H18", "M33 32H44"], peak: "M18 32C22 32 22 13 25.5 13C29 13 29 32 33 32" },
  tiny: { stroke: 7, lines: ["M4 33H17", "M34 33H44"], peak: "M17 33C21.5 33 21.5 11 25.5 11C29.5 11 29.5 33 34 33" },
};

/** The drawing for a mark shown `size` CSS pixels wide: the 16px one below 24px, the 32px one up to 32px. */
export function markVariantFor(size: number): LogoMarkVariant {
  if (size < 24) return "tiny";
  if (size <= 32) return "small";
  return "regular";
}

/** --color-text and --color-primary (src/ui/styles/tokens.css), for the image files that cannot read CSS. */
export const markColors = { line: "#f9f9fd", peak: "#5fb88d" } as const;
/** The pair for a light background (DESIGN.md Logo). */
export const LIGHT_COLORS = { line: "#15181b", peak: "#3f8f69" } as const;
/** --color-surface: the dark face of the app and tile icons. */
const TILE = "#171a1d";

/** Vertical middle of a drawing's ink (the peak's top to the line's bottom edge), to center it in an icon. */
function inkMiddle({ stroke, peak, lines }: LogoMarkDrawing): number {
  const top = Number(/C[\d.]+ [\d.]+ [\d.]+ [\d.]+ [\d.]+ ([\d.]+)/.exec(peak)![1]) - stroke / 2;
  const bottom = Number(/^M[\d.]+ ([\d.]+)H/.exec(lines[0])![1]) + stroke / 2;
  return (top + bottom) / 2;
}

function paths(drawing: LogoMarkDrawing, color: (part: "line" | "peak") => string): string {
  const attrs = `stroke-width="${drawing.stroke}" stroke-linecap="round"`;
  return [
    `<path ${color("line")} d="${drawing.lines[0]}" ${attrs}/>`,
    `<path ${color("peak")} d="${drawing.peak}" ${attrs} stroke-linejoin="round"/>`,
    `<path ${color("line")} d="${drawing.lines[1]}" ${attrs}/>`,
  ].join("");
}

/**
 * The mark scaled by `scale` into the middle of a 48×48 square (ink centered
 * vertically), on a dark face with corner radius `radius`.
 */
function onFace(drawing: LogoMarkDrawing, scale: number, radius: number): string {
  const dx = 24 - 24 * scale;
  const dy = 24 - inkMiddle(drawing) * scale;
  const color = (part: "line" | "peak") => `stroke="${markColors[part]}"`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none">` +
    `<rect width="48" height="48" rx="${radius}" fill="${TILE}"/>` +
    `<g transform="translate(${round(dx)} ${round(dy)}) scale(${scale})">${paths(drawing, color)}</g>` +
    `</svg>\n`
  );
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * src/app/icon.svg, the browser tab icon: the 32px drawing on no background,
 * in the light-background colors when the system is light (the tab strip
 * follows it).
 */
export function faviconSvg(): string {
  const style =
    `.line { stroke: ${markColors.line}; } .peak { stroke: ${markColors.peak}; } ` +
    `@media (prefers-color-scheme: light) { .line { stroke: ${LIGHT_COLORS.line}; } .peak { stroke: ${LIGHT_COLORS.peak}; } }`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none">` +
    `<style>${style}</style>` +
    paths(LOGO_MARKS.small, (part) => `class="${part}"`) +
    `</svg>\n`
  );
}

/** Share of a tile icon the mark spans (the original's 84px mark on a 128px face). */
const MARK_ON_FACE = 84 / 128;

/**
 * The PNG/ICO tab icon for browsers without SVG icons, `size` pixels square: a
 * rounded dark tile, so the light lines show on a light tab strip too. The
 * mark takes the drawing of its own shown size.
 */
export function tileIconSvg(size: number): string {
  const scale = 0.8;
  return onFace(LOGO_MARKS[markVariantFor(size * scale)], scale, 10);
}

/** src/app/apple-icon.png (180px): the regular mark on a full dark face; the home screen rounds the corners itself. */
export function appleIconSvg(): string {
  return onFace(LOGO_MARKS.regular, MARK_ON_FACE, 0);
}
