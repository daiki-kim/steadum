import { afterEach, describe, expect, it, vi } from "vitest";

import type { BodyRecord } from "@/shared/body";

import { bodyDeleteSlot, bodyEntrySlot, deletedBodyDateOf, fetchBodyDay } from "./queries";

const record = (date: string): BodyRecord =>
  ({ id: `id-${date}`, date, weightKg: 70, bodyFatPercent: null, muscleMassKg: null, note: "", version: 1 }) as unknown as BodyRecord;

const respond = (body: unknown, status = 200) =>
  vi.fn<(input: RequestInfo | URL) => Promise<Response>>(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchBodyDay (QA-4: a day without a record is not a 404 in the console)", () => {
  it("reads the newest record up to that day from the list, never the day's own path", async () => {
    const fetch = respond({ today: "2026-11-20", items: [record("2026-11-18")], hasMore: true });
    vi.stubGlobal("fetch", fetch);
    expect(await fetchBodyDay("2026-11-18")).toEqual(record("2026-11-18"));
    const url = String(fetch.mock.calls[0]![0]);
    expect(url).toBe("/api/v1/body-records?before=2026-11-19&limit=1");
  });

  it("is null when the newest record before the next day is an earlier day, or there is none", async () => {
    vi.stubGlobal("fetch", respond({ today: "2026-11-20", items: [record("2026-11-17")], hasMore: false }));
    expect(await fetchBodyDay("2026-11-18")).toBeNull();
    vi.stubGlobal("fetch", respond({ today: "2026-11-20", items: [], hasMore: false }));
    expect(await fetchBodyDay("2026-11-18")).toBeNull();
  });

  it("asks for the next day across a month and a year end", async () => {
    const fetch = respond({ today: "2027-01-01", items: [], hasMore: false });
    vi.stubGlobal("fetch", fetch);
    await fetchBodyDay("2026-12-31");
    expect(String(fetch.mock.calls[0]![0])).toBe("/api/v1/body-records?before=2027-01-01&limit=1");
  });

  it("still fails on a connection error, so the screen offers a retry", async () => {
    vi.stubGlobal("fetch", respond({ error: { code: "internal" } }, 503));
    await expect(fetchBodyDay("2026-11-18")).rejects.toThrow();
  });
});

/** The body records screen marks a deleted record from its delete slot (DESIGN-4): the parser reads what the builder writes. */
describe("deletedBodyDateOf", () => {
  it("reads the day back from the slot BodyRecordList deletes it with", () => {
    expect(deletedBodyDateOf(bodyDeleteSlot("2026-06-15"))).toBe("2026-06-15");
  });

  it("is null for the day's entry and any other slot", () => {
    expect(deletedBodyDateOf(bodyEntrySlot("2026-06-15"))).toBeNull();
    expect(deletedBodyDateOf(bodyDeleteSlot(""))).toBeNull();
    expect(deletedBodyDateOf("meals:entry:e1:delete")).toBeNull();
  });
});
