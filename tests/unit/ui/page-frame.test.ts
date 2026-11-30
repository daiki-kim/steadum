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

/** The screen components the frame draws, by file. */
const FRAMED: Record<string, string[]> = {
  "src/features/exercises/screens.tsx": ["ExerciseCatalogScreen", "NewExerciseScreen", "ExerciseDetailScreen"],
  "src/features/foods/screens.tsx": ["FoodCatalogScreen", "NewFoodScreen", "FoodDetailScreen"],
  "src/features/menus/screens.tsx": ["MenuListScreen", "NewMenuScreen", "MenuDetailScreen"],
  "src/features/templates/screens.tsx": ["TemplateListScreen", "NewTemplateScreen", "TemplateDetailScreen"],
  "src/features/goals/goals-screen.tsx": ["GoalsScreen"],
  "src/features/body/body-records-screen.tsx": ["BodyRecordsScreen"],
  "src/features/workouts/history/history-screen.tsx": ["WorkoutHistoryScreen"],
  "src/features/workouts/progress/progress-screen.tsx": ["ExerciseProgressScreen"],
  "src/features/meals/targets-screen.tsx": ["NutritionTargetsScreen"],
};
/** Screens with their own layout: the session and the day screens (UX-1), Today and Progress (dashboards), Settings. */
const OWN_LAYOUT = [
  "src/features/workouts/session/session-screen.tsx",
  "src/features/workouts/session/day-screen.tsx",
  "src/features/meals/day-screen.tsx",
  "src/features/today/today-screen.tsx",
  "src/features/progress/progress-screen.tsx",
  "src/features/settings/settings-screen.tsx",
];
/** The detail screens whose read states come from ResourceView (P5). */
const RESOURCE_VIEWS = [
  "src/features/exercises/screens.tsx",
  "src/features/foods/screens.tsx",
  "src/features/menus/screens.tsx",
  "src/features/templates/screens.tsx",
  "src/features/workouts/session/session-screen.tsx",
  "src/features/workouts/progress/progress-screen.tsx",
];
/** The detail screens whose archive card is the shared ArchiveSection (G3). */
const ARCHIVES = ["src/features/exercises/screens.tsx", "src/features/foods/screens.tsx", "src/features/menus/screens.tsx", "src/features/templates/template-editor.tsx"];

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

describe("the page frame (UI-4)", () => {
  it("draws every list, detail and edit screen: one <Page>, no title, back link or read state of its own", () => {
    for (const [file, screens] of Object.entries(FRAMED)) {
      const source = read(file);
      for (const screen of screens) {
        const body = functionBody(source, screen);
        expect(body, `${file} ${screen}`).not.toBe("");
        // One frame per screen: each opening tag is the one closing `</Page>`.
        expect(count(body, /<Page\b/g), `${file} ${screen}`).toBe(1);
        expect(count(body, /<\/Page>/g), `${file} ${screen}`).toBe(1);
      }
      // The frame owns the title, the back link and the header row.
      expect(count(source, /<h1\b/g), file).toBe(0);
      expect(count(source, /ui-page-title/g), file).toBe(0);
      expect(count(source, /<BackLink\b/g), file).toBe(0);
      expect(count(source, /-header\b/g), file).toBe(0);
      // Read states come from ResourceView or a part of the body, never drawn beside the frame.
      expect(count(source, /<NotFound\b/g), file).toBe(0);
    }
  });

  it("names every other screen with its own layout, and those leave the frame out", () => {
    const screens = execFileSync("git", ["ls-files", "src/features/**/*screen*.tsx", "src/features/**/screens.tsx"], { cwd: root, encoding: "utf8" })
      .split("\n")
      .filter((file) => file && !file.endsWith(".test.tsx"));
    expect(screens.length).toBeGreaterThan(10);
    expect(screens.sort()).toEqual([...Object.keys(FRAMED), ...OWN_LAYOUT].sort());
    for (const file of OWN_LAYOUT) expect(count(read(file), /<Page\b/g), file).toBe(0);
  });

  it("reads detail resources through ResourceView (loading, unavailable, not found, kept data)", () => {
    for (const file of RESOURCE_VIEWS) {
      const source = read(file);
      expect(count(source, /<ResourceView\b/g), file).toBeGreaterThan(0);
      expect(count(source, /<Loading\b/g), file).toBe(0);
      expect(count(source, /<Unavailable\b/g), file).toBe(0);
    }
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
