import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { newsItems, newsReadStates, profiles, users } from "@/server/db/schema";
import { NEWS_LIST_LIMIT, NEWS_UNREAD_CAP, newsRoutes } from "@/server/news";

import { createUser, expectConstraintViolation } from "../db/fixtures";
import { call, testAuth } from "../http/support";
import { dedicatedDatabase } from "../support/dedicated-database";
import { at, insertNews, minutes, testClock } from "./support";

/**
 * Spec 3.3 (NEWS-1): the news list, the unread count and the read state.
 *
 * news_items has no owner: every item is every user's. In the run's shared
 * database another file could publish at any moment, so this file has a
 * database of its own and clears the table before each test.
 */

const testDb = dedicatedDatabase();
afterAll(() => vi.unstubAllEnvs());

// Far from the real time, so rows the database stamps with now() (users.created_at) are placed by the test.
const T0 = new Date("2031-05-10T03:00:00.000Z");
const clock = testClock(T0);
const routes = newsRoutes(testAuth, { now: clock.now });

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  clock.set(T0);
  await testDb.db().delete(newsItems);
});

const list = (owner: string) => call(routes.list.GET, "/api/v1/news", { owner });
const status = (owner: string) => call(routes.status.GET, "/api/v1/news/status", { owner });
const seen = (owner: string, through: unknown) =>
  call(routes.seen.PUT, "/api/v1/news/seen", { method: "PUT", owner, body: { through }, key: crypto.randomUUID() });

/** A user registered at `registeredAt`, with a profile in `locale`. */
async function userAt(registeredAt: Date, locale: "ja" | "en" = "ja") {
  const db = testDb.db();
  const user = await createUser(db);
  await db.update(users).set({ createdAt: registeredAt }).where(eq(users.id, user.id));
  await db.insert(profiles).values({ ownerId: user.id, locale });
  return user.id;
}

async function readState(owner: string) {
  const [row] = await testDb.db().select().from(newsReadStates).where(eq(newsReadStates.ownerId, owner));
  return row;
}

const unread = async (owner: string) => {
  const res = await status(owner);
  expect(res.status, res.text).toBe(200);
  return res.json!.unread as number;
};

describe("news_items constraints (DESIGN-9 4.1)", () => {
  const values = (extra: Record<string, unknown>) => ({ titleJa: "題", bodyJa: "本文", ...extra });
  const insert = (extra: Record<string, unknown>) => testDb.db().insert(newsItems).values(values(extra) as typeof newsItems.$inferInsert);

  it("accepts titles of 80 and bodies of 4000 characters, counted in code points", async () => {
    // 80 astral characters are 160 UTF-16 units: the limit is characters, not units.
    await insert({ titleJa: "😀".repeat(80), bodyJa: "あ".repeat(4000), titleEn: "t".repeat(80), bodyEn: "b".repeat(4000) });
  });

  it.each([
    ["a Japanese title over 80", { titleJa: "あ".repeat(81) }, "news_title_ja_length"],
    ["an empty Japanese title", { titleJa: "" }, "news_title_ja_length"],
    ["a Japanese body over 4000", { bodyJa: "あ".repeat(4001) }, "news_body_ja_length"],
    ["an empty Japanese body", { bodyJa: "" }, "news_body_ja_length"],
    ["an English title over 80", { titleEn: "t".repeat(81), bodyEn: "b" }, "news_title_en_length"],
    ["an English body over 4000", { titleEn: "t", bodyEn: "b".repeat(4001) }, "news_body_en_length"],
    ["an English title without an English body", { titleEn: "t" }, "news_items_en_pair"],
    ["an English body without an English title", { bodyEn: "b" }, "news_items_en_pair"],
  ])("rejects %s", async (_label, extra, constraint) => {
    await expectConstraintViolation(() => insert(extra), constraint, "23514");
  });
});

