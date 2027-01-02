import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * UI-4 (audit P1, P5): every list, detail and edit screen is drawn in the one
 * `Page` frame (its title, back link and spacing come from src/ui), and the
 * screens that keep their own layout (UX-1) are named here. Read from the
 * source, so a new screen file fails until it is placed on one side.
 */
const root = fileURLToPath(new URL("../../../", import.meta.url));
const read = (file: string) => readFileSync(`${root}/${file}`, "utf8");

/** The screen components the frame draws. */
const FRAMED = [
  "ExerciseCatalogScreen",
  "NewExerciseScreen",
  "ExerciseDetailScreen",
  "FoodCatalogScreen",
  "NewFoodScreen",
  "FoodDetailScreen",
  "MenuListScreen",
  "NewMenuScreen",
  "MenuDetailScreen",
  "TemplateListScreen",
  "NewTemplateScreen",
  "TemplateDetailScreen",
  "GoalsScreen",
  "BodyRecordsScreen",
  "WorkoutHistoryScreen",
  "ExerciseProgressScreen",
  "NutritionTargetsScreen",
  // DESIGN-6: the Settings list and its category pages.
  "SettingsIndex",
  "SettingsCategoryPage",
  // DESIGN-9: the admin console's sections.
  "InvitesScreen",
  "AllowlistScreen",
  // NEWS-2: the console's news list and its create and edit pages.
  "NewsListScreen",
  "NewNewsScreen",
  "EditNewsScreen",
];
/** Screens drawn in a framed screen of their feature (DESIGN-6: a Settings category in SettingsCategoryPage). */
const FRAMED_IN: Record<string, string> = { LocaleSettings: "SettingsCategoryPage", MetabolismSettings: "SettingsCategoryPage" };
/** Screens with their own layout: the session and the day screens (UX-1), Today and Progress (dashboards). */
const OWN_LAYOUT = ["SessionScreen", "WorkoutDayScreen", "MealDayScreen", "TodayScreen", "ProgressScreen"];
/**
 * Parts a page renders on the server and hands to its screen (ONB-2: the intro's replay; DESIGN-6: the account, export
 * and withdrawal cards of their Settings pages).
 */
const SLOTS = ["OnboardingReplay", "AccountSection", "ExportSection", "DeleteAccountSection"];
/** Routes of the signed-in app that draw no feature screen (`/admin` only redirects to its first section, DESIGN-9). */
const NOT_SCREENS = ["src/app/(app)/save-fixture/page.tsx", "src/app/admin/page.tsx"];
/** The screens whose read states come from ResourceView (P5). */
const RESOURCE_VIEWS = [
  "ExerciseDetailScreen",
  "FoodDetailScreen",
  "MenuDetailScreen",
  "MenuListScreen",
  "TemplateDetailScreen",
  "TemplateListScreen",
  "SessionScreen",
  "ExerciseProgressScreen",
  "GoalsScreen",
  "BodyRecordsScreen",
  "NutritionTargetsScreen",
  "LocaleSettings",
  "MetabolismSettings",
  "InvitesScreen",
  "AllowlistScreen",
  "NewsListScreen",
  "EditNewsScreen",
];
/** The detail screens whose archive card is the shared ArchiveSection (G3). */
const ARCHIVES = ["src/features/exercises/screens.tsx", "src/features/foods/screens.tsx", "src/features/menus/screens.tsx", "src/features/templates/screens.tsx"];

