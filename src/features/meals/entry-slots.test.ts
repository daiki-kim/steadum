import { describe, expect, it } from "vitest";

import { ADD_SLOT_PREFIX } from "./add";
import { deletedEntryOf, entryDeleteSlot, entryEditSlot } from "./entry-slots";

/** The meals day screen marks a deleted entry from its delete slot (DESIGN-4): the parser reads what the builder writes. */
describe("deletedEntryOf", () => {
  it("reads the entry back from the slot EntryRow deletes it with", () => {
    expect(deletedEntryOf(entryDeleteSlot("3f2b6c1e-0d9a-4d1c-9e0f-1a2b3c4d5e6f"))).toBe("3f2b6c1e-0d9a-4d1c-9e0f-1a2b3c4d5e6f");
  });

  it("is null for the entry's correction, an add and any other slot", () => {
    expect(deletedEntryOf(entryEditSlot("e1"))).toBeNull();
    expect(deletedEntryOf(`${ADD_SLOT_PREFIX}e1`)).toBeNull();
    expect(deletedEntryOf("meals:entry::delete")).toBeNull();
    expect(deletedEntryOf("meals:entry:a:b:delete")).toBeNull();
    expect(deletedEntryOf("body-delete:2026-06-15")).toBeNull();
  });
});
