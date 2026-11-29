import { describe, expect, it } from "vitest";

import { createRateLimiter } from "@/server/auth/rate-limit";

describe("createRateLimiter", () => {
  it("blocks a key after `limit` failures within the window, per key", () => {
    let now = 0;
    const limiter = createRateLimiter({ limit: 3, windowMs: 1000, now: () => now });
    for (let i = 0; i < 3; i += 1) {
      expect(limiter.isBlocked("a")).toBe(false);
      limiter.recordFailure("a");
    }
    expect(limiter.isBlocked("a")).toBe(true);
    expect(limiter.isBlocked("b")).toBe(false);
    now = 1001;
    expect(limiter.isBlocked("a")).toBe(false);
  });

  it("forgets a key on success", () => {
    const limiter = createRateLimiter({ limit: 2, windowMs: 1000, now: () => 0 });
    limiter.recordFailure("a");
    limiter.reset("a");
    limiter.recordFailure("a");
    expect(limiter.isBlocked("a")).toBe(false);
  });
});
