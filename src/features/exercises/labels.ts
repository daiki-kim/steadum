import type { MuscleTag } from "@/shared/exercises";

import type { ShownCategory } from "./model";

/**
 * Muscle tags grouped by body region, in the order the form lists them. Every
 * tag of `MUSCLE_TAGS` appears exactly once (labels.test.ts).
 */
export const MUSCLE_TAG_GROUPS: ReadonlyArray<{ region: ShownCategory; tags: readonly MuscleTag[] }> = [
  { region: "chest", tags: ["pectoralis-major", "pectoralis-major-clavicular", "pectoralis-major-sternal"] },
  { region: "shoulders", tags: ["anterior-deltoid", "lateral-deltoid", "posterior-deltoid", "rotator-cuff", "trapezius-upper"] },
  { region: "back", tags: ["latissimus-dorsi", "teres-major", "rhomboids", "trapezius-middle", "erector-spinae", "quadratus-lumborum"] },
  { region: "arms", tags: ["biceps-brachii", "brachialis", "brachioradialis", "forearm-flexors", "triceps-brachii"] },
  { region: "core", tags: ["rectus-abdominis", "obliques", "hip-flexors"] },
  { region: "legs", tags: ["quadriceps", "hamstrings", "gluteus-maximus", "adductors", "gastrocnemius", "soleus"] },
];
