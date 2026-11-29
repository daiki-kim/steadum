import { afterEach, describe, expect, it, vi } from "vitest";

import { GET as live } from "@/app/api/v1/health/live/route";
import { GET as version } from "@/app/api/v1/version/route";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/v1/health/live", () => {
  it("returns 200 {status: live} without touching the database", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://nobody:nothing@127.0.0.1:1/none");
    const res = await live();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "live" });
  });
});

describe("GET /api/v1/version", () => {
  it("returns release 'local' when RELEASE is unset", async () => {
    vi.stubEnv("RELEASE", undefined);
    const res = await version();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ release: "local" });
  });

  it("returns RELEASE read at request time", async () => {
    vi.stubEnv("RELEASE", "2026.11.28-abc1234");
    const res = await version();
    expect(await res.json()).toEqual({ release: "2026.11.28-abc1234" });
  });
});
