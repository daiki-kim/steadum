// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { requestPendingStart, takePendingStart } from "./pending-start";

describe("pending start (ONB-4)", () => {
  afterEach(() => {
    takePendingStart();
    vi.restoreAllMocks();
  });

  it("is not asked for by default: a direct visit starts nothing (GAP-13)", () => {
    expect(takePendingStart()).toBe(false);
  });

  it("is taken once: a second read, a later render or a revisit starts nothing", () => {
    requestPendingStart();
    expect(takePendingStart()).toBe(true);
    expect(takePendingStart()).toBe(false);
  });

  it("asked twice before it is read is still one start", () => {
    requestPendingStart();
    requestPendingStart();
    expect(takePendingStart()).toBe(true);
    expect(takePendingStart()).toBe(false);
  });

  it("never writes storage or the address", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const pushState = vi.spyOn(history, "pushState");
    const replaceState = vi.spyOn(history, "replaceState");
    const before = location.href;
    requestPendingStart();
    takePendingStart();
    expect(setItem).not.toHaveBeenCalled();
    expect(pushState).not.toHaveBeenCalled();
    expect(replaceState).not.toHaveBeenCalled();
    expect(location.href).toBe(before);
  });
});
