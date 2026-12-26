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
  it("returns release 'local' and tag null when RELEASE and RELEASE_TAG are unset", async () => {
    vi.stubEnv("RELEASE", undefined);
    vi.stubEnv("RELEASE_TAG", undefined);
    const res = await version();
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"release":"local","tag":null}');
  });

  it("returns RELEASE read at request time", async () => {
    vi.stubEnv("RELEASE", "2026.11.28-abc1234");
    vi.stubEnv("RELEASE_TAG", undefined);
    const res = await version();
    expect(await res.json()).toEqual({ release: "2026.11.28-abc1234", tag: null });
  });

  // REL-3: images built by the release workflow carry RELEASE_TAG; the deploy
  // scripts match this exact body (deploy/release/lib.sh is_version_body).
  it("reports the release tag the image was built with, after the sha", async () => {
    vi.stubEnv("RELEASE", "a".repeat(40));
    vi.stubEnv("RELEASE_TAG", "v1.20.3");
    const res = await version();
    expect(await res.text()).toBe(`{"release":"${"a".repeat(40)}","tag":"v1.20.3"}`);
  });

  it.each(["", "1.2.3", "v1.2", "v01.2.3", "v1.2.3-rc.1", "v1.2.3\n"])("reports tag null for a RELEASE_TAG that is not vX.Y.Z (%j)", async (tag) => {
    vi.stubEnv("RELEASE", "b".repeat(40));
    vi.stubEnv("RELEASE_TAG", tag);
    const res = await version();
    expect(await res.json()).toEqual({ release: "b".repeat(40), tag: null });
  });
});
