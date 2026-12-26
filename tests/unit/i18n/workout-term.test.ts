import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { readCatalogFiles } from "@/i18n/catalog-files";

const messagesDir = fileURLToPath(new URL("../../../messages/", import.meta.url));

/**
 * The workout area is 「ワークアウト」 in Japanese (WK-1, PO 2026-12-26): it
 * covers running and walking as well as strength training, so 「筋トレ」 may
 * only name strength training itself. Those messages are listed here by key;
 * there are none yet.
 */
const STRENGTH_TRAINING_ONLY = new Set<string>([]);

const OLD_TERMS = /筋トレ|トレーニング/;

function leaves(value: unknown, prefix = ""): [string, string][] {
  if (typeof value === "string") return [[prefix, value]];
  if (value && typeof value === "object") return Object.entries(value).flatMap(([key, child]) => leaves(child, prefix ? `${prefix}.${key}` : key));
  return [];
}

function oldTermMessages(catalog: unknown): string[] {
  return leaves(catalog)
    .filter(([key, text]) => OLD_TERMS.test(text) && !STRENGTH_TRAINING_ONLY.has(key))
    .map(([key, text]) => `${key}: ${text}`);
}

const { catalogs } = readCatalogFiles(messagesDir);
const ja = new Map(leaves(catalogs.ja));
const en = new Map(leaves(catalogs.en));

describe("workout area term (WK-1)", () => {
  it("the detector catches the old term anywhere in a nested catalog", () => {
    expect(oldTermMessages({ a: { b: "筋トレの履歴" }, c: "トレーニングテンプレート", d: "ワークアウト" })).toEqual(["a.b: 筋トレの履歴", "c: トレーニングテンプレート"]);
  });

  it("no ja message names the area 筋トレ or トレーニング", () => {
    expect(oldTermMessages(catalogs.ja)).toEqual([]);
  });

  it("every key left out is a real message (the list does not go stale)", () => {
    for (const key of STRENGTH_TRAINING_ONLY) expect(ja.has(key), key).toBe(true);
  });

  const labels: [key: string, jaText: string, enText: string][] = [
    ["app.description", "ワークアウト・食事・体組成をすばやく記録して推移を振り返る", "Log workouts, meals and body composition quickly and review how they trend"],
    ["nav.workouts", "ワークアウト", "Workouts"],
    ["pages.workouts.title", "ワークアウト", "Workouts"],
    ["workouts.day.title", "ワークアウト", "Workouts"],
    ["workouts.session.eyebrow", "ワークアウト", "Workout"],
    ["workouts.session.backToWorkouts", "ワークアウトへ戻る", "Back to workouts"],
    ["workoutArea.label", "ワークアウトのメニュー", "Workout sections"],
    ["workoutHistory.title", "ワークアウトの履歴", "Workout history"],
    ["workoutHistory.emptyAction", "ワークアウトを記録する", "Record a workout"],
    ["workoutProgress.emptyAction", "ワークアウトを記録する", "Record a workout"],
    ["progressScreen.exercises.emptyAction", "ワークアウトを記録する", "Log a workout"],
    ["heatmap.workouts.title", "ワークアウトの継続", "Workout consistency"],
    ["heatmap.workouts.emptyAction", "ワークアウトを記録する", "Log a workout"],
    ["today.workout.title", "ワークアウト", "Workout"],
    ["templates.title", "ワークアウトテンプレート", "Workout templates"],
    ["templates.backToList", "ワークアウトテンプレートへ戻る", "Back to workout templates"],
    ["accountDeletion.itemWorkouts", "ワークアウト: セッション・テンプレート・自作種目", "Workouts: sessions, templates, custom exercises"],
  ];
  for (const [key, jaText, enText] of labels) {
    it(`${key} names the area ワークアウト`, () => {
      expect(ja.get(key)).toBe(jaText);
      expect(en.get(key)).toBe(enText);
    });
  }
});
