import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { unknownApiRoute } from "@/server/admin";
import { newsItems, users } from "@/server/db/schema";
import { newsAdminRoutes, newsRoutes } from "@/server/news";

import { userWithSession } from "../admin/support";
import { callAuth } from "../auth/support";
import { call, testAuth } from "../http/support";
import { uniqueTestEmail } from "../../support/db";
import { dedicatedDatabase } from "../support/dedicated-database";
import { at, insertNews, minutes, testClock } from "./support";

/**
 * Spec 4.4 (NEWS-1): the admin's news API. Behind the admin gate: to anyone
 * else every address and method answers exactly like an unknown address.
 * news_items has no owner, so this file has a database of its own.
 */

const testDb = dedicatedDatabase();
afterAll(() => vi.unstubAllEnvs());

const T0 = new Date("2031-05-10T03:00:00.000Z");
const clock = testClock(T0);
const admin = newsAdminRoutes(undefined, { now: clock.now });
const user = newsRoutes(testAuth, { now: clock.now });
let adminToken: string;

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  clock.set(T0);
  await testDb.db().delete(newsItems);
  const adminEmail = uniqueTestEmail("admin");
  vi.stubEnv("STEADUM_ADMIN_EMAIL", adminEmail);
  vi.stubEnv("STEADUM_ALLOWED_EMAILS", uniqueTestEmail("bootstrap"));
  adminToken = (await userWithSession(adminEmail, { db: testDb.db() })).token;
});

const NUL = String.fromCharCode(0);
const key = () => ({ "idempotency-key": randomUUID() });
const list = (session = adminToken) => callAuth(admin.list.GET, "/api/v1/admin/news", { method: "GET", session });
const create = (body: unknown, session = adminToken) => callAuth(admin.list.POST, "/api/v1/admin/news", { session, body, headers: key() });
const get = (id: string, session = adminToken) => callAuth(admin.item.GET, `/api/v1/admin/news/${id}`, { method: "GET", params: { id }, session });
const patch = (id: string, body: unknown, session = adminToken) =>
  callAuth(admin.item.PATCH, `/api/v1/admin/news/${id}`, { method: "PATCH", params: { id }, session, body, headers: key() });
const remove = (id: string, body: unknown, session = adminToken) =>
  callAuth(admin.item.DELETE, `/api/v1/admin/news/${id}`, { method: "DELETE", params: { id }, session, body, headers: key() });

const draft = { titleJa: "メンテナンスのお知らせ", bodyJa: "本文", publishedAt: null };

async function row(id: string) {
  const [found] = await testDb.db().select().from(newsItems).where(eq(newsItems.id, id));
  return found;
}

/** A reader registered before T0, so everything the tests publish is after their registration. */
async function reader() {
  const [created] = await testDb.db().insert(users).values({ googleSub: `sub-${randomUUID()}`, createdAt: at(T0, -minutes(600)) }).returning();
  return created!.id;
}
const unreadOf = async (owner: string) => (await call(user.status.GET, "/api/v1/news/status", { owner })).json!.unread as number;
const titlesOf = async (owner: string) => ((await call(user.list.GET, "/api/v1/news", { owner })).json!.items as { title: string }[]).map((i) => i.title);

describe("the admin news routes refuse everyone else with the unknown-address response", () => {
  const unknownBody = async () => (await unknownApiRoute(new Request("http://localhost/api/v1/nothing"), { params: Promise.resolve({}) })).text();

  it.each([
    ["no session", async () => undefined],
    ["a signed-in account that is not an admin", async () => {
      const email = uniqueTestEmail("member");
      const member = await userWithSession(email, { allowlisted: true, db: testDb.db() });
      return member.token;
    }],
  ])("%s: every route and method answers the same 404 body as an unknown address, and writes nothing", async (_label, sessionOf) => {
    const session = await sessionOf();
    const existing = await insertNews(testDb.db(), { publishedAt: null });
    const id = existing.id;
    const expected = await unknownBody();
    const responses = [
      await callAuth(admin.list.GET, "/api/v1/admin/news", { method: "GET", session }),
      await callAuth(admin.list.POST, "/api/v1/admin/news", { session, body: draft, headers: key() }),
      await callAuth(admin.item.GET, `/api/v1/admin/news/${id}`, { method: "GET", params: { id }, session }),
      await callAuth(admin.item.PATCH, `/api/v1/admin/news/${id}`, { method: "PATCH", params: { id }, session, body: { version: 1, titleJa: "x" }, headers: key() }),
      await callAuth(admin.item.DELETE, `/api/v1/admin/news/${id}`, { method: "DELETE", params: { id }, session, body: { version: 1 }, headers: key() }),
      await callAuth(admin.notFound, "/api/v1/admin/news", { method: "PUT", session }),
    ];
    for (const res of responses) {
      expect(res.status).toBe(404);
      expect(res.text).toBe(expected);
    }
    expect(await row(id)).toEqual(existing);
    expect(await testDb.db().$count(newsItems)).toBe(1);
  });

  it("answers the admin", async () => {
    expect((await list()).status).toBe(200);
  });
});

