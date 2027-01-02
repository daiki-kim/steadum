import { describe, expect, it } from "vitest";

import { NEWS_BODY_MAX as SERVER_BODY_MAX, NEWS_TITLE_MAX as SERVER_TITLE_MAX } from "@/server/db/tables/news";

import { draftFromNews, EMPTY_DRAFT, NEWS_BODY_MAX, NEWS_TITLE_MAX, publishedAtOf, toCreateBody, toUpdateBody, validateDraft, type AdminNews, type NewsDraft } from "./model";

const TZ = "Asia/Tokyo";
// A fixed instant, never the run date: 2027-01-04 09:30 in Tokyo.
const NOW = Date.parse("2027-01-04T00:30:00.000Z");

const item = (changes: Partial<AdminNews> = {}): AdminNews => ({
  id: "00000000-0000-4000-8000-000000000001",
  titleJa: "タイトル",
  bodyJa: "本文",
  titleEn: null,
  bodyEn: null,
  publishedAt: "2027-01-03T01:00:27.123Z",
  state: "published",
  createdAt: "2027-01-02T00:00:00.000Z",
  updatedAt: "2027-01-02T00:00:00.000Z",
  version: 4,
  ...changes,
});

const filled = (changes: Partial<NewsDraft> = {}): NewsDraft => ({ ...EMPTY_DRAFT, titleJa: "タイトル", bodyJa: "本文", ...changes });

describe("the news form's limits", () => {
  it("are the API's (NEWS-1)", () => {
    expect([NEWS_TITLE_MAX, NEWS_BODY_MAX]).toEqual([SERVER_TITLE_MAX, SERVER_BODY_MAX]);
  });
});

describe("draftFromNews", () => {
  it("shows a stored publish time in the admin's time zone, to the minute", () => {
    expect(draftFromNews(item(), TZ)).toEqual({ titleJa: "タイトル", bodyJa: "本文", titleEn: "", bodyEn: "", mode: "publish", date: "2027-01-03", time: "10:00" });
  });

  it("shows a draft as 下書き with no time", () => {
    expect(draftFromNews(item({ publishedAt: null, state: "draft" }), TZ)).toMatchObject({ mode: "draft", date: "", time: "" });
  });

  it("a new item starts as a draft", () => {
    expect(EMPTY_DRAFT.mode).toBe("draft");
  });
});

describe("validateDraft", () => {
  const ok = { timeZone: TZ, now: NOW, stored: null };

  it("needs the Japanese title and body", () => {
    expect(validateDraft({ ...EMPTY_DRAFT, titleJa: "  ", bodyJa: "" }, ok)).toEqual({ titleJa: "required", bodyJa: "required" });
  });

  it("counts characters in code points: 80 emoji fit, 81 do not (the API's char_length)", () => {
    const emoji = String.fromCodePoint(0x1f600);
    expect(validateDraft(filled({ titleJa: emoji.repeat(80) }), ok)).toEqual({});
    expect(validateDraft(filled({ titleJa: emoji.repeat(81) }), ok)).toEqual({ titleJa: "tooLong" });
    expect(validateDraft(filled({ bodyJa: "あ".repeat(4000) }), ok)).toEqual({});
    expect(validateDraft(filled({ bodyJa: "あ".repeat(4001) }), ok)).toEqual({ bodyJa: "tooLong" });
  });

  it("takes English both or neither: the error is on the empty one", () => {
    expect(validateDraft(filled({ titleEn: "Title" }), ok)).toEqual({ bodyEn: "enPair" });
    expect(validateDraft(filled({ bodyEn: "Body" }), ok)).toEqual({ titleEn: "enPair" });
    expect(validateDraft(filled({ titleEn: "Title", bodyEn: "Body" }), ok)).toEqual({});
    expect(validateDraft(filled({ titleEn: " ", bodyEn: "  " }), ok)).toEqual({});
  });

  it("refuses a changed publish time earlier than now, and takes now itself", () => {
    expect(validateDraft(filled({ mode: "publish", date: "2027-01-04", time: "09:29" }), ok)).toEqual({ publishedAt: "whenPast" });
    expect(validateDraft(filled({ mode: "publish", date: "2027-01-04", time: "09:30" }), ok)).toEqual({});
    expect(validateDraft(filled({ mode: "publish", date: "2027-01-05", time: "09:00" }), ok)).toEqual({});
  });

  it("keeps a stored past publish time as it is (no error when unchanged)", () => {
    const stored = "2027-01-03T01:00:27.123Z";
    expect(validateDraft(filled({ mode: "publish", date: "2027-01-03", time: "10:00" }), { ...ok, stored })).toEqual({});
    expect(validateDraft(filled({ mode: "publish", date: "2027-01-03", time: "10:01" }), { ...ok, stored })).toEqual({ publishedAt: "whenPast" });
  });

  it("takes an empty time (publish on save), but not half of one", () => {
    expect(validateDraft(filled({ mode: "publish" }), ok)).toEqual({});
    expect(validateDraft(filled({ mode: "publish", date: "2027-01-05" }), ok)).toEqual({ publishedAt: "whenIncomplete" });
    expect(validateDraft(filled({ mode: "publish", time: "09:00" }), ok)).toEqual({ publishedAt: "whenIncomplete" });
  });

  it("ignores the time of a draft", () => {
    expect(validateDraft(filled({ mode: "draft", date: "2020-01-01", time: "09:00" }), ok)).toEqual({});
  });
});

