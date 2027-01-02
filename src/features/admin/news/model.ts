import { localDateTimeToInstant, localTimeOf, toLocalDate } from "@/shared/time";

/** What the admin news API (NEWS-1, /api/v1/admin/news) answers, as the console reads it. */

export type NewsState = "draft" | "scheduled" | "published";

export type AdminNews = {
  id: string;
  titleJa: string;
  bodyJa: string;
  titleEn: string | null;
  bodyEn: string | null;
  /** `null`: a draft; later than now: scheduled. */
  publishedAt: string | null;
  state: NewsState;
  createdAt: string;
  updatedAt: string;
  version: number;
};

/** The API's limits per language, in characters (code points, like its char_length CHECKs). */
export const NEWS_TITLE_MAX = 80;
export const NEWS_BODY_MAX = 4000;

export const ADMIN_NEWS_PATH = "/api/v1/admin/news";
export const adminNewsPath = (id: string) => `${ADMIN_NEWS_PATH}/${id}`;
export const ADMIN_NEWS_KEY = ["admin", "news"] as const;
export const adminNewsKey = (id: string) => [...ADMIN_NEWS_KEY, id] as const;

export const NEWS_LIST_HREF = "/admin/news";
export const NEW_NEWS_HREF = "/admin/news/new";
export const newsHref = (id: string) => `${NEWS_LIST_HREF}/${id}`;

/**
 * The form as typed. `mode` is the 下書き / 公開 choice; `date` and `time` are the
 * 公開日時 pair in the admin's time zone, both empty for "publish when saved".
 */
export type NewsDraft = { titleJa: string; bodyJa: string; titleEn: string; bodyEn: string; mode: "draft" | "publish"; date: string; time: string };

/** A new item starts as a draft: nothing reaches the users until 公開 is chosen. */
export const EMPTY_DRAFT: NewsDraft = { titleJa: "", bodyJa: "", titleEn: "", bodyEn: "", mode: "draft", date: "", time: "" };

export type NewsField = "titleJa" | "bodyJa" | "titleEn" | "bodyEn" | "publishedAt";
export type NewsProblem = "required" | "tooLong" | "enPair" | "whenPast" | "whenIncomplete" | "whenInvalid";

/** The stored publish time as the pair shows it (to the minute). */
function pairOf(publishedAt: string, timeZone: string): { date: string; time: string } {
  const instant = new Date(publishedAt);
  return { date: toLocalDate(instant, timeZone), time: localTimeOf(instant, timeZone) };
}

export function draftFromNews(item: AdminNews, timeZone: string): NewsDraft {
  const pair = item.publishedAt === null ? { date: "", time: "" } : pairOf(item.publishedAt, timeZone);
  return { titleJa: item.titleJa, bodyJa: item.bodyJa, titleEn: item.titleEn ?? "", bodyEn: item.bodyEn ?? "", mode: item.publishedAt === null ? "draft" : "publish", ...pair };
}

const length = (value: string) => [...value.trim()].length;

/** The instant of a local date and time in `timeZone`, or `null` when that wall-clock time does not exist there (or is malformed). */
function instantOf(date: string, time: string, timeZone: string): Date | null {
  try {
    const instant = localDateTimeToInstant(date, time, timeZone);
    return toLocalDate(instant, timeZone) === date && localTimeOf(instant, timeZone) === time ? instant : null;
  } catch {
    return null;
  }
}

/** The pair still shows the stored time: it is kept as stored (a past one included). */
function unchanged(draft: NewsDraft, timeZone: string, stored: string | null): boolean {
  if (stored === null) return false;
  const pair = pairOf(stored, timeZone);
  return pair.date === draft.date && pair.time === draft.time;
}

function textProblem(value: string, max: number, required: boolean): NewsProblem | null {
  const n = length(value);
  if (n === 0) return required ? "required" : null;
  return n > max ? "tooLong" : null;
}

export type ValidateContext = { timeZone: string; now: number; stored: string | null };

/**
 * What keeps the draft from being saved, per field. `stored` is the publish time of the
 * record the draft started from: an unchanged one is never "past" (PO 2027-01-02).
 */
export function validateDraft(draft: NewsDraft, { timeZone, now, stored }: ValidateContext): Partial<Record<NewsField, NewsProblem>> {
  const problems: Partial<Record<NewsField, NewsProblem>> = {};
  const titleJa = textProblem(draft.titleJa, NEWS_TITLE_MAX, true);
  const bodyJa = textProblem(draft.bodyJa, NEWS_BODY_MAX, true);
  if (titleJa) problems.titleJa = titleJa;
  if (bodyJa) problems.bodyJa = bodyJa;
  const hasTitleEn = length(draft.titleEn) > 0;
  const hasBodyEn = length(draft.bodyEn) > 0;
  const titleEn = hasTitleEn ? textProblem(draft.titleEn, NEWS_TITLE_MAX, false) : hasBodyEn ? "enPair" : null;
  const bodyEn = hasBodyEn ? textProblem(draft.bodyEn, NEWS_BODY_MAX, false) : hasTitleEn ? "enPair" : null;
  if (titleEn) problems.titleEn = titleEn;
  if (bodyEn) problems.bodyEn = bodyEn;
  if (draft.mode === "publish") {
    const date = draft.date.trim();
    const time = draft.time.trim();
    if ((date === "") !== (time === "")) problems.publishedAt = "whenIncomplete";
    else if (date !== "" && !unchanged(draft, timeZone, stored)) {
      const instant = instantOf(date, time, timeZone);
      // A wall-clock time the zone skips (a DST gap) or a malformed value: said as such, never moved silently.
      if (instant === null) problems.publishedAt = "whenInvalid";
      else if (instant.getTime() < now) problems.publishedAt = "whenPast";
    }
  }
  return problems;
}

/** The API's `publishedAt`: `null` (draft), `"now"` (an empty time), or the instant; an unchanged time is sent as stored. */
export function publishedAtOf(draft: NewsDraft, timeZone: string, stored: string | null): string | null {
  if (draft.mode === "draft") return null;
  if (draft.date.trim() === "" && draft.time.trim() === "") return "now";
  if (stored !== null && unchanged(draft, timeZone, stored)) return stored;
  return localDateTimeToInstant(draft.date.trim(), draft.time.trim(), timeZone).toISOString();
}

const optional = (value: string) => (value.trim() === "" ? null : value);

function fields(draft: NewsDraft) {
  return { titleJa: draft.titleJa, bodyJa: draft.bodyJa, titleEn: optional(draft.titleEn), bodyEn: optional(draft.bodyEn) };
}

export function toCreateBody(draft: NewsDraft, timeZone: string) {
  return { ...fields(draft), publishedAt: publishedAtOf(draft, timeZone, null) };
}

/** Every field, on the version of the record the draft started from (FIX-1). */
export function toUpdateBody(draft: NewsDraft, base: AdminNews, timeZone: string) {
  return { version: base.version, ...fields(draft), publishedAt: publishedAtOf(draft, timeZone, base.publishedAt) };
}