describe("POST /api/v1/admin/news", () => {
  it("creates a draft, one published now and one scheduled", async () => {
    const d = await create(draft);
    expect(d.status, d.text).toBe(201);
    expect(d.json).toEqual({
      id: expect.any(String),
      titleJa: "メンテナンスのお知らせ",
      bodyJa: "本文",
      titleEn: null,
      bodyEn: null,
      publishedAt: null,
      state: "draft",
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
      version: 1,
    });

    const now = await create({ ...draft, publishedAt: "now" });
    expect(now.json).toMatchObject({ publishedAt: T0.toISOString(), state: "published" });

    const later = at(T0, minutes(90)).toISOString();
    const scheduled = await create({ ...draft, publishedAt: later });
    expect(scheduled.json).toMatchObject({ publishedAt: later, state: "scheduled" });
    expect((await row(scheduled.json!.id))!.publishedAt!.toISOString()).toBe(later);
  });

  it("publishes exactly at the clock for a time equal to now, and refuses one earlier than now", async () => {
    expect((await create({ ...draft, publishedAt: T0.toISOString() })).status).toBe(201);
    const res = await create({ ...draft, publishedAt: at(T0, -1).toISOString() });
    expect(res.status).toBe(422);
    expect(Object.keys(res.json!.error.fields)).toEqual(["publishedAt"]);
  });

  it("trims, and stores an English pair sent as empty strings as none", async () => {
    const res = await create({ ...draft, titleJa: "  題  ", titleEn: " ", bodyEn: "" });
    expect(res.json).toMatchObject({ titleJa: "題", titleEn: null, bodyEn: null });
  });

  it.each([
    ["a title over 80 characters", { titleJa: "あ".repeat(81) }, "titleJa"],
    ["a whitespace-only title", { titleJa: "   " }, "titleJa"],
    ["a body over 4000 characters", { bodyJa: "あ".repeat(4001) }, "bodyJa"],
    ["an English title over 80", { titleEn: "t".repeat(81), bodyEn: "b" }, "titleEn"],
    ["an English body over 4000", { titleEn: "t", bodyEn: "b".repeat(4001) }, "bodyEn"],
    ["an English title without a body", { titleEn: "Title" }, "bodyEn"],
    ["an English body without a title", { bodyEn: "Body", titleEn: "" }, "titleEn"],
    ["a NUL character", { bodyJa: `a${NUL}b` }, "bodyJa"],
    ["a missing publish choice", { publishedAt: undefined }, "publishedAt"],
    ["an unknown key", { pinned: true }, ""],
  ])("refuses %s with 422 on that field and stores nothing", async (_label, extra, field) => {
    const res = await create({ ...draft, ...extra });
    expect(res.status, res.text).toBe(422);
    if (field) expect(Object.keys(res.json!.error.fields)).toEqual([field]);
    expect(await testDb.db().$count(newsItems)).toBe(0);
  });

  it("accepts 80 astral characters (the limit counts characters, as the database does)", async () => {
    const res = await create({ ...draft, titleJa: "😀".repeat(80) });
    expect(res.status, res.text).toBe(201);
  });
});

describe("GET /api/v1/admin/news", () => {
  it("lists drafts (newest edit first), then scheduled (soonest first), then published (newest first)", async () => {
    const db = testDb.db();
    const oldDraft = await insertNews(db, { publishedAt: null, titleJa: "old draft", updatedAt: at(T0, -minutes(50)) });
    const newDraft = await insertNews(db, { publishedAt: null, titleJa: "new draft", updatedAt: at(T0, -minutes(10)) });
    const soon = await insertNews(db, { publishedAt: at(T0, minutes(10)), titleJa: "soon" });
    const later = await insertNews(db, { publishedAt: at(T0, minutes(100)), titleJa: "later" });
    const oldPub = await insertNews(db, { publishedAt: at(T0, -minutes(100)), titleJa: "old pub" });
    const newPub = await insertNews(db, { publishedAt: T0, titleJa: "new pub" });

    const res = await list();
    expect(res.status).toBe(200);
    const items = res.json!.items as { id: string; state: string }[];
    expect(items.map((i) => i.id)).toEqual([newDraft.id, oldDraft.id, soon.id, later.id, newPub.id, oldPub.id]);
    expect(items.map((i) => i.state)).toEqual(["draft", "draft", "scheduled", "scheduled", "published", "published"]);
  });
});