describe("a zone other than this machine's, across a UTC day boundary", () => {
  // Tokyo 2027-01-05 08:59 is 2027-01-04T23:59Z, the day before in UTC; Los Angeles sees 2027-01-04 15:59.
  const BOUNDARY = "2027-01-04T23:59:00.000Z";
  const LA = "America/Los_Angeles";

  it("shows a stored time on the admin's own local day and minute", () => {
    expect(draftFromNews(item({ publishedAt: BOUNDARY }), TZ)).toMatchObject({ date: "2027-01-05", time: "08:59" });
    expect(draftFromNews(item({ publishedAt: BOUNDARY }), LA)).toMatchObject({ date: "2027-01-04", time: "15:59" });
  });

  it("turns the typed pair into the instant of the admin's zone, not the host's", () => {
    expect(publishedAtOf(filled({ mode: "publish", date: "2027-01-05", time: "08:59" }), TZ, null)).toBe(BOUNDARY);
    expect(publishedAtOf(filled({ mode: "publish", date: "2027-01-04", time: "15:59" }), LA, null)).toBe(BOUNDARY);
  });

  it("judges past in the admin's zone: one minute either side of now", () => {
    const now = Date.parse(BOUNDARY);
    const ctx = { timeZone: LA, now, stored: null };
    expect(validateDraft(filled({ mode: "publish", date: "2027-01-04", time: "15:58" }), ctx)).toEqual({ publishedAt: "whenPast" });
    expect(validateDraft(filled({ mode: "publish", date: "2027-01-04", time: "15:59" }), ctx)).toEqual({});
    // The same wall clock read in Tokyo would be 17 hours earlier, long past.
    expect(validateDraft(filled({ mode: "publish", date: "2027-01-04", time: "15:59" }), { ...ctx, timeZone: TZ })).toEqual({ publishedAt: "whenPast" });
  });

  it("refuses a time the zone skips (a DST gap) instead of moving it", () => {
    // Los Angeles springs forward on 2027-03-14 at 02:00: 02:30 does not exist there; 03:30 does.
    const ctx = { timeZone: LA, now: NOW, stored: null };
    expect(validateDraft(filled({ mode: "publish", date: "2027-03-14", time: "02:30" }), ctx)).toEqual({ publishedAt: "whenInvalid" });
    expect(validateDraft(filled({ mode: "publish", date: "2027-03-14", time: "03:30" }), ctx)).toEqual({});
  });
});

describe("publishedAtOf", () => {
  it("is null for a draft, now for an empty time, else the instant in the admin's zone", () => {
    expect(publishedAtOf(filled({ mode: "draft", date: "2027-01-05", time: "09:00" }), TZ, null)).toBeNull();
    expect(publishedAtOf(filled({ mode: "publish" }), TZ, null)).toBe("now");
    expect(publishedAtOf(filled({ mode: "publish", date: "2027-01-05", time: "09:00" }), TZ, null)).toBe("2027-01-05T00:00:00.000Z");
  });

  it("sends the stored instant exactly (seconds included) while the shown minute is unchanged", () => {
    const stored = "2027-01-03T01:00:27.123Z";
    expect(publishedAtOf(filled({ mode: "publish", date: "2027-01-03", time: "10:00" }), TZ, stored)).toBe(stored);
  });
});

describe("request bodies", () => {
  it("create: trimmed-empty English is left out as null", () => {
    expect(toCreateBody(filled({ titleEn: " ", bodyEn: "" }), TZ)).toEqual({ titleJa: "タイトル", bodyJa: "本文", titleEn: null, bodyEn: null, publishedAt: null });
  });

  it("update: every field with the version of the record the draft started from", () => {
    const base = item({ version: 7 });
    expect(toUpdateBody(filled({ mode: "draft", titleEn: "T", bodyEn: "B" }), base, TZ)).toEqual({ version: 7, titleJa: "タイトル", bodyJa: "本文", titleEn: "T", bodyEn: "B", publishedAt: null });
  });
});
