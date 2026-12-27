/** Save-queue slots of a logged entry's own changes (`EntryRow`): its correction and its delete. */
export const ENTRY_SLOT_PREFIX = "meals:entry:";

export const entryEditSlot = (entryId: string) => `${ENTRY_SLOT_PREFIX}${entryId}:edit`;
export const entryDeleteSlot = (entryId: string) => `${ENTRY_SLOT_PREFIX}${entryId}:delete`;

/** The entry an `entryDeleteSlot` deletes, or null for any other slot. */
export function deletedEntryOf(slot: string): string | null {
  if (!slot.startsWith(ENTRY_SLOT_PREFIX) || !slot.endsWith(":delete")) return null;
  const id = slot.slice(ENTRY_SLOT_PREFIX.length, -":delete".length);
  return id === "" || id.includes(":") ? null : id;
}