describe("GET /api/v1/admin/news/[id]", () => {
  it("returns the item, and the one 404 for an unknown or malformed id", async () => {
    const created = (await create(draft)).json!;
    expect((await get(created.id)).json).toEqual(created);
    const unknown = await get(randomUUID());
    expect(unknown.status).toBe(404);
    const malformed = await get("not-a-uuid");
    expect(malformed.text).toBe(unknown.text);
  });
});

describe("PATCH /api/v1/admin/news/[id]", () => {
  it("keeps omitted keys, clears the English pair with explicit nulls, and bumps the version", async () => {
    const created = (await create({ ...draft, titleEn: "Title", bodyEn: "Body" })).json!;
    clock.set(at(T0, minutes(5)));
    const res = await patch(created.id, { version: 1, titleJa: "新しい題" });
    expect(res.status, res.text).toBe(200);
    expect(res.json).toMatchObject({ titleJa: "新しい題", bodyJa: "本文", titleEn: "Title", bodyEn: "Body", publishedAt: null, version: 2 });
    expect(res.json!.updatedAt).toBe(at(T0, minutes(5)).toISOString());

    const cleared = await patch(created.id, { version: 2, titleEn: null, bodyEn: null });
    expect(cleared.json).toMatchObject({ titleJa: "新しい題", titleEn: null, bodyEn: null, version: 3 });
  });

  it("refuses to leave half of the English pair, naming the empty one", async () => {
    const created = (await create({ ...draft, titleEn: "Title", bodyEn: "Body" })).json!;
    const res = await patch(created.id, { version: 1, bodyEn: null });
    expect(res.status).toBe(422);
    expect(Object.keys(res.json!.error.fields)).toEqual(["bodyEn"]);
    const plain = (await create(draft)).json!;
    const half = await patch(plain.id, { version: 1, titleEn: "Title" });
    expect(Object.keys(half.json!.error.fields)).toEqual(["bodyEn"]);
    expect((await row(plain.id))!.version).toBe(1);
  });

  it("answers a stale version with 409 and the current item, changing nothing", async () => {
    const created = (await create(draft)).json!;
    const updated = (await patch(created.id, { version: 1, titleJa: "一回目" })).json!;
    const res = await patch(created.id, { version: 1, titleJa: "古い版から" });
    expect(res.status).toBe(409);
    expect(res.json!.error.code).toBe("version_conflict");
    expect(res.json!.error.current).toEqual(updated);
    expect((await row(created.id))!.titleJa).toBe("一回目");
  });

  it("accepts an unchanged publish time already in the past, refuses a changed one", async () => {
    const created = (await create({ ...draft, publishedAt: "now" })).json!;
    clock.set(at(T0, minutes(30)));
    const same = await patch(created.id, { version: 1, titleJa: "直した", publishedAt: created.publishedAt });
    expect(same.status, same.text).toBe(200);
    expect(same.json!.publishedAt).toBe(T0.toISOString());

    const moved = await patch(created.id, { version: 2, publishedAt: at(T0, minutes(1)).toISOString() });
    expect(moved.status).toBe(422);
    expect(Object.keys(moved.json!.error.fields)).toEqual(["publishedAt"]);
  });

  it("\"now\" on an item already published keeps its publish time, so it stays read and keeps its place", async () => {
    const me = await reader();
    const older = (await create({ ...draft, titleJa: "前の", publishedAt: "now" })).json!;
    clock.set(at(T0, minutes(5)));
    const newer = (await create({ ...draft, titleJa: "後の", publishedAt: "now" })).json!;
    await call(user.seen.PUT, "/api/v1/news/seen", { method: "PUT", owner: me, body: { through: newer.publishedAt }, key: randomUUID() });
    expect(await unreadOf(me)).toBe(0);

    clock.set(at(T0, minutes(30)));
    const res = await patch(older.id, { version: 1, titleJa: "前の（訂正）", publishedAt: "now" });
    expect(res.status, res.text).toBe(200);
    expect(res.json!.publishedAt).toBe(T0.toISOString());
    expect((await row(older.id))!.publishedAt!.toISOString()).toBe(T0.toISOString());
    expect(await unreadOf(me)).toBe(0);
    expect(await titlesOf(me)).toEqual(["後の", "前の（訂正）"]);
  });

  it("\"now\" on a draft or a scheduled item publishes it at the clock", async () => {
    const scheduled = (await create({ ...draft, titleJa: "予定", publishedAt: at(T0, minutes(60)).toISOString() })).json!;
    const unpublished = (await create({ ...draft, titleJa: "下書き" })).json!;
    clock.set(at(T0, minutes(10)));
    for (const item of [scheduled, unpublished]) {
      const res = await patch(item.id, { version: 1, publishedAt: "now" });
      expect(res.status, res.text).toBe(200);
      expect(res.json).toMatchObject({ publishedAt: at(T0, minutes(10)).toISOString(), state: "published" });
    }
  });

  it("moving a published item to a later explicit time still takes the new time", async () => {
    const created = (await create({ ...draft, publishedAt: "now" })).json!;
    clock.set(at(T0, minutes(10)));
    const later = at(T0, minutes(20)).toISOString();
    const res = await patch(created.id, { version: 1, publishedAt: later });
    expect(res.status, res.text).toBe(200);
    expect(res.json).toMatchObject({ publishedAt: later, state: "scheduled" });
  });

  it("unpublishing (null) removes the item from users' lists and counts at once", async () => {
    const me = await reader();
    const created = (await create({ ...draft, titleJa: "公開中", publishedAt: "now" })).json!;
    expect(await titlesOf(me)).toEqual(["公開中"]);
    expect(await unreadOf(me)).toBe(1);

    const res = await patch(created.id, { version: 1, publishedAt: null });
    expect(res.json).toMatchObject({ publishedAt: null, state: "draft" });
    expect(await titlesOf(me)).toEqual([]);
    expect(await unreadOf(me)).toBe(0);
  });

  it("editing a published item never makes it unread again", async () => {
    const me = await reader();
    const created = (await create({ ...draft, publishedAt: "now" })).json!;
    await call(user.seen.PUT, "/api/v1/news/seen", { method: "PUT", owner: me, body: { through: created.publishedAt }, key: randomUUID() });
    expect(await unreadOf(me)).toBe(0);

    clock.set(at(T0, minutes(10)));
    expect((await patch(created.id, { version: 1, titleJa: "訂正", bodyJa: "訂正した本文", publishedAt: created.publishedAt })).status).toBe(200);
    expect(await unreadOf(me)).toBe(0);
  });

  it("answers an unknown id with the one 404", async () => {
    const res = await patch(randomUUID(), { version: 1, titleJa: "x" });
    expect(res.status).toBe(404);
  });
});

