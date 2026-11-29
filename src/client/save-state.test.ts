import { describe, expect, it } from "vitest";

import type { QueueJob } from "./mutation-queue";
import { SAVE_STATES, deriveSaveState } from "./save-state";

const job = (overrides: Partial<QueueJob>): QueueJob => ({
  id: "j",
  slot: "s",
  request: { method: "PATCH", path: "/x", body: {} },
  idempotencyKey: "k",
  status: "queued",
  attempts: 0,
  createdAt: 0,
  ...overrides,
});

describe("deriveSaveState", () => {
  it("names exactly the nine states of DESIGN.md States", () => {
    expect(SAVE_STATES).toEqual(["idle", "editing", "saving", "saved", "validationError", "networkError", "retrying", "conflict", "confirming"]);
  });

  it.each<[string, Parameters<typeof deriveSaveState>[0], string]>([
    ["nothing happened", { jobs: [] }, "idle"],
    ["unsaved local input", { jobs: [], editing: true }, "editing"],
    ["first attempt in flight", { jobs: [job({ status: "sending", attempts: 1 })] }, "saving"],
    ["waiting behind another job", { jobs: [job({ status: "queued" })] }, "saving"],
    ["acknowledged", { jobs: [], saved: true }, "saved"],
    ["local check failed", { jobs: [], localError: true }, "validationError"],
    ["server said 422", { jobs: [job({ status: "invalid" })] }, "validationError"],
    ["network failure", { jobs: [job({ status: "failed" })] }, "networkError"],
    ["refused by the server", { jobs: [job({ status: "rejected" })] }, "networkError"],
    ["resend in flight", { jobs: [job({ status: "sending", attempts: 2 })] }, "retrying"],
    ["stale version", { jobs: [job({ status: "conflict" })] }, "conflict"],
    ["destructive action awaiting confirmation", { jobs: [], confirming: true }, "confirming"],
  ])("%s → %s", (_, input, state) => {
    expect(deriveSaveState(input)).toBe(state);
  });

  it("a request in flight wins over an older failure of the same slot", () => {
    expect(deriveSaveState({ jobs: [job({ status: "failed", attempts: 1 }), job({ status: "sending", attempts: 1 })] })).toBe("saving");
  });

  it("new typing is shown as editing even while an older save is unsent", () => {
    expect(deriveSaveState({ jobs: [job({ status: "failed" })], editing: true })).toBe("editing");
  });

  it("confirmation wins over everything", () => {
    expect(deriveSaveState({ jobs: [job({ status: "failed" })], editing: true, confirming: true })).toBe("confirming");
  });

  it("a conflict wins over a plain failure", () => {
    expect(deriveSaveState({ jobs: [job({ status: "failed" }), job({ status: "conflict" })] })).toBe("conflict");
  });
});
