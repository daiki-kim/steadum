import { describe, expect, it, vi } from "vitest";

import { ApiError } from "./api";
import { MutationQueue, clearQueue, countsAsUnsent, isStale, memoryStorage, queueStorageKey, sessionQueueStorage, type QueueJob, type QueueSender } from "./mutation-queue";

const networkError = () => new ApiError({ kind: "network", status: 0, code: "network_error", retryable: true });
const validationError = (fields: Record<string, string>) => new ApiError({ kind: "validation", status: 422, code: "validation_failed", retryable: false, fields });
const versionConflict = (current: unknown) => new ApiError({ kind: "version_conflict", status: 409, code: "version_conflict", retryable: false, current });
const keyReused = () => new ApiError({ kind: "idempotency_reused", status: 422, code: "idempotency_key_reused", retryable: false });
const notFoundError = () => new ApiError({ kind: "not_found", status: 404, code: "not_found", retryable: false });

/** A sender whose replies the test hands out one by one. */
function scriptedSender() {
  const calls: Array<{ job: QueueJob; resolve: (data: unknown) => void; reject: (error: unknown) => void }> = [];
  const send = vi.fn<QueueSender>(
    (job) =>
      new Promise((resolve, reject) => {
        calls.push({ job: structuredClone(job), resolve: (data) => resolve({ status: 200, data, replayed: false }), reject });
      }),
  );
  return { send, calls };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

let counter = 0;
const keys = () => `idem-${++counter}`;

/**
 * Loads attempted jobs of `/api/v1/sets/1` as a previous page left them: failed (outcome
 * unknown), or refused with a version conflict naming `conflict` as current.
 */
function restoreAttempted(
  queue: MutationQueue,
  storage: ReturnType<typeof memoryStorage>,
  jobs: { slot: string; body: Record<string, unknown>; key: string; conflict?: unknown }[],
) {
  storage.write(
    jobs.map(({ slot, body, key, conflict }, i) => ({
      id: `left-${i}`,
      slot,
      request: { method: "PATCH", path: "/api/v1/sets/1", body },
      idempotencyKey: key,
      status: conflict === undefined ? "failed" : "conflict",
      attempts: 1,
      firstSentAt: Date.now(),
      createdAt: i,
      error: conflict === undefined ? { kind: "network", status: 0, code: "network_error", retryable: true } : versionConflict(conflict).toJSON(),
    })),
  );
  queue.restore();
}

const patch = (name: string, version = 1) => ({ method: "PATCH" as const, path: "/api/v1/menus/1", body: { name, version } });

describe("MutationQueue", () => {
  it("stores the job, with its key and draft, before the request goes out", async () => {
    const storage = memoryStorage();
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage, createKey: keys });
    send.mockImplementationOnce(async (job) => {
      // Written before the attempt: a page closed mid-flight still has the job.
      expect(storage.read()).toEqual([expect.objectContaining({ slot: "menu", idempotencyKey: job.idempotencyKey, draft: "A", status: "sending" })]);
      return new Promise(() => {});
    });
    queue.enqueue("menu", patch("A"), { draft: "A", label: "Menu" });
    await tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(0);
  });

  it("keeps a job that failed on the network, with its input and key, and retries with the same key", async () => {
    const storage = memoryStorage();
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage, createKey: keys });
    queue.enqueue("menu", patch("A"), { draft: "A" });
    await tick();
    calls[0]!.reject(networkError());
    await tick();

    const [failed] = queue.jobs();
    expect(failed).toMatchObject({ slot: "menu", status: "failed", draft: "A", attempts: 1, error: { kind: "network" } });
    expect(storage.read()[0]).toMatchObject({ status: "failed", draft: "A", idempotencyKey: failed!.idempotencyKey });

    queue.retry("menu");
    await tick();
    expect(queue.jobs()[0]).toMatchObject({ status: "sending", attempts: 2 });
    expect(calls[1]!.job.idempotencyKey).toBe(failed!.idempotencyKey);
    calls[1]!.resolve({ name: "A", version: 2 });
    await tick();
    expect(queue.jobs()).toEqual([]);
    expect(storage.read()).toEqual([]);
    expect(queue.saved("menu")).toMatchObject({ draft: "A", data: { name: "A", version: 2 } });
  });

  it("reports successes to listeners, with what the job asked to invalidate", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    const onSuccess = vi.fn();
    queue.onSuccess(onSuccess);
    queue.enqueue("menu", patch("A"), { draft: "A", invalidates: [["menus"]] });
    await tick();
    calls[0]!.resolve({ version: 2 });
    await tick();
    expect(onSuccess).toHaveBeenCalledWith(expect.objectContaining({ slot: "menu", invalidates: [["menus"]] }), { version: 2 });
  });

  it("does not send the same job twice when retries overlap", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    queue.enqueue("menu", patch("A"), { draft: "A" });
    await tick();
    calls[0]!.reject(networkError());
    await tick();
    queue.retry();
    queue.retry("menu");
    queue.retry();
    await tick();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("coalesces an edit that has not been sent yet into the waiting job", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    queue.enqueue("other", patch("X"), {});
    queue.enqueue("menu", patch("A"), { draft: "A" });
    queue.enqueue("menu", patch("AB"), { draft: "AB" });
    expect(queue.jobs().filter((job) => job.slot === "menu")).toHaveLength(1);
    expect(queue.jobs().find((job) => job.slot === "menu")).toMatchObject({ draft: "AB", request: patch("AB") });
    await tick();
    calls[0]!.resolve({});
    await tick();
    expect(calls[1]!.job.request.body).toEqual({ name: "AB", version: 1 });
  });

  it("re-submitting the same input after a failure is a retry with the same key", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    queue.enqueue("menu", patch("A"), { draft: "A" });
    await tick();
    calls[0]!.reject(networkError());
    await tick();
    queue.enqueue("menu", patch("A"), { draft: "A" });
    await tick();
    expect(queue.jobs()).toHaveLength(1);
    expect(calls[1]!.job.idempotencyKey).toBe(calls[0]!.job.idempotencyKey);
  });

  it("queues a different edit behind one whose outcome is unknown and carries the new version over", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    queue.enqueue("menu", patch("A", 4), { draft: "A" });
    await tick();
    calls[0]!.reject(networkError());
    await tick();
    queue.enqueue("menu", patch("AB", 4), { draft: "AB" });
    expect(queue.jobs().map((job) => [job.draft, job.status])).toEqual([
      ["A", "failed"],
      ["AB", "failed"],
    ]);

    queue.retry();
    await tick();
    // The earlier attempt goes first, with its own key: if it had been applied, it is replayed.
    expect(calls[1]!.job.idempotencyKey).toBe(calls[0]!.job.idempotencyKey);
    calls[1]!.resolve({ name: "A", version: 5 });
    await tick();
    expect(calls[2]!.job.request.body).toEqual({ name: "AB", version: 5 });
    expect(calls[2]!.job.idempotencyKey).not.toBe(calls[0]!.job.idempotencyKey);
  });

  it("moves a new edit onto the version its slot's last save returned, while the screen still holds the old one", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    queue.enqueue("menu", patch("A", 1), { draft: "A" });
    await tick();
    calls[0]!.resolve({ name: "A", version: 2 });
    await tick();
    // The screen has not refetched yet, so it builds the next request on version 1.
    queue.enqueue("menu", patch("AB", 1), { draft: "AB" });
    await tick();
    expect(calls[1]!.job.request.body).toEqual({ name: "AB", version: 2 });
    calls[1]!.resolve({ name: "AB", version: 3 });
    await tick();
    // Once the screen has caught up (version 3), its request is sent as it is.
    queue.enqueue("menu", patch("ABC", 3), { draft: "ABC" });
    await tick();
    expect(calls[2]!.job.request.body).toEqual({ name: "ABC", version: 3 });
  });

  it("chains versions per resource, so two fields of one record saved offline both succeed", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    const set = (body: Record<string, unknown>) => ({ method: "PATCH" as const, path: "/api/v1/sets/1", body });
    queue.enqueue("set:1:weight", set({ weightKg: 60, version: 1 }), { draft: "60" });
    await tick();
    calls[0]!.reject(networkError());
    await tick();
    // Still offline: the second field of the same set waits behind the first (not sent ahead of it).
    queue.enqueue("set:1:reps", set({ reps: 8, version: 1 }), { draft: "8" });
    await tick();
    expect(calls).toHaveLength(1);
    expect(queue.jobs().map((job) => [job.slot, job.status])).toEqual([
      ["set:1:weight", "failed"],
      ["set:1:reps", "failed"],
    ]);

    // Back online.
    queue.retry();
    await tick();
    calls[1]!.resolve({ weightKg: 60, reps: null, version: 2 });
    await tick();
    expect(calls[2]!.job.request.body).toEqual({ reps: 8, version: 2 });
    calls[2]!.resolve({ weightKg: 60, reps: 8, version: 3 });
    await tick();
    expect(queue.jobs()).toEqual([]);

    // A later edit of either field, built on the version the screen still holds, follows too.
    queue.enqueue("set:1:weight", set({ weightKg: 62.5, version: 1 }), { draft: "62.5" });
    await tick();
    expect(calls[3]!.job.request.body).toEqual({ weightKg: 62.5, version: 3 });
  });

  it("re-keys an attempted job of the same resource and version once another one wins that version", async () => {
    const { send, calls } = scriptedSender();
    const storage = memoryStorage();
    const queue = new MutationQueue({ send, storage, createKey: keys });
    // b ran (and failed) on its own while a was unsent, e.g. in a page built before b had to wait behind a.
    restoreAttempted(queue, storage, [
      { slot: "a", body: { weightKg: 60, version: 1 }, key: "key-a" },
      { slot: "b", body: { reps: 8, version: 1 }, key: "key-b" },
    ]);
    queue.retry();
    await tick();
    expect(calls[0]!.job.idempotencyKey).toBe("key-a");
    calls[0]!.resolve({ version: 2 });
    await tick();
    // Only one request can win version 1, so b's earlier attempt was not applied: new body, new key.
    expect(calls[1]!.job.request.body).toEqual({ reps: 8, version: 2 });
    expect(calls[1]!.job.idempotencyKey).not.toBe("key-b");
  });

  it("holds a change of a record behind an earlier unsent change of the same record (other slot), so a delete never overtakes a correction", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    const entry = "/api/v1/food-entries/1";
    queue.enqueue("entry:1:edit", { method: "PATCH", path: entry, body: { quantity: 100, version: 1 } }, {});
    await tick();
    calls[0]!.reject(networkError());
    await tick();
    // Made while the correction is unsent: not sent ahead of it (FIX-5: the delete arrived first and the correction got 404).
    queue.enqueue("entry:1:delete", { method: "DELETE", path: entry, body: { version: 1 } }, {});
    await tick();
    expect(calls).toHaveLength(1);
    expect(queue.jobs().map((job) => [job.slot, job.status, job.attempts])).toEqual([
      ["entry:1:edit", "failed", 1],
      ["entry:1:delete", "failed", 0],
    ]);

    queue.retry();
    await tick();
    expect(calls[1]!.job.request).toMatchObject({ method: "PATCH" });
    calls[1]!.resolve({ quantity: 100, version: 2 });
    await tick();
    expect(calls[2]!.job.request).toEqual({ method: "DELETE", path: entry, body: { version: 2 } });
    calls[2]!.resolve(undefined);
    await tick();
    expect(queue.jobs()).toEqual([]);
  });

  describe("when the change a waiting one stands behind settles, synchronous subscribers never see the waiting one as unsent on its own", () => {
    const entry = "/api/v1/food-entries/1";
    type Seen = Array<Array<[string, string]>>;

    /** A correction left unsent (online, 5xx-like network failure), a delete waiting behind it, and every snapshot recorded. */
    async function heldDelete() {
      const { send, calls } = scriptedSender();
      const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
      queue.enqueue("entry:1:edit", { method: "PATCH", path: entry, body: { quantity: 100, version: 1 } }, {});
      await tick();
      calls[0]!.reject(networkError());
      await tick();
      queue.enqueue("entry:1:delete", { method: "DELETE", path: entry, body: { version: 1 } }, {});
      await tick();
      expect(queue.jobs().map((job) => [job.slot, job.status])).toEqual([
        ["entry:1:edit", "failed"],
        ["entry:1:delete", "failed"],
      ]);
      const seen: Seen = [];
      queue.subscribe(() => seen.push(queue.snapshot().jobs.map((job) => [job.slot, job.status])));
      return { queue, calls, seen };
    }

    /** The delete shows as unsent only while the correction it waits for is still unsettled (unsent, about to go, or in flight). */
    function expectNoOrphanedWait(seen: Seen) {
      expect(seen.length).toBeGreaterThan(0);
      for (const jobs of seen) {
        const deleteStatus = jobs.find(([slot]) => slot === "entry:1:delete")?.[1];
        const editStatus = jobs.find(([slot]) => slot === "entry:1:edit")?.[1];
        if (deleteStatus === "failed") expect(["failed", "queued", "sending"]).toContain(editStatus);
      }
    }

    it("acknowledged: the success listener and every subscriber see the delete already on its way", async () => {
      const { queue, calls, seen } = await heldDelete();
      const atSuccess: Array<Array<[string, string]>> = [];
      queue.onSuccess(() => atSuccess.push(queue.snapshot().jobs.map((job) => [job.slot, job.status])));
      queue.retry("entry:1:edit");
      await tick();
      expect(calls[1]!.job.slot).toBe("entry:1:edit");
      calls[1]!.resolve({ quantity: 100, version: 2 });
      await tick();
      expect(atSuccess[0]).toEqual([["entry:1:delete", "queued"]]);
      expectNoOrphanedWait(seen);
      expect(calls[2]!.job.request).toEqual({ method: "DELETE", path: entry, body: { version: 2 } });
    });

    it("acknowledged: the release, the notification, the success listener and the send come in that order (FIX-7)", async () => {
      const { send, calls } = scriptedSender();
      const events: string[] = [];
      const queue = new MutationQueue({
        send: (job) => {
          events.push(`send ${job.slot}`);
          return send(job);
        },
        storage: memoryStorage(),
        createKey: keys,
      });
      queue.enqueue("entry:1:edit", { method: "PATCH", path: entry, body: { quantity: 100, version: 1 } }, {});
      await tick();
      calls[0]!.reject(networkError());
      await tick();
      queue.enqueue("entry:1:delete", { method: "DELETE", path: entry, body: { version: 1 } }, {});
      await tick();
      queue.retry("entry:1:edit");
      await tick();
      const status = () => queue.snapshot().jobs.map((job) => `${job.slot}=${job.status}`).join(",");
      queue.subscribe(() => events.push(`changed ${status()}`));
      queue.onSuccess(() => events.push(`success ${status()}`));
      events.length = 0;
      calls[1]!.resolve({ quantity: 100, version: 2 });
      await tick();
      expect(events.slice(0, 3)).toEqual(["changed entry:1:delete=queued", "success entry:1:delete=queued", "changed entry:1:delete=sending"]);
      expect(events[3]).toBe("send entry:1:delete");
    });

    it("refused: subscribers see the refusal and the released delete in one change", async () => {
      const { queue, calls, seen } = await heldDelete();
      queue.retry("entry:1:edit");
      await tick();
      calls[1]!.reject(notFoundError());
      await tick();
      expectNoOrphanedWait(seen);
      expect(seen).toContainEqual([
        ["entry:1:edit", "rejected"],
        ["entry:1:delete", "queued"],
      ]);
      expect(calls[2]!.job.slot).toBe("entry:1:delete");
    });

    it("discarded: subscribers never see the delete unsent without the correction", async () => {
      const { queue, calls, seen } = await heldDelete();
      queue.discard("entry:1:edit");
      await tick();
      expectNoOrphanedWait(seen);
      expect(seen[0]).toEqual([["entry:1:delete", "queued"]]);
      expect(calls[1]!.job.slot).toBe("entry:1:delete");
    });

    it("discarded in flight, then failed: subscribers never see the delete unsent without the correction", async () => {
      const { queue, calls, seen } = await heldDelete();
      queue.retry("entry:1:edit");
      await tick();
      queue.discard("entry:1:edit");
      calls[1]!.reject(networkError());
      await tick();
      expectNoOrphanedWait(seen);
      expect(calls[2]!.job.slot).toBe("entry:1:delete");
    });
  });

  it("retrying one slot resends the earlier unsent changes of the same record first", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    const entry = "/api/v1/food-entries/1";
    queue.enqueue("other", { method: "PATCH", path: "/api/v1/food-entries/2", body: { quantity: 1, version: 1 } }, {});
    queue.enqueue("entry:1:edit", { method: "PATCH", path: entry, body: { quantity: 100, version: 1 } }, {});
    queue.enqueue("entry:1:delete", { method: "DELETE", path: entry, body: { version: 1 } }, {});
    await tick();
    calls[0]!.reject(networkError());
    await tick();
    expect(queue.jobs().map((job) => job.status)).toEqual(["failed", "failed", "failed"]);

    queue.retry("entry:1:delete");
    await tick();
    expect(calls[1]!.job.slot).toBe("entry:1:edit");
    calls[1]!.resolve({ version: 2 });
    await tick();
    expect(calls[2]!.job).toMatchObject({ slot: "entry:1:delete", request: { body: { version: 2 } } });
    calls[2]!.resolve(undefined);
    await tick();
    // The other record was not asked for.
    expect(calls).toHaveLength(3);
    expect(queue.jobs()).toEqual([expect.objectContaining({ slot: "other", status: "failed" })]);
  });

  it("a change waiting behind a stale one is not sent by a plain retry; it counts as stale and confirming it sends both, in order", async () => {
    let now = Date.parse("2026-11-28T00:00:00Z");
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys, now: () => now });
    const entry = "/api/v1/food-entries/1";
    queue.enqueue("entry:1:edit", { method: "PATCH", path: entry, body: { quantity: 100, version: 1 } }, {});
    await tick();
    calls[0]!.reject(networkError());
    await tick();
    queue.enqueue("entry:1:delete", { method: "DELETE", path: entry, body: { version: 1 } }, {});
    queue.enqueue("entry:1:note", { method: "PATCH", path: entry, body: { note: "x", version: 1 } }, {});
    now += 21 * 60 * 60 * 1000;

    // Back online / "retry all": the stale correction waits for the user, so nothing behind it goes either.
    queue.retry();
    await tick();
    expect(calls).toHaveLength(1);
    expect(queue.jobs().map((job) => [job.slot, job.status])).toEqual([
      ["entry:1:edit", "failed"],
      ["entry:1:delete", "failed"],
      ["entry:1:note", "failed"],
    ]);
    // Shown as needing a check, like the correction it waits for.
    expect(queue.jobs().map((job) => queue.isStale(job))).toEqual([true, true, true]);

    // Confirming the last one confirms the chain down to the correction, which goes first.
    queue.retry("entry:1:note", { confirmedStale: true });
    await tick();
    expect(calls[1]!.job.slot).toBe("entry:1:edit");
    calls[1]!.resolve({ version: 2 });
    await tick();
    expect(calls[2]!.job).toMatchObject({ slot: "entry:1:delete", request: { body: { version: 2 } } });
    calls[2]!.resolve(undefined);
    await tick();
    expect(calls[3]!.job.slot).toBe("entry:1:note");
  });

  it.each([
    ["acknowledged after a retry", "ack"],
    ["discarded", "discard"],
    ["refused", "refuse"],
  ] as const)("a change waiting behind another goes out on its own once that one is %s", async (_, settle) => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    const set = "/api/v1/sets/1";
    queue.enqueue("weight", { method: "PATCH", path: set, body: { weightKg: 60, version: 1 } }, {});
    await tick();
    // Online, but the server failed: the outcome is unknown.
    calls[0]!.reject(new ApiError({ kind: "server", status: 503, code: "unavailable", retryable: true }));
    await tick();
    queue.enqueue("reps", { method: "PATCH", path: set, body: { reps: 8, version: 1 } }, {});
    await tick();
    expect(calls).toHaveLength(1);
    // Unsent for the same reason as the job it waits for.
    expect(queue.jobs()[1]).toMatchObject({ slot: "reps", status: "failed", attempts: 0, error: { kind: "server", status: 503 } });

    if (settle === "discard") {
      queue.discard("weight");
      await tick();
      expect(calls[1]!.job).toMatchObject({ slot: "reps", request: { body: { reps: 8, version: 1 } } });
      return;
    }
    queue.retry("weight");
    await tick();
    expect(calls[1]!.job.slot).toBe("weight");
    if (settle === "ack") calls[1]!.resolve({ version: 2 });
    else calls[1]!.reject(validationError({ weightKg: "bad" }));
    await tick();
    expect(calls[2]!.job).toMatchObject({ slot: "reps", request: { body: { reps: 8, version: settle === "ack" ? 2 : 1 } } });
  });

  it("a waiting change that was never sent is replaced by a newer edit of its slot, not queued twice", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    const set = "/api/v1/sets/1";
    queue.enqueue("weight", { method: "PATCH", path: set, body: { weightKg: 60, version: 1 } }, {});
    await tick();
    calls[0]!.reject(networkError());
    await tick();
    queue.enqueue("reps", { method: "PATCH", path: set, body: { reps: 8, version: 1 } }, { draft: "8" });
    queue.enqueue("reps", { method: "PATCH", path: set, body: { reps: 9, version: 1 } }, { draft: "9" });
    expect(queue.jobs().filter((job) => job.slot === "reps")).toEqual([expect.objectContaining({ draft: "9", status: "failed" })]);
  });

  it("does not hold a create behind an earlier unsent create of the same list", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    const post = (name: string) => ({ method: "POST" as const, path: "/api/v1/menus", body: { name } });
    queue.enqueue("create:a", post("A"), {});
    await tick();
    calls[0]!.reject(networkError());
    await tick();
    queue.enqueue("create:b", post("B"), {});
    await tick();
    expect(calls[1]!.job.slot).toBe("create:b");
  });

  it("coming back online while a request is failing still resends everything (the retry is not lost)", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    queue.enqueue("a", { method: "PATCH", path: "/api/v1/sets/1", body: { reps: 1, version: 1 } }, {});
    await tick();
    calls[0]!.reject(networkError());
    await tick();
    // Made just before reconnecting: in flight when the browser says it is online again.
    queue.enqueue("b", { method: "PATCH", path: "/api/v1/sets/2", body: { reps: 2, version: 1 } }, {});
    await tick();
    expect(queue.jobs().map((job) => job.status)).toEqual(["failed", "sending"]);
    queue.retry();
    // The request that was sent while offline fails after the retry was asked for.
    calls[1]!.reject(networkError());
    await tick();
    expect(calls[2]!.job.slot).toBe("a");
    calls[2]!.resolve({ version: 2 });
    await tick();
    expect(calls[3]!.job.slot).toBe("b");
    expect(calls[3]!.job.idempotencyKey).toBe(calls[1]!.job.idempotencyKey);
    calls[3]!.resolve({ version: 2 });
    await tick();
    expect(queue.jobs()).toEqual([]);
  });

  it("sends a changed create under the key of the create whose outcome is unknown", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    const post = (name: string) => ({ method: "POST" as const, path: "/api/v1/menus", body: { name } });
    queue.enqueue("create", post("A"), { draft: "A" });
    await tick();
    calls[0]!.reject(networkError());
    await tick();
    queue.enqueue("create", post("AB"), { draft: "AB" });
    expect(queue.jobs()).toHaveLength(1);
    expect(queue.jobs()[0]).toMatchObject({ draft: "AB", idempotencyKey: calls[0]!.job.idempotencyKey });
    await tick();
    // Not applied before: this creates the one record with the new input.
    expect(calls[1]!.job.request.body).toEqual({ name: "AB" });
    expect(calls[1]!.job.idempotencyKey).toBe(calls[0]!.job.idempotencyKey);
  });

  it.each([
    ["acknowledged", (call: { resolve: (data: unknown) => void }) => call.resolve({ id: "1" })],
    ["lost", (call: { reject: (error: unknown) => void }) => call.reject(networkError())],
  ] as const)("a create made while the previous one is in flight is a second create, whether the first is %s", async (_, settle) => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    const post = (name: string) => ({ method: "POST" as const, path: "/api/v1/menus", body: { name } });
    queue.enqueue("create", post("A"), { draft: "A" });
    await tick();
    queue.enqueue("create", post("B"), { draft: "B" });
    settle(calls[0] as never);
    await tick();
    queue.retry();
    await tick();
    for (let i = 1; i < 5 && calls[i]; i += 1) {
      calls[i]!.resolve({ id: String(i) });
      await tick();
    }
    expect(queue.jobs()).toEqual([]);
    // Both inputs are kept and both go out, each under its own key.
    const sent = new Map(calls.map((call) => [call.job.idempotencyKey, call.job.draft]));
    expect([...new Set(sent.values())].sort()).toEqual(["A", "B"]);
    expect(sent.size).toBe(2);
  });

  it("a new edit of a slot whose job is past the key lifetime updates the input but sends nothing", async () => {
    let now = Date.parse("2026-11-28T00:00:00Z");
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys, now: () => now });
    queue.enqueue("menu", patch("A"), { draft: "A" });
    await tick();
    calls[0]!.reject(networkError());
    await tick();
    now += 21 * 60 * 60 * 1000;
    // Blur re-submits the same input; then the user changes it; then a create in another slot.
    queue.enqueue("menu", patch("A"), { draft: "A" });
    queue.enqueue("menu", patch("AB"), { draft: "AB" });
    await tick();
    expect(calls).toHaveLength(1);
    expect(queue.jobs()).toEqual([expect.objectContaining({ status: "failed", draft: "AB", request: patch("AB") })]);

    queue.retry("menu", { confirmedStale: true });
    await tick();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.job.request.body).toEqual({ name: "AB", version: 1 });
    // The confirmed resend starts a new key lifetime.
    expect(calls[1]!.job.firstSentAt).toBe(now);
  });

  it("a stale create re-entered is not sent under its old key on its own", async () => {
    let now = Date.parse("2026-11-28T00:00:00Z");
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys, now: () => now });
    const post = (name: string) => ({ method: "POST" as const, path: "/api/v1/menus", body: { name } });
    queue.enqueue("create", post("A"), { draft: "A" });
    await tick();
    calls[0]!.reject(networkError());
    await tick();
    now += 21 * 60 * 60 * 1000;
    queue.enqueue("create", post("AB"), { draft: "AB" });
    await tick();
    expect(calls).toHaveLength(1);
    expect(queue.jobs()[0]).toMatchObject({ status: "failed", draft: "AB" });
  });

  it("starts a new key lifetime when a job gets a new key", async () => {
    let now = Date.parse("2026-11-28T00:00:00Z");
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys, now: () => now });
    queue.enqueue("menu", patch("Mine", 1), { draft: "Mine" });
    await tick();
    calls[0]!.reject(versionConflict({ name: "Theirs", version: 3 }));
    await tick();
    now += 21 * 60 * 60 * 1000;
    queue.keepMine("menu");
    await tick();
    expect(calls[1]!.job.firstSentAt).toBe(now);
  });

  it("resolves a conflict its own replayed save caused (same resource, other slot)", async () => {
    const { send, calls } = scriptedSender();
    const storage = memoryStorage();
    const queue = new MutationQueue({ send, storage, createKey: keys });
    // F reached the server (v1 → v2) but its reply was lost; before F was retried, another field
    // of the same set was saved on v1 and the server said v2 is current (a page built before reps had to wait behind F).
    restoreAttempted(queue, storage, [
      { slot: "weight", body: { weightKg: 60, version: 1 }, key: "key-f" },
      { slot: "reps", body: { reps: 8, version: 1 }, key: "key-r", conflict: { weightKg: 60, reps: null, version: 2 } },
    ]);
    expect(queue.jobs().map((job) => job.status)).toEqual(["failed", "conflict"]);
    // F's retry is replayed (v2): the conflict was our own, so reps goes again on v2.
    queue.retry();
    await tick();
    calls[0]!.resolve({ weightKg: 60, reps: null, version: 2 });
    await tick();
    expect(calls[1]!.job.request.body).toEqual({ reps: 8, version: 2 });
    calls[1]!.resolve({ weightKg: 60, reps: 8, version: 3 });
    await tick();
    expect(queue.jobs()).toEqual([]);
  });

  it("keeps a conflict with someone else's change for the user", async () => {
    const { send, calls } = scriptedSender();
    const storage = memoryStorage();
    const queue = new MutationQueue({ send, storage, createKey: keys });
    // The server is at v5: other changes happened too.
    restoreAttempted(queue, storage, [
      { slot: "weight", body: { weightKg: 60, version: 1 }, key: "key-f" },
      { slot: "reps", body: { reps: 8, version: 1 }, key: "key-r", conflict: { version: 5 } },
    ]);
    queue.retry();
    await tick();
    calls[0]!.resolve({ version: 2 });
    await tick();
    expect(calls).toHaveLength(1);
    expect(queue.jobs()).toEqual([expect.objectContaining({ slot: "reps", status: "conflict" })]);
  });

  it("reports that the earlier create was saved when the server says the key was already used", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    const onStale = vi.fn();
    queue.onStale(onStale);
    const post = (name: string) => ({ method: "POST" as const, path: "/api/v1/menus", body: { name } });
    queue.enqueue("create", post("A"), { draft: "A", invalidates: [["menus"]] });
    await tick();
    calls[0]!.reject(networkError());
    await tick();
    queue.enqueue("create", post("AB"), { draft: "AB", invalidates: [["menus"]] });
    await tick();
    calls[1]!.reject(keyReused());
    await tick();
    expect(queue.jobs()[0]).toMatchObject({ status: "rejected", draft: "AB", error: { kind: "idempotency_reused" } });
    // The screen re-reads, so the record that was saved shows up.
    expect(onStale).toHaveBeenCalledWith(expect.objectContaining({ invalidates: [["menus"]] }));
  });

  it("does not resend on its own a job first sent so long ago that the server may have forgotten its key", async () => {
    let now = Date.parse("2026-11-28T00:00:00Z");
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys, now: () => now });
    queue.enqueue("old", patch("A"), {});
    // Another record: it does not wait for the stale one.
    queue.enqueue("never-sent", { method: "PATCH", path: "/api/v1/menus/2", body: { name: "B", version: 1 } }, {});
    await tick();
    calls[0]!.reject(networkError());
    await tick();
    now += 21 * 60 * 60 * 1000;
    expect(queue.jobs().map((job) => job.slot)).toEqual(["old", "never-sent"]);
    expect(isStale(queue.jobs()[0]!, now)).toBe(true);
    expect(isStale(queue.jobs()[1]!, now)).toBe(false);

    // What the provider does after a reload or when the browser comes back online.
    queue.retry();
    await tick();
    // Only the never-sent job goes; the stale one waits for the user.
    expect(calls.map((call) => call.job.slot)).toEqual(["old", "never-sent"]);
    calls[1]!.resolve({});
    await tick();
    // "Retry all" does not pick it up either.
    queue.retry();
    await tick();
    expect(calls).toHaveLength(2);

    queue.retry("old", { confirmedStale: true });
    await tick();
    expect(calls[2]!.job.slot).toBe("old");
  });

  it("forgets a discarded job in flight, even if it then fails", async () => {
    const storage = memoryStorage();
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage, createKey: keys });
    queue.enqueue("menu", patch("A"), {});
    await tick();
    queue.discard("menu");
    expect(queue.jobs()).toEqual([]);
    expect(storage.read()).toEqual([]);
    calls[0]!.reject(networkError());
    await tick();
    expect(queue.jobs()).toEqual([]);
  });

  it("clear() empties the queue and its storage (explicit sign-out)", async () => {
    const storage = memoryStorage();
    const { send } = scriptedSender();
    const queue = new MutationQueue({ send, storage, createKey: keys });
    queue.enqueue("menu", patch("A"), {});
    queue.clear();
    expect(queue.jobs()).toEqual([]);
    expect(storage.read()).toEqual([]);
  });

  it("sends in order and stops at a network failure, leaving everything after it unsent", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    queue.enqueue("a", patch("A"), {});
    queue.enqueue("b", patch("B"), {});
    queue.enqueue("c", patch("C"), {});
    await tick();
    expect(calls).toHaveLength(1);
    calls[0]!.reject(networkError());
    await tick();
    expect(calls).toHaveLength(1);
    expect(queue.jobs().map((job) => job.status)).toEqual(["failed", "failed", "failed"]);
    expect(queue.jobs().map((job) => job.attempts)).toEqual([1, 0, 0]);
  });

  it("keeps a rejected input as a validation error with the server's fields, replaced by the next edit", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    queue.enqueue("menu", patch(" "), { draft: " " });
    await tick();
    calls[0]!.reject(validationError({ name: "Required" }));
    await tick();
    expect(queue.jobs()[0]).toMatchObject({ status: "invalid", draft: " ", error: { fields: { name: "Required" } } });

    queue.enqueue("menu", patch("B"), { draft: "B" });
    await tick();
    expect(queue.jobs()).toHaveLength(1);
    // The server rolled the rejected request back, so the fix is a new request with a new key.
    expect(calls[1]!.job.idempotencyKey).not.toBe(calls[0]!.job.idempotencyKey);
  });

  it("holds a version conflict with the latest value; keeping mine resends on that version with a new key", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    queue.enqueue("menu", patch("Mine", 1), { draft: "Mine" });
    await tick();
    calls[0]!.reject(versionConflict({ name: "Theirs", version: 3 }));
    await tick();
    expect(queue.jobs()[0]).toMatchObject({ status: "conflict", error: { current: { name: "Theirs", version: 3 } } });

    queue.keepMine("menu");
    await tick();
    expect(calls[1]!.job.request.body).toEqual({ name: "Mine", version: 3 });
    expect(calls[1]!.job.idempotencyKey).not.toBe(calls[0]!.job.idempotencyKey);
  });

  it("taking the latest value drops my unsent change", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    queue.enqueue("menu", patch("Mine", 1), { draft: "Mine" });
    await tick();
    calls[0]!.reject(versionConflict({ name: "Theirs", version: 3 }));
    await tick();
    queue.discard("menu");
    expect(queue.jobs()).toEqual([]);
  });

  it("keeps going after a request the server refused, which stays for the page to report", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    queue.enqueue("gone", patch("A"), {});
    queue.enqueue("next", patch("B"), {});
    await tick();
    calls[0]!.reject(notFoundError());
    await tick();
    expect(calls).toHaveLength(2);
    expect(queue.jobs()[0]).toMatchObject({ slot: "gone", status: "rejected", error: { kind: "not_found" } });
  });

  it("a refusal its screen asks about (prompted) is not an unsent change; other refusals and failures still are (QA-6)", async () => {
    const { send, calls } = scriptedSender();
    const storage = memoryStorage();
    const queue = new MutationQueue({ send, storage, createKey: keys });
    const exists = () => new ApiError({ kind: "conflict", status: 409, code: "active_session_exists", retryable: false });
    queue.enqueue("start", { method: "POST", path: "/api/v1/workout-sessions", body: {} }, { prompted: ["active_session_exists"] });
    queue.enqueue("other-start", { method: "POST", path: "/api/v1/other", body: {} }, { prompted: ["active_session_exists"] });
    queue.enqueue("plain", { method: "POST", path: "/api/v1/plain", body: {} }, {});
    await tick();
    calls[0]!.reject(exists());
    await tick();
    calls[1]!.reject(notFoundError());
    await tick();
    calls[2]!.reject(exists());
    await tick();
    const bySlot = Object.fromEntries(queue.jobs().map((job) => [job.slot, job]));
    expect(bySlot.start).toMatchObject({ status: "rejected", error: { code: "active_session_exists" } });
    expect(countsAsUnsent(bySlot.start!)).toBe(false);
    // Prompted for another code: still unsent. Same code without the prompt: still unsent.
    expect(countsAsUnsent(bySlot["other-start"]!)).toBe(true);
    expect(countsAsUnsent(bySlot.plain!)).toBe(true);
    // Kept with the job across a reload.
    expect(storage.read().find((job) => job.slot === "start")?.prompted).toEqual(["active_session_exists"]);
  });

  it("a prompted job that is still on its way, or failed, counts as unsent (QA-6)", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    queue.enqueue("start", { method: "POST", path: "/api/v1/workout-sessions", body: {} }, { prompted: ["active_session_exists"] });
    await tick();
    expect(countsAsUnsent(queue.jobs()[0]!)).toBe(true);
    calls[0]!.reject(networkError());
    await tick();
    expect(queue.jobs()[0]).toMatchObject({ status: "failed" });
    expect(countsAsUnsent(queue.jobs()[0]!)).toBe(true);
  });

  it("a success clears the earlier rejected jobs of its slot", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    queue.enqueue("menu", patch("A"), {});
    await tick();
    calls[0]!.reject(networkError());
    await tick();
    queue.enqueue("menu", patch("B"), {});
    queue.retry();
    await tick();
    calls[1]!.reject(validationError({ name: "bad" }));
    await tick();
    calls[2]!.resolve({ version: 2 });
    await tick();
    expect(queue.jobs()).toEqual([]);
  });

  it("restores what a previous page left, as unsent with the same key, and never as in flight", () => {
    const storage = memoryStorage();
    const left: QueueJob = {
      id: "j1",
      slot: "menu",
      request: patch("A"),
      idempotencyKey: "idem-left",
      status: "sending",
      attempts: 1,
      draft: "A",
      createdAt: 1,
    };
    storage.write([left]);
    const queue = new MutationQueue({ send: vi.fn(), storage, createKey: keys });
    expect(queue.jobs()).toEqual([]);
    queue.restore();
    expect(queue.jobs()).toEqual([expect.objectContaining({ id: "j1", status: "failed", idempotencyKey: "idem-left", draft: "A", error: expect.objectContaining({ kind: "network" }) })]);
  });

  it("ignores stored entries it cannot replay", () => {
    const storage = memoryStorage();
    storage.write([{ slot: "x" } as unknown as QueueJob]);
    const queue = new MutationQueue({ send: vi.fn(), storage, createKey: keys });
    queue.restore();
    expect(queue.jobs()).toEqual([]);
  });

  it("notifies subscribers with a new snapshot on every change", async () => {
    const { send, calls } = scriptedSender();
    const queue = new MutationQueue({ send, storage: memoryStorage(), createKey: keys });
    const listener = vi.fn();
    queue.subscribe(listener);
    const before = queue.snapshot();
    queue.enqueue("menu", patch("A"), {});
    expect(queue.snapshot()).not.toBe(before);
    expect(listener).toHaveBeenCalled();
    await tick();
    calls[0]!.resolve({});
  });
});

