import type { Database } from "@/server/db/client";
import { newsItems } from "@/server/db/schema";

/** A news row written straight to the table (published unless `publishedAt` says otherwise). */
export async function insertNews(db: Database, values: Partial<typeof newsItems.$inferInsert> & { publishedAt: Date | null }) {
  const [row] = await db
    .insert(newsItems)
    .values({ titleJa: "お知らせ", bodyJa: "本文", ...values })
    .returning();
  if (!row) throw new Error("news insert returned nothing");
  return row;
}

/** A clock the routes read, moved by the test. */
export function testClock(start: Date) {
  let current = new Date(start);
  return {
    now: () => new Date(current),
    set: (at: Date) => {
      current = new Date(at);
    },
  };
}

export const minutes = (n: number) => n * 60_000;
export const at = (base: Date, offsetMs: number) => new Date(base.getTime() + offsetMs);
