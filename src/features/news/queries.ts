"use client";

import { apiFetch, newIdempotencyKey } from "@/client/api";

/** `GET /api/v1/news` (NEWS-1): the newest published items in the user's language, and where unread starts. */
export type NewsItem = { id: string; title: string; body: string; lang: "ja" | "en"; publishedAt: string };
export type NewsList = { seenAt: string | null; items: NewsItem[] };

export const NEWS_LIST_KEY = ["news", "list"] as const;

export const fetchNewsList = async () => (await apiFetch<NewsList>({ method: "GET", path: "/api/v1/news" })).data;

/** `PUT /api/v1/news/seen`: marks read up to the newest item the page showed (the server clamps and never goes back). */
export async function markNewsSeen(through: string): Promise<void> {
  await apiFetch({ method: "PUT", path: "/api/v1/news/seen", body: { through }, idempotencyKey: newIdempotencyKey() });
}

/** Items published after `baseline` (the read state the page arrived with); with none, nothing is new. */
export function isNewSince(item: NewsItem, baseline: string | null): boolean {
  return baseline !== null && Date.parse(item.publishedAt) > Date.parse(baseline);
}
