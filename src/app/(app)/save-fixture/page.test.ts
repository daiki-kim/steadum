import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => {} }));

const { default: SaveFixturePage } = await import("./page");

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/save-fixture", () => {
  it("is a 404 unless the server runs with UI_FIXTURES=1", async () => {
    vi.stubEnv("UI_FIXTURES", "");
    await expect(SaveFixturePage()).rejects.toMatchObject({ digest: expect.stringContaining("404") });
  });

  it("renders the fixture screen with UI_FIXTURES=1", async () => {
    vi.stubEnv("UI_FIXTURES", "1");
    await expect(SaveFixturePage()).resolves.toBeTruthy();
  });
});
