/**
 * Exercise vocabulary shared by server and client (spec 6.1). Pure constants,
 * so screens can import them. The value sets mirror the CHECK constraints in
 * `src/server/db/tables/enums.ts`, and `MUSCLE_TAGS` is every tag the common
 * catalog uses; tests/unit/exercises/vocabulary.test.ts keeps both in sync.
 */

/** Major categories, in display order: chest, back, legs, shoulders, arms, core, cardio, other. */
export const EXERCISE_CATEGORIES = ["chest", "back", "legs", "shoulders", "arms", "core", "cardio", "other"] as const;
export type ExerciseCategory = (typeof EXERCISE_CATEGORIES)[number];

export const EQUIPMENT = [
  "barbell",
  "dumbbell",
  "smith-machine",
  "machine",
  "cable",
  "kettlebell",
  "bodyweight",
  "other",
] as const;
export type Equipment = (typeof EQUIPMENT)[number];

/** Weighted / bodyweight / cardio (duration and optional distance per entry, WK-3). */
export const RECORD_MODES = ["weighted", "bodyweight", "cardio"] as const;
export type RecordMode = (typeof RECORD_MODES)[number];

/** 1 normally; 2 for bilateral exercises entered per side. */
export const SIDE_MULTIPLIERS = [1, 2] as const;
export type SideMultiplier = (typeof SIDE_MULTIPLIERS)[number];

/** Cardio has no sides: a cardio exercise (and its snapshot) always has side multiplier 1 (WK-3). */
export function sideMultiplierFits(recordMode: RecordMode, sideMultiplier: SideMultiplier): boolean {
  return recordMode !== "cardio" || sideMultiplier === 1;
}

/** Longest exercise name accepted (B-010). */
export const EXERCISE_NAME_MAX = 100;

/**
 * The muscle tag vocabulary (B-010). Custom
 * exercises pick from the same tags as the common catalog, so tags can be
 * translated and filtered consistently.
 */
export const MUSCLE_TAGS = [
  "adductors",
  "anterior-deltoid",
  "biceps-brachii",
  "brachialis",
  "brachioradialis",
  "erector-spinae",
  "forearm-flexors",
  "gastrocnemius",
  "gluteus-maximus",
  "hamstrings",
  "hip-flexors",
  "lateral-deltoid",
  "latissimus-dorsi",
  "obliques",
  "pectoralis-major",
  "pectoralis-major-clavicular",
  "pectoralis-major-sternal",
  "posterior-deltoid",
  "quadratus-lumborum",
  "quadriceps",
  "rectus-abdominis",
  "rhomboids",
  "rotator-cuff",
  "soleus",
  "teres-major",
  "trapezius-middle",
  "trapezius-upper",
  "triceps-brachii",
] as const;
export type MuscleTag = (typeof MUSCLE_TAGS)[number];

const muscleTagSet: ReadonlySet<string> = new Set(MUSCLE_TAGS);

export function isMuscleTag(value: string): value is MuscleTag {
  return muscleTagSet.has(value);
}

/**
 * An exercise as `/api/v1/exercises` returns it (src/server/exercises). Lives
 * here so client screens can type responses without importing server code.
 */
export type Exercise = {
  id: string;
  /** Shown as is in every UI language: English for presets, the owner's own name otherwise (UX-2). */
  name: string;
  category: ExerciseCategory;
  muscleTags: string[];
  equipment: Equipment;
  recordMode: RecordMode;
  sideMultiplier: SideMultiplier;
  /** A shared preset (read-only) rather than the owner's own exercise. */
  common: boolean;
  archived: boolean;
  /** The owner has recorded it in a session: record mode and side multiplier are fixed. */
  inUse: boolean;
  version: number;
};
