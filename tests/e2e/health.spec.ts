import { expect, test } from "./fixtures";
import { E2E_RELEASE_TAG } from "./global-setup";

test.describe("health and version endpoints", () => {
  test("GET /api/v1/health/live returns 200 {status: live}", async ({ request }) => {
    const res = await request.get("/api/v1/health/live");
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ status: "live" });
  });

  test("GET /api/v1/health/ready returns 200 {status: ready} with the database up", async ({ request }) => {
    const res = await request.get("/api/v1/health/ready");
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ status: "ready" });
  });

  test("GET /api/v1/health/ready returns 503 when the database is unreachable", async ({ playwright }) => {
    const baseURL = process.env.E2E_DB_DOWN_BASE_URL;
    expect(baseURL, "global-setup exports E2E_DB_DOWN_BASE_URL").toBeTruthy();
    const ctx = await playwright.request.newContext({ baseURL });
    try {
      const res = await ctx.get("/api/v1/health/ready");
      expect(res.status()).toBe(503);
      expect(await res.json()).toEqual({ status: "not_ready" });

      const liveRes = await ctx.get("/api/v1/health/live");
      expect(liveRes.status()).toBe(200);
    } finally {
      await ctx.dispose();
    }
  });

  test("GET /api/v1/version returns the RELEASE the server was started with", async ({ request }) => {
    const res = await request.get("/api/v1/version");
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ release: "e2e-release", tag: E2E_RELEASE_TAG });
  });
});
