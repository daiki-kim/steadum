import { describe, expect, it } from "vitest";

import type { Exercise as CatalogExercise } from "@/shared/exercises";

import {
  draftFromExercise,
  EMPTY_DRAFT,
  filterExercises,
  filtersFromSearchParams,
  filtersToSearchParams,
  hasNonLatinLetters,
  isShown,
  NO_FILTERS,
  SHOWN_CATEGORIES,
  SHOWN_RECORD_MODES,
  toCreateBody,
  toUpdateBody,
  validateDraft,
  type Exercise,
  type ExerciseDraft,
} from "./model";

function exercise(overrides: Partial<Exercise> = {}): Exercise {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Barbell Bench Press",
    category: "chest",
    muscleTags: ["pectoralis-major"],
    equipment: "barbell",
    recordMode: "weighted",
    sideMultiplier: 1,
    common: true,
    archived: false,
    inUse: false,
    version: 1,
    ...overrides,
  };
}

const bench = exercise();
const dbBench = exercise({ id: "2", name: "Dumbbell Bench Press", equipment: "dumbbell", sideMultiplier: 2 });
const pullUp = exercise({ id: "3", name: "Pull-Up", category: "back", equipment: "bodyweight", recordMode: "bodyweight" });
const mine = exercise({ id: "4", name: "ＭＹプレス", common: false, equipment: "machine" });
const archived = exercise({ id: "5", name: "古いカール", common: false, category: "arms", archived: true });
const all = [bench, dbBench, pullUp, mine, archived];

describe("cardio stays off these screens until WK-4 (WK-3)", () => {
  const catalogRow = (overrides: Partial<CatalogExercise>): CatalogExercise => ({ ...bench, ...overrides });

  it("shows strength exercises only: a cardio category or record format is left out", () => {
    expect(isShown(catalogRow({}))).toBe(true);
    expect(isShown(catalogRow({ recordMode: "bodyweight" }))).toBe(true);
    expect(isShown(catalogRow({ category: "cardio", recordMode: "cardio" }))).toBe(false);
    expect(isShown(catalogRow({ category: "cardio" }))).toBe(false);
    expect(isShown(catalogRow({ recordMode: "cardio" }))).toBe(false);
  });

  it("offers no cardio category or record format in the filters and the form", () => {
    expect(SHOWN_CATEGORIES).toEqual(["chest", "back", "legs", "shoulders", "arms", "core", "other"]);
    expect(SHOWN_RECORD_MODES).toEqual(["weighted", "bodyweight"]);
    expect(filtersFromSearchParams(new URLSearchParams("category=cardio")).category).toBeNull();
  });
});

describe("filterExercises", () => {
  it("drops archived exercises unless asked, keeping the API order", () => {
    expect(filterExercises(all, NO_FILTERS).map((e) => e.id)).toEqual([bench.id, dbBench.id, pullUp.id, mine.id]);
    expect(filterExercises(all, { ...NO_FILTERS, archived: true }).map((e) => e.id)).toEqual(all.map((e) => e.id));
  });

  it("narrows by category and equipment together", () => {
    expect(filterExercises(all, { ...NO_FILTERS, category: "chest" }).map((e) => e.id)).toEqual([bench.id, dbBench.id, mine.id]);
    expect(filterExercises(all, { ...NO_FILTERS, category: "chest", equipment: "dumbbell" }).map((e) => e.id)).toEqual([dbBench.id]);
    expect(filterExercises(all, { ...NO_FILTERS, equipment: "bodyweight" }).map((e) => e.id)).toEqual([pullUp.id]);
  });

  it("matches the name ignoring case, width, spaces and hyphens", () => {
    expect(filterExercises(all, { ...NO_FILTERS, query: "bench" }).map((e) => e.id)).toEqual([bench.id, dbBench.id]);
    expect(filterExercises(all, { ...NO_FILTERS, query: "  PULL " }).map((e) => e.id)).toEqual([pullUp.id]);
    expect(filterExercises(all, { ...NO_FILTERS, query: "pullup" }).map((e) => e.id)).toEqual([pullUp.id]);
    expect(filterExercises(all, { ...NO_FILTERS, query: "pull up" }).map((e) => e.id)).toEqual([pullUp.id]);
    expect(filterExercises(all, { ...NO_FILTERS, query: "benchpress" }).map((e) => e.id)).toEqual([bench.id, dbBench.id]);
    expect(filterExercises(all, { ...NO_FILTERS, query: "barbell-bench" }).map((e) => e.id)).toEqual([bench.id]);
    expect(filterExercises(all, { ...NO_FILTERS, query: "ＢＥＮＣＨ" }).map((e) => e.id)).toEqual([bench.id, dbBench.id]);
    expect(filterExercises(all, { ...NO_FILTERS, query: "myプレス" }).map((e) => e.id)).toEqual([mine.id]);
    expect(filterExercises(all, { ...NO_FILTERS, query: "dumbbell", category: "back" })).toEqual([]);
  });

  it("finds presets only by their English name: a Japanese query matches only own exercises", () => {
    expect(filterExercises(all, { ...NO_FILTERS, query: "ベンチ" })).toEqual([]);
    expect(filterExercises(all, { ...NO_FILTERS, query: "プレス" }).map((e) => e.id)).toEqual([mine.id]);
  });

  it("does not match everything when the query is only spaces or hyphens", () => {
    expect(filterExercises(all, { ...NO_FILTERS, query: " - " }).map((e) => e.id)).toEqual([bench.id, dbBench.id, pullUp.id, mine.id]);
  });
});