describe("GET /api/v1/news and /api/v1/news/status", () => {
  it("lists news published before registration but does not count it unread; a new publish counts 1", async () => {
    const old = await insertNews(testDb.db(), { publishedAt: at(T0, -minutes(60)), titleJa: "古い" });
    const me = await userAt(at(T0, -minutes(30)));

    expect(await unread(me)).toBe(0);
    const res = await list(me);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      seenAt: at(T0, -minutes(30)).toISOString(),
      items: [{ id: old.id, title: "古い", body: "本文", lang: "ja", publishedAt: old.publishedAt!.toISOString() }],
    });

    await insertNews(testDb.db(), { publishedAt: at(T0, -minutes(1)) });
    expect(await unread(me)).toBe(1);
  });

  it("counts an item published exactly at registration as seen (unread means strictly after)", async () => {
    const me = await userAt(at(T0, -minutes(30)));
    await insertNews(testDb.db(), { publishedAt: at(T0, -minutes(30)) });
    expect(await unread(me)).toBe(0);
  });

  it("does not list or count a scheduled item until its time (the injected clock), then does", async () => {
    const me = await userAt(at(T0, -minutes(30)));
    const scheduled = await insertNews(testDb.db(), { publishedAt: at(T0, minutes(60)), titleJa: "予約" });

    expect(await unread(me)).toBe(0);
    expect((await list(me)).json!.items).toEqual([]);

    clock.set(at(T0, minutes(60) - 1));
    expect(await unread(me)).toBe(0);

    clock.set(at(T0, minutes(60)));
    expect(await unread(me)).toBe(1);
    expect((await list(me)).json!.items).toEqual([expect.objectContaining({ id: scheduled.id })]);
  });

  it("never lists or counts a draft", async () => {
    const me = await userAt(at(T0, -minutes(30)));
    await insertNews(testDb.db(), { publishedAt: null });
    expect(await unread(me)).toBe(0);
    expect((await list(me)).json!.items).toEqual([]);
  });

  it("lists the newest 50 published items, newest first", async () => {
    const me = await userAt(at(T0, -minutes(1000)));
    for (let i = 0; i < NEWS_LIST_LIMIT + 1; i++) await insertNews(testDb.db(), { publishedAt: at(T0, -minutes(i + 1)), titleJa: `n${i}` });
    const items = (await list(me)).json!.items as { title: string }[];
    expect(NEWS_LIST_LIMIT).toBe(50);
    expect(items).toHaveLength(50);
    expect(items[0]!.title).toBe("n0");
    expect(items[49]!.title).toBe("n49");
  });

  it("caps the unread count at 100", async () => {
    const me = await userAt(at(T0, -minutes(1000)));
    const db = testDb.db();
    await db.insert(newsItems).values(
      Array.from({ length: NEWS_UNREAD_CAP + 1 }, (_, i) => ({ titleJa: "t", bodyJa: "b", publishedAt: at(T0, -minutes(i + 1)) })),
    );
    expect(NEWS_UNREAD_CAP).toBe(100);
    expect(await unread(me)).toBe(100);
  });

  it("speaks the profile's language, falling back to Japanese (and saying so) when the item has no English", async () => {
    const en = await userAt(at(T0, -minutes(30)), "en");
    const ja = await userAt(at(T0, -minutes(30)), "ja");
    const both = await insertNews(testDb.db(), { publishedAt: at(T0, -minutes(2)), titleJa: "題", bodyJa: "本文", titleEn: "Title", bodyEn: "Body" });
    const jaOnly = await insertNews(testDb.db(), { publishedAt: at(T0, -minutes(1)), titleJa: "日本語だけ", bodyJa: "本文だけ" });

    expect((await list(en)).json!.items).toEqual([
      { id: jaOnly.id, title: "日本語だけ", body: "本文だけ", lang: "ja", publishedAt: jaOnly.publishedAt!.toISOString() },
      { id: both.id, title: "Title", body: "Body", lang: "en", publishedAt: both.publishedAt!.toISOString() },
    ]);
    expect((await list(ja)).json!.items).toEqual([
      expect.objectContaining({ id: jaOnly.id, lang: "ja" }),
      { id: both.id, title: "題", body: "本文", lang: "ja", publishedAt: both.publishedAt!.toISOString() },
    ]);
  });

  it("without a profile, speaks the language of the steadum_locale cookie", async () => {
    const bare = await createUser(testDb.db());
    await insertNews(testDb.db(), { publishedAt: at(T0, -minutes(1)), titleJa: "題", bodyJa: "本文", titleEn: "Title", bodyEn: "Body" });
    const read = (cookie?: string) =>
      call(routes.list.GET, "/api/v1/news", { owner: bare.id, headers: cookie ? { cookie } : {} }).then((res) => (res.json!.items as { title: string }[])[0]!.title);
    expect(await read("a=b; steadum_locale=en")).toBe("Title");
    expect(await read("steadum_locale=fr")).toBe("題");
    expect(await read()).toBe("題");
  });

  it("GET never writes the read state (asserted on the table)", async () => {
    const fresh = await userAt(at(T0, -minutes(30)));
    await insertNews(testDb.db(), { publishedAt: at(T0, -minutes(1)) });
    await list(fresh);
    await status(fresh);
    expect(await readState(fresh)).toBeUndefined();

    const reader = await userAt(at(T0, -minutes(30)));
    const stored = { ownerId: reader, seenAt: at(T0, -minutes(20)), updatedAt: at(T0, -minutes(20)) };
    await testDb.db().insert(newsReadStates).values(stored);
    await list(reader);
    await status(reader);
    expect(await readState(reader)).toEqual(stored);
    const [row] = await testDb.db().execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM news_read_states`);
    expect(row!.n).toBe(1);
  });
});

describe("PUT /api/v1/news/seen", () => {
  it("moves the read state forward and clears the count", async () => {
    const me = await userAt(at(T0, -minutes(30)));
    const item = await insertNews(testDb.db(), { publishedAt: at(T0, -minutes(5)) });
    expect(await unread(me)).toBe(1);

    const res = await seen(me, item.publishedAt!.toISOString());
    expect(res.status, res.text).toBe(204);
    expect((await readState(me))!.seenAt).toEqual(item.publishedAt);
    expect(await unread(me)).toBe(0);
    expect((await list(me)).json!.seenAt).toBe(item.publishedAt!.toISOString());
  });

  it("keeps the stored value when `through` is older", async () => {
    const me = await userAt(at(T0, -minutes(30)));
    await seen(me, at(T0, -minutes(5)).toISOString());
    const res = await seen(me, at(T0, -minutes(10)).toISOString());
    expect(res.status).toBe(204);
    expect((await readState(me))!.seenAt).toEqual(at(T0, -minutes(5)));
  });

  it("clamps a future `through` to now", async () => {
    const me = await userAt(at(T0, -minutes(30)));
    const res = await seen(me, at(T0, minutes(600)).toISOString());
    expect(res.status).toBe(204);
    expect((await readState(me))!.seenAt).toEqual(T0);

    // A scheduled item then still becomes unread at its time.
    await insertNews(testDb.db(), { publishedAt: at(T0, minutes(60)) });
    clock.set(at(T0, minutes(60)));
    expect(await unread(me)).toBe(1);
  });

  it("never moves the baseline back before registration", async () => {
    const before = await insertNews(testDb.db(), { publishedAt: at(T0, -minutes(60)) });
    const me = await userAt(at(T0, -minutes(30)));
    await seen(me, before.publishedAt!.toISOString());
    expect((await readState(me))!.seenAt).toEqual(at(T0, -minutes(30)));
    expect(await unread(me)).toBe(0);
  });

  it("leaves an item published between the list read and the seen write unread", async () => {
    const me = await userAt(at(T0, -minutes(30)));
    await insertNews(testDb.db(), { publishedAt: at(T0, -minutes(5)) });
    const shown = (await list(me)).json!.items as { publishedAt: string }[];

    // Published while the page was rendering.
    clock.set(at(T0, minutes(1)));
    await insertNews(testDb.db(), { publishedAt: at(T0, minutes(1)) });

    expect((await seen(me, shown[0]!.publishedAt)).status).toBe(204);
    expect(await unread(me)).toBe(1);
  });

  it("touches only the caller's read state", async () => {
    const me = await userAt(at(T0, -minutes(30)));
    const other = await userAt(at(T0, -minutes(30)));
    await seen(other, at(T0, -minutes(20)).toISOString());
    await seen(me, at(T0, -minutes(1)).toISOString());
    expect((await readState(other))!.seenAt).toEqual(at(T0, -minutes(20)));
  });

  it.each([["not a time", "yesterday"], ["no offset", "2031-05-10T03:00:00"], ["a number", 1], ["null", null]])(
    "rejects %s with 422 on through",
    async (_label, through) => {
      const me = await userAt(at(T0, -minutes(30)));
      const res = await seen(me, through);
      expect(res.status).toBe(422);
      expect(res.json!.error.fields).toHaveProperty("through");
      expect(await readState(me)).toBeUndefined();
    },
  );
});