const tracked = (...patterns: string[]) =>
  execFileSync("git", ["ls-files", ...patterns], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
const featureFiles = tracked("src/features/").filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"));

/** The file under src/features that defines `export function <name>(`. */
function definitionOf(name: string): string {
  const files = featureFiles.filter((file) => read(file).includes(`export function ${name}(`));
  expect(files, name).toHaveLength(1);
  return files[0]!;
}

/** Every route of the signed-in app (the admin console included, DESIGN-9) with the feature screens its page renders. */
function routes(): Array<{ page: string; screens: string[] }> {
  return tracked("src/app/(app)/", "src/app/admin/").filter((file) => file.endsWith("/page.tsx")).map((page) => {
    const source = read(page);
    const imported = [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*"@\/features\/[^"]+"/g)].flatMap(([, names]) => names!.split(",").map((name) => name.trim().split(/\s+as\s+/).at(-1)!));
    const screens = [...new Set([...source.matchAll(/<([A-Z][A-Za-z0-9]*)\b/g)].map(([, name]) => name!))].filter((name) => imported.includes(name));
    return { page, screens };
  });
}

/** The body of `export function <name>(…) { … }` in `source`, braces balanced. */
function functionBody(source: string, name: string): string {
  const start = source.indexOf(`export function ${name}(`);
  if (start < 0) return "";
  const open = source.indexOf("{\n", start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(open, i + 1);
  }
  return "";
}

const count = (source: string, pattern: RegExp) => source.match(pattern)?.length ?? 0;

/** Every `<Loading` and `<Unavailable` element of a source (ResourceView draws those for a screen that reads through it). */
const ownReadStates = (source: string) => [...source.matchAll(/<(?:Loading|Unavailable)\b/g)].map(([match]) => match);

describe("the page frame (UI-4)", () => {
  it("places every route's screen on one side: framed or with its own layout", () => {
    const all = routes();
    expect(all.length).toBeGreaterThan(20);
    const listed = new Set([...FRAMED, ...Object.keys(FRAMED_IN), ...OWN_LAYOUT, ...SLOTS]);
    for (const { page, screens } of all) {
      if (NOT_SCREENS.includes(page)) {
        expect(screens, page).toEqual([]);
        continue;
      }
      expect(screens.length, page).toBeGreaterThan(0);
      for (const screen of screens) expect(listed.has(screen), `${page} renders ${screen}`).toBe(true);
    }
    // And every listed screen is still a route's screen (no stale entry).
    const rendered = new Set(all.flatMap((route) => route.screens));
    for (const screen of listed) expect(rendered.has(screen), screen).toBe(true);
  });

  it("draws every framed screen in one <Page>, with no title, back link or not-found of its own", () => {
    for (const screen of FRAMED) {
      const file = definitionOf(screen);
      const body = functionBody(read(file), screen);
      expect(body, `${file} ${screen}`).not.toBe("");
      // One frame per screen: each opening tag is the one closing `</Page>`.
      expect(count(body, /<Page\b/g), `${file} ${screen}`).toBe(1);
      expect(count(body, /<\/Page>/g), `${file} ${screen}`).toBe(1);
      // The frame owns the title, the back link and the header row.
      for (const [what, pattern] of [
        ["h1", /<h1\b/g],
        ["page title", /ui-page-title/g],
        ["back link", /<BackLink\b/g],
        ["header", /-header\b/g],
        ["not found", /<NotFound\b/g],
      ] as const) {
        expect(count(read(file), pattern), `${file}: ${what}`).toBe(0);
      }
    }
  });

  it("draws every screen framed in another in exactly one of that framed screen, with no title or back link of its own", () => {
    for (const [screen, frame] of Object.entries(FRAMED_IN)) {
      expect(FRAMED, frame).toContain(frame);
      const file = definitionOf(screen);
      const body = functionBody(read(file), screen);
      expect(count(body, new RegExp(`<${frame}\\b`, "g")), `${file} ${screen}`).toBe(1);
      expect(count(body, /<Page\b/g), `${file} ${screen}`).toBe(0);
      for (const pattern of [/<h1\b/g, /ui-page-title/g, /<BackLink\b/g]) expect(count(read(file), pattern), `${file}: ${pattern}`).toBe(0);
    }
  });

  it("leaves the frame out of the screens with their own layout", () => {
    for (const screen of OWN_LAYOUT) {
      const file = definitionOf(screen);
      expect(count(functionBody(read(file), screen), /<Page\b/g), `${file} ${screen}`).toBe(0);
    }
  });

  it("places the frame's notices (the area hint, ONB-2) under the title of every screen with its own layout", () => {
    // Page places them in its notices slot; a screen with its own layout places them itself.
    for (const screen of OWN_LAYOUT) {
      const file = definitionOf(screen);
      expect(count(read(file), /<FrameNotices\b/g), `${file} ${screen}`).toBe(1);
    }
    expect(count(read("src/ui/page.tsx"), /<FrameNoticeContent \/>/g)).toBe(2);
  });

  it("reads through ResourceView (loading, unavailable, not found, kept data), never its own read states", () => {
    for (const screen of RESOURCE_VIEWS) {
      const file = definitionOf(screen);
      const body = functionBody(read(file), screen);
      expect(count(body, /<ResourceView\b/g), `${file} ${screen}`).toBe(1);
      // The whole defining file (UI-9): a helper component next to the screen would draw the same own read state.
      expect(ownReadStates(read(file)), `${file} ${screen}`).toEqual([]);
    }
  });

  it("catches an own read state anywhere in the screen's file, a helper beside the screen included (UI-9)", () => {
    const helper = `export function XScreen() {\n  return <ResourceView query={q}>{() => <Rows />}</ResourceView>;\n}\n\nfunction Rows() {\n  if (q.isPending) return <Loading />;\n  return <Unavailable headingLevel={3} />;\n}\n`;
    expect(count(functionBody(helper, "XScreen"), /<Loading\b|<Unavailable\b/g)).toBe(0);
    expect(ownReadStates(helper)).toEqual(["<Loading", "<Unavailable"]);
    expect(ownReadStates("import { Loading, Unavailable } from \"@/ui\";\nconst x = <ResourceView />;\n")).toEqual([]);
  });

  it("puts the archive card last with the shared ArchiveSection", () => {
    for (const file of ARCHIVES) {
      const source = read(file);
      expect(count(source, /<ArchiveSection\b/g), file).toBe(1);
      expect(count(source, /useSaveAction\(/g), file).toBe(0);
      expect(source, file).not.toMatch(/archive\.(?:hint|heading|action|restore)\b/);
    }
  });
});