describe("DELETE /api/v1/admin/news/[id]", () => {
  it("answers a stale version with 409 and the current item, and keeps it", async () => {
    const created = (await create(draft)).json!;
    const updated = (await patch(created.id, { version: 1, titleJa: "直した" })).json!;
    const res = await remove(created.id, { version: 1 });
    expect(res.status).toBe(409);
    expect(res.json!.error.code).toBe("version_conflict");
    expect(res.json!.error.current).toEqual(updated);
    expect(await row(created.id)).toBeDefined();
  });

  it("deletes at the current version (a PATCH then a DELETE sent back to back both succeed)", async () => {
    const me = await reader();
    const created = (await create({ ...draft, titleJa: "消す", publishedAt: "now" })).json!;
    expect((await patch(created.id, { version: 1, bodyJa: "直前の修正" })).status).toBe(200);
    const res = await remove(created.id, { version: 2 });
    expect(res.status, res.text).toBe(204);
    expect(await row(created.id)).toBeUndefined();
    expect(await titlesOf(me)).toEqual([]);
  });

  it("requires the version in the JSON body", async () => {
    const created = (await create(draft)).json!;
    const res = await remove(created.id, {});
    expect(res.status).toBe(422);
    expect(res.json!.error.fields).toHaveProperty("version");
    expect(await row(created.id)).toBeDefined();
  });

  it("answers an unknown id with the one 404", async () => {
    expect((await remove(randomUUID(), { version: 1 })).status).toBe(404);
  });
});
