import type { Equipment, ExerciseCategory, RecordMode, SideMultiplier } from "../tables/enums";

export type CatalogExercise = {
  /** Stable identity of the preset. Never rename: it derives the row id. */
  slug: string;
  /** English display name (UX-2: preset names are not translated). */
  name: string;
  category: ExerciseCategory;
  muscleTags: string[];
  equipment: Equipment;
  recordMode: RecordMode;
  sideMultiplier: SideMultiplier;
};

/**
 * Shared preset exercises (spec 6.1). Carried over from legacy-v1
 * (services/api/migrations/000003_exercise_catalog_presets.up.sql).
 * `sideMultiplier: 2` marks bilateral exercises entered per side (dumbbells etc.).
 */
export const catalogExercises: readonly CatalogExercise[] = [
  // Chest
  { slug: "barbell-bench-press", name: "Barbell Bench Press", category: "chest", muscleTags: ["pectoralis-major", "triceps-brachii", "anterior-deltoid"], equipment: "barbell", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "smith-machine-bench-press", name: "Smith Machine Bench Press", category: "chest", muscleTags: ["pectoralis-major", "triceps-brachii", "anterior-deltoid"], equipment: "smith-machine", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "dumbbell-bench-press", name: "Dumbbell Bench Press", category: "chest", muscleTags: ["pectoralis-major", "triceps-brachii", "anterior-deltoid"], equipment: "dumbbell", recordMode: "weighted", sideMultiplier: 2 },
  { slug: "barbell-incline-bench-press", name: "Incline Barbell Bench Press", category: "chest", muscleTags: ["pectoralis-major-clavicular", "anterior-deltoid", "triceps-brachii"], equipment: "barbell", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "dumbbell-incline-bench-press", name: "Incline Dumbbell Press", category: "chest", muscleTags: ["pectoralis-major-clavicular", "anterior-deltoid", "triceps-brachii"], equipment: "dumbbell", recordMode: "weighted", sideMultiplier: 2 },
  { slug: "cable-crossover", name: "Cable Crossover", category: "chest", muscleTags: ["pectoralis-major"], equipment: "cable", recordMode: "weighted", sideMultiplier: 2 },
  { slug: "pec-deck-fly", name: "Pec Deck Fly", category: "chest", muscleTags: ["pectoralis-major"], equipment: "machine", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "push-up", name: "Push-Up", category: "chest", muscleTags: ["pectoralis-major", "triceps-brachii", "anterior-deltoid"], equipment: "bodyweight", recordMode: "bodyweight", sideMultiplier: 1 },
  { slug: "chest-dip", name: "Chest Dip", category: "chest", muscleTags: ["pectoralis-major-sternal", "triceps-brachii", "anterior-deltoid"], equipment: "bodyweight", recordMode: "bodyweight", sideMultiplier: 1 },
  // Back
  { slug: "deadlift", name: "Deadlift", category: "back", muscleTags: ["erector-spinae", "gluteus-maximus", "hamstrings", "latissimus-dorsi"], equipment: "barbell", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "barbell-bent-over-row", name: "Barbell Bent-Over Row", category: "back", muscleTags: ["latissimus-dorsi", "rhomboids", "trapezius-middle", "biceps-brachii"], equipment: "barbell", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "one-arm-dumbbell-row", name: "One-Arm Dumbbell Row", category: "back", muscleTags: ["latissimus-dorsi", "rhomboids", "biceps-brachii"], equipment: "dumbbell", recordMode: "weighted", sideMultiplier: 2 },
  { slug: "lat-pulldown", name: "Lat Pulldown", category: "back", muscleTags: ["latissimus-dorsi", "teres-major", "biceps-brachii"], equipment: "machine", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "seated-cable-row", name: "Seated Cable Row", category: "back", muscleTags: ["latissimus-dorsi", "rhomboids", "trapezius-middle"], equipment: "cable", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "t-bar-row", name: "T-Bar Row", category: "back", muscleTags: ["latissimus-dorsi", "rhomboids", "trapezius-middle"], equipment: "machine", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "pull-up", name: "Pull-Up", category: "back", muscleTags: ["latissimus-dorsi", "teres-major", "biceps-brachii"], equipment: "bodyweight", recordMode: "bodyweight", sideMultiplier: 1 },
  { slug: "chin-up", name: "Chin-Up", category: "back", muscleTags: ["latissimus-dorsi", "biceps-brachii"], equipment: "bodyweight", recordMode: "bodyweight", sideMultiplier: 1 },
  { slug: "back-extension", name: "Back Extension", category: "back", muscleTags: ["erector-spinae", "gluteus-maximus", "hamstrings"], equipment: "bodyweight", recordMode: "bodyweight", sideMultiplier: 1 },
  // Legs
  { slug: "barbell-back-squat", name: "Barbell Back Squat", category: "legs", muscleTags: ["quadriceps", "gluteus-maximus", "adductors"], equipment: "barbell", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "smith-machine-squat", name: "Smith Machine Squat", category: "legs", muscleTags: ["quadriceps", "gluteus-maximus"], equipment: "smith-machine", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "goblet-squat", name: "Goblet Squat", category: "legs", muscleTags: ["quadriceps", "gluteus-maximus"], equipment: "dumbbell", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "leg-press", name: "Leg Press", category: "legs", muscleTags: ["quadriceps", "gluteus-maximus"], equipment: "machine", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "romanian-deadlift", name: "Romanian Deadlift", category: "legs", muscleTags: ["hamstrings", "gluteus-maximus", "erector-spinae"], equipment: "barbell", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "bulgarian-split-squat", name: "Bulgarian Split Squat", category: "legs", muscleTags: ["quadriceps", "gluteus-maximus"], equipment: "dumbbell", recordMode: "weighted", sideMultiplier: 2 },
  { slug: "walking-lunge", name: "Walking Lunge", category: "legs", muscleTags: ["quadriceps", "gluteus-maximus", "hamstrings"], equipment: "dumbbell", recordMode: "weighted", sideMultiplier: 2 },
  { slug: "leg-extension", name: "Leg Extension", category: "legs", muscleTags: ["quadriceps"], equipment: "machine", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "lying-leg-curl", name: "Lying Leg Curl", category: "legs", muscleTags: ["hamstrings"], equipment: "machine", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "barbell-hip-thrust", name: "Barbell Hip Thrust", category: "legs", muscleTags: ["gluteus-maximus", "hamstrings"], equipment: "barbell", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "standing-calf-raise", name: "Standing Calf Raise", category: "legs", muscleTags: ["gastrocnemius", "soleus"], equipment: "machine", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "bodyweight-squat", name: "Bodyweight Squat", category: "legs", muscleTags: ["quadriceps", "gluteus-maximus"], equipment: "bodyweight", recordMode: "bodyweight", sideMultiplier: 1 },
  // Shoulders
  { slug: "barbell-overhead-press", name: "Barbell Overhead Press", category: "shoulders", muscleTags: ["anterior-deltoid", "lateral-deltoid", "triceps-brachii"], equipment: "barbell", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "dumbbell-shoulder-press", name: "Dumbbell Shoulder Press", category: "shoulders", muscleTags: ["anterior-deltoid", "lateral-deltoid", "triceps-brachii"], equipment: "dumbbell", recordMode: "weighted", sideMultiplier: 2 },
  { slug: "smith-machine-shoulder-press", name: "Smith Machine Shoulder Press", category: "shoulders", muscleTags: ["anterior-deltoid", "lateral-deltoid", "triceps-brachii"], equipment: "smith-machine", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "dumbbell-lateral-raise", name: "Dumbbell Lateral Raise", category: "shoulders", muscleTags: ["lateral-deltoid"], equipment: "dumbbell", recordMode: "weighted", sideMultiplier: 2 },
  { slug: "dumbbell-rear-delt-fly", name: "Dumbbell Rear Delt Fly", category: "shoulders", muscleTags: ["posterior-deltoid", "rhomboids"], equipment: "dumbbell", recordMode: "weighted", sideMultiplier: 2 },
  { slug: "face-pull", name: "Face Pull", category: "shoulders", muscleTags: ["posterior-deltoid", "trapezius-middle", "rotator-cuff"], equipment: "cable", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "barbell-shrug", name: "Barbell Shrug", category: "shoulders", muscleTags: ["trapezius-upper"], equipment: "barbell", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "pike-push-up", name: "Pike Push-Up", category: "shoulders", muscleTags: ["anterior-deltoid", "triceps-brachii"], equipment: "bodyweight", recordMode: "bodyweight", sideMultiplier: 1 },
  // Arms
  { slug: "dumbbell-biceps-curl", name: "Dumbbell Biceps Curl", category: "arms", muscleTags: ["biceps-brachii"], equipment: "dumbbell", recordMode: "weighted", sideMultiplier: 2 },
  { slug: "barbell-biceps-curl", name: "Barbell Biceps Curl", category: "arms", muscleTags: ["biceps-brachii"], equipment: "barbell", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "cable-biceps-curl", name: "Cable Biceps Curl", category: "arms", muscleTags: ["biceps-brachii"], equipment: "cable", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "hammer-curl", name: "Hammer Curl", category: "arms", muscleTags: ["brachialis", "brachioradialis", "biceps-brachii"], equipment: "dumbbell", recordMode: "weighted", sideMultiplier: 2 },
  { slug: "preacher-curl", name: "Preacher Curl", category: "arms", muscleTags: ["biceps-brachii", "brachialis"], equipment: "machine", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "cable-triceps-pushdown", name: "Cable Triceps Pushdown", category: "arms", muscleTags: ["triceps-brachii"], equipment: "cable", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "lying-triceps-extension", name: "Lying Triceps Extension", category: "arms", muscleTags: ["triceps-brachii"], equipment: "barbell", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "overhead-triceps-extension", name: "Overhead Triceps Extension", category: "arms", muscleTags: ["triceps-brachii"], equipment: "dumbbell", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "bench-dip", name: "Bench Dip", category: "arms", muscleTags: ["triceps-brachii", "anterior-deltoid"], equipment: "bodyweight", recordMode: "bodyweight", sideMultiplier: 1 },
  // Core
  { slug: "crunch", name: "Crunch", category: "core", muscleTags: ["rectus-abdominis"], equipment: "bodyweight", recordMode: "bodyweight", sideMultiplier: 1 },
  { slug: "hanging-leg-raise", name: "Hanging Leg Raise", category: "core", muscleTags: ["rectus-abdominis", "hip-flexors"], equipment: "bodyweight", recordMode: "bodyweight", sideMultiplier: 1 },
  { slug: "russian-twist", name: "Russian Twist", category: "core", muscleTags: ["obliques", "rectus-abdominis"], equipment: "bodyweight", recordMode: "bodyweight", sideMultiplier: 1 },
  { slug: "ab-wheel-rollout", name: "Ab Wheel Rollout", category: "core", muscleTags: ["rectus-abdominis", "obliques", "latissimus-dorsi"], equipment: "other", recordMode: "bodyweight", sideMultiplier: 1 },
  { slug: "cable-crunch", name: "Cable Crunch", category: "core", muscleTags: ["rectus-abdominis"], equipment: "cable", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "dumbbell-side-bend", name: "Dumbbell Side Bend", category: "core", muscleTags: ["obliques", "quadratus-lumborum"], equipment: "dumbbell", recordMode: "weighted", sideMultiplier: 2 },
  // Cardio (WK-3): a duration and an optional distance per entry, one side.
  { slug: "running", name: "Running", category: "cardio", muscleTags: ["quadriceps", "hamstrings", "gluteus-maximus", "gastrocnemius"], equipment: "other", recordMode: "cardio", sideMultiplier: 1 },
  { slug: "walking", name: "Walking", category: "cardio", muscleTags: ["quadriceps", "gluteus-maximus", "gastrocnemius"], equipment: "other", recordMode: "cardio", sideMultiplier: 1 },
  { slug: "cycling", name: "Cycling", category: "cardio", muscleTags: ["quadriceps", "gluteus-maximus", "hamstrings"], equipment: "other", recordMode: "cardio", sideMultiplier: 1 },
  // Other
  { slug: "kettlebell-swing", name: "Kettlebell Swing", category: "other", muscleTags: ["gluteus-maximus", "hamstrings", "erector-spinae"], equipment: "kettlebell", recordMode: "weighted", sideMultiplier: 1 },
  { slug: "farmers-walk", name: "Farmer's Walk", category: "other", muscleTags: ["forearm-flexors", "trapezius-upper", "rectus-abdominis"], equipment: "dumbbell", recordMode: "weighted", sideMultiplier: 2 },
  { slug: "burpee", name: "Burpee", category: "other", muscleTags: ["quadriceps", "pectoralis-major", "anterior-deltoid"], equipment: "bodyweight", recordMode: "bodyweight", sideMultiplier: 1 },
  { slug: "box-jump", name: "Box Jump", category: "other", muscleTags: ["quadriceps", "gluteus-maximus", "gastrocnemius"], equipment: "other", recordMode: "bodyweight", sideMultiplier: 1 },
];
