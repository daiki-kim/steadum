import { describe, expect, it } from "vitest";

import { sessionSlots } from "./jobs";

/** The session screen and its cards mark a deleted exercise or set from its delete slot (DESIGN-4): the parsers read what the builders write. */
describe("sessionSlots removal parsers", () => {
  const slots = sessionSlots("s1");

  it("reads the exercise entry back from removeEntry, and nothing else", () => {
    expect(slots.removedEntryOf(slots.removeEntry("x1"))).toBe("x1");
    expect(slots.removedEntryOf(slots.removeSet("x1", "set1"))).toBeNull();
    expect(slots.removedEntryOf(slots.remove)).toBeNull();
    expect(slots.removedEntryOf(slots.addExercise("x1"))).toBeNull();
    expect(slots.removedEntryOf(`${slots.set("x1", "set1")}weightKg`)).toBeNull();
    expect(sessionSlots("other").removedEntryOf(slots.removeEntry("x1"))).toBeNull();
  });

  it("reads the set back from removeSet for its own entry only", () => {
    expect(slots.removedSetOf("x1", slots.removeSet("x1", "set1"))).toBe("set1");
    expect(slots.removedSetOf("x2", slots.removeSet("x1", "set1"))).toBeNull();
    expect(slots.removedSetOf("x1", slots.removeEntry("x1"))).toBeNull();
    expect(slots.removedSetOf("x1", `${slots.set("x1", "set1")}reps`)).toBeNull();
    expect(slots.removedSetOf("x1", slots.addSet("x1"))).toBeNull();
  });
});