describe("sessionQueueStorage", () => {
  function fakeStore() {
    const data = new Map<string, string>();
    return {
      data,
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
    };
  }

  it("keeps each account's queue under its own entry", () => {
    const store = fakeStore();
    const alice = sessionQueueStorage("alice", store);
    const bob = sessionQueueStorage("bob", store);
    alice.write([{ id: "1" } as QueueJob]);
    expect(store.data.has(queueStorageKey("alice"))).toBe(true);
    expect(bob.read()).toEqual([]);
  });

  it("clearQueue removes one account's entry and leaves the others", () => {
    const store = fakeStore();
    sessionQueueStorage("alice", store).write([{ id: "1" } as QueueJob]);
    sessionQueueStorage("bob", store).write([{ id: "2" } as QueueJob]);
    clearQueue("alice", store);
    expect(store.data.has(queueStorageKey("alice"))).toBe(false);
    expect(store.data.has(queueStorageKey("bob"))).toBe(true);
  });

  it("removes the entry when the queue empties", () => {
    const store = fakeStore();
    const storage = sessionQueueStorage("alice", store);
    storage.write([{ id: "1" } as QueueJob]);
    storage.write([]);
    expect(store.data.size).toBe(0);
  });

  it("drops a restored job whose prompted codes are not a list of strings, and keeps a well-formed one (QA-6)", () => {
    const store = fakeStore();
    const job = (id: string, prompted?: unknown) => ({
      id,
      slot: `slot-${id}`,
      idempotencyKey: `key-${id}`,
      attempts: 1,
      status: "rejected",
      request: { method: "POST", path: "/api/v1/workout-sessions", body: {} },
      error: { kind: "conflict", status: 409, code: "active_session_exists", retryable: false },
      createdAt: 0,
      ...(prompted === undefined ? {} : { prompted }),
    });
    store.data.set(
      queueStorageKey("alice"),
      JSON.stringify({
        owner: "alice",
        jobs: [job("none"), job("ok", ["active_session_exists"]), job("string", "active_session_exists"), job("number", [1]), job("object", { 0: "x" }), job("null", null)],
      }),
    );
    const restored = sessionQueueStorage("alice", store).read();
    expect(restored.map((one) => one.id)).toEqual(["none", "ok"]);
    // What remains is safe to count (the unsent notice, beforeunload).
    expect(restored.map(countsAsUnsent)).toEqual([true, false]);
  });

  it("reads a corrupt entry as empty and survives a store that throws", () => {
    const store = fakeStore();
    store.data.set(queueStorageKey("alice"), "{not json");
    expect(sessionQueueStorage("alice", store).read()).toEqual([]);
    const throwing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {},
    };
    const storage = sessionQueueStorage("alice", throwing);
    expect(storage.read()).toEqual([]);
    expect(() => storage.write([{ id: "1" } as QueueJob])).not.toThrow();
  });
});
