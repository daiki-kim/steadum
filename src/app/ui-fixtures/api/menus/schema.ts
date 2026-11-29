import { z } from "zod";

import type { customMenus } from "@/server/db/schema";

/** Fixture records are real `custom_menus` rows of the fixture account. */
export const menuName = z.string().trim().min(1).max(80);

export const menuNote = z.string().max(200);

export const present = (row: typeof customMenus.$inferSelect) => ({ id: row.id, name: row.name, note: row.note, version: row.version });