describe("hasNonLatinLetters", () => {
  it("is true when the query has a letter outside the Latin script (presets have English names only)", () => {
    expect(hasNonLatinLetters("ベンチ")).toBe(true);
    expect(hasNonLatinLetters("懸垂")).toBe(true);
    expect(hasNonLatinLetters("bench ぷれす")).toBe(true);
    expect(hasNonLatinLetters("жим")).toBe(true);
  });

  it("is false for Latin letters (full width included), digits, spaces and punctuation", () => {
    expect(hasNonLatinLetters("Pull-Up")).toBe(false);
    expect(hasNonLatinLetters("ＢＥＮＣＨ 3")).toBe(false);
    expect(hasNonLatinLetters("Farmer's walk")).toBe(false);
    expect(hasNonLatinLetters("café")).toBe(false);
    expect(hasNonLatinLetters("")).toBe(false);
  });
});

describe("URL filters", () => {
  it("round-trips through search params and leaves defaults out", () => {
    const filters = { query: "ベンチ", category: "chest", equipment: "barbell", archived: true } as const;
    const params = filtersToSearchParams(filters);
    expect(params.toString()).toBe("q=%E3%83%99%E3%83%B3%E3%83%81&category=chest&equipment=barbell&archived=1");
    expect(filtersFromSearchParams(params)).toEqual(filters);
    expect(filtersToSearchParams(NO_FILTERS).toString()).toBe("");
  });

  it("ignores values outside the vocabulary instead of failing the screen", () => {
    expect(filtersFromSearchParams(new URLSearchParams("category=legs-day&equipment=rope&archived=yes"))).toEqual(NO_FILTERS);
  });
});

describe("draft validation", () => {
  it("needs a name, a category and equipment", () => {
    expect(validateDraft(EMPTY_DRAFT)).toEqual({ name: "nameRequired", category: "categoryRequired", equipment: "equipmentRequired" });
    expect(validateDraft({ ...EMPTY_DRAFT, name: "   ", category: "arms", equipment: "cable" })).toEqual({ name: "nameRequired" });
  });

  it("limits the name to 100 characters after trimming", () => {
    const base: ExerciseDraft = { ...EMPTY_DRAFT, category: "arms", equipment: "cable" };
    expect(validateDraft({ ...base, name: ` ${"あ".repeat(100)} ` })).toEqual({});
    expect(validateDraft({ ...base, name: "あ".repeat(101) })).toEqual({ name: "nameTooLong" });
  });
});

describe("request bodies", () => {
  const draft: ExerciseDraft = { name: " 片手ケーブルカール ", category: "arms", equipment: "cable", muscleTags: ["biceps-brachii"], recordMode: "weighted", sideMultiplier: "2" };

  it("creates with the trimmed name and a numeric side multiplier", () => {
    expect(toCreateBody(draft)).toEqual({ name: "片手ケーブルカール", category: "arms", equipment: "cable", muscleTags: ["biceps-brachii"], recordMode: "weighted", sideMultiplier: 2 });
  });

  it("edits with every field and the version the edit is based on", () => {
    const own = exercise({ common: false, version: 4 });
    expect(toUpdateBody(draft, own)).toEqual({ ...toCreateBody(draft), version: 4 });
  });

  it("keeps the recorded record mode and side multiplier of an exercise in use", () => {
    const used = exercise({ common: false, inUse: true, recordMode: "bodyweight", sideMultiplier: 1, version: 2 });
    expect(toUpdateBody(draft, used)).toMatchObject({ recordMode: "bodyweight", sideMultiplier: 1, version: 2 });
  });

  it("round-trips an exercise through the draft", () => {
    const own = exercise({ common: false, sideMultiplier: 2, muscleTags: ["triceps-brachii"] });
    expect(draftFromExercise(own)).toEqual({ name: own.name, category: "chest", equipment: "barbell", muscleTags: ["triceps-brachii"], recordMode: "weighted", sideMultiplier: "2" });
  });
});
