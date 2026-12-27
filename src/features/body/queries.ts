"use client";

import type { InfiniteData, QueryClient } from "@tanstack/react-query";

import { apiFetch } from "@/client/api";
import type { BodyRecord, BodyRecordList } from "@/shared/body";
import { addDays } from "@/shared/time";

export const BODY_API = "/api/v1/body-records";

/** Every query of this feature starts with this key, so one invalidation refreshes them all. */
export const BODY_QUERY_KEY = ["body-records"] as const;

export const bodyListKey = [...BODY_QUERY_KEY, "list"] as const;
export const bodyDayKey = (date: string) => [...BODY_QUERY_KEY, "day", date] as const;

/** The save-queue slot of a day's entry (`BodyRecordForm`), for screens that hold their day while it is unsent (B-042). */
export const bodyEntrySlot = (date: string) => `body-entry:${date}`;

/** The save-queue slot of a day's record delete (`BodyRecordList`). */
export const bodyDeleteSlot = (date: string) => `body-delete:${date}`;

/** The day a `bodyDeleteSlot` deletes, or null for any other slot. */
export function deletedBodyDateOf(slot: string): string | null {
  const start = bodyDeleteSlot("");
  return slot.startsWith(start) && slot.length > start.length ? slot.slice(start.length) : null;
}

export async function fetchBodyList(before?: string): Promise<BodyRecordList> {
  const query = before ? `?before=${before}` : "";
  return (await apiFetch<BodyRecordList>({ method: "GET", path: `${BODY_API}${query}` })).data;
}

/**
 * The day's record, or `null` when the day has none. Read as the newest
 * record before the next day (`GET ?before=<date+1>&limit=1`) rather than
 * `GET /[date]`: that answers a day without a record with 404, which the
 * browser logs as an error every time today has no record yet (QA-4). The
 * API is unchanged; `date` is a valid local date (the callers check it).
 */
export async function fetchBodyDay(date: string): Promise<BodyRecord | null> {
  const query = `?before=${addDays(date, 1)}&limit=1`;
  const newest = (await apiFetch<BodyRecordList>({ method: "GET", path: `${BODY_API}${query}` })).data.items[0];
  return newest?.date === date ? newest : null;
}

/**
 * Puts a saved record (with its new version) into the cached day and list at
 * once, so an action right after the save (a delete, another correction)
 * names the new version even before the refetch lands, or if it fails.
 */
export function storeSavedRecord(queryClient: QueryClient, record: BodyRecord): void {
  queryClient.setQueryData(bodyDayKey(record.date), record);
  queryClient.setQueryData<InfiniteData<BodyRecordList>>(bodyListKey, (data) =>
    data && {
      ...data,
      pages: data.pages.map((page) => ({ ...page, items: page.items.map((item) => (item.date === record.date ? record : item)) })),
    },
  );
}
