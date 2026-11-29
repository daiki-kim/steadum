import { describe, expect, it } from "vitest";

import { remoteJwks } from "@/server/auth/google";

/** A fake JWKS endpoint: each fetch returns the next key set (or fails), with the given Cache-Control. */
function endpoint(cacheControl = "public, max-age=600") {
  let version = 0;
  let failing = false;
  const fetchImpl = Object.assign(
    async () => {
      fetchImpl.calls += 1;
      if (failing) throw new Error("ECONNREFUSED");
      version += 1;
      return new Response(JSON.stringify({ keys: [{ kid: `k${version}`, kty: "RSA" }] }), {
        headers: { "content-type": "application/json", "cache-control": cacheControl },
      });
    },
    { calls: 0 },
  );
  return { fetchImpl: fetchImpl as unknown as typeof fetch & { calls: number }, fail: (value: boolean) => (failing = value) };
}

const kids = async (source: ReturnType<typeof remoteJwks>, refresh = false) =>
  (await source({ refresh })).keys.map((key) => (key as { kid: string }).kid);

describe("remoteJwks", () => {
  it("serves the cached set for Cache-Control max-age, then fetches again", async () => {
    let now = 0;
    const { fetchImpl } = endpoint("public, max-age=600");
    const source = remoteJwks("https://jwks.test", fetchImpl, () => now);
    expect(await kids(source)).toEqual(["k1"]);
    now = 599_000;
    expect(await kids(source)).toEqual(["k1"]);
    expect(fetchImpl.calls).toBe(1);
    now = 600_000;
    expect(await kids(source)).toEqual(["k2"]);
    expect(fetchImpl.calls).toBe(2);
  });

  it("defaults to one hour without max-age", async () => {
    let now = 0;
    const { fetchImpl } = endpoint("no-transform");
    const source = remoteJwks("https://jwks.test", fetchImpl, () => now);
    await kids(source);
    now = 3_599_000;
    await kids(source);
    expect(fetchImpl.calls).toBe(1);
    now = 3_600_000;
    await kids(source);
    expect(fetchImpl.calls).toBe(2);
  });

  it("refreshes for an unknown kid at most once a minute", async () => {
    let now = 0;
    const { fetchImpl } = endpoint();
    const source = remoteJwks("https://jwks.test", fetchImpl, () => now);
    await kids(source);
    now = 59_999;
    expect(await kids(source, true)).toEqual(["k1"]);
    expect(fetchImpl.calls).toBe(1);
    now = 60_000;
    expect(await kids(source, true)).toEqual(["k2"]);
    expect(fetchImpl.calls).toBe(2);
  });

  it("keeps verifying with the last good set while the endpoint is down, and fails without one", async () => {
    let now = 0;
    const { fetchImpl, fail } = endpoint("max-age=60");
    const source = remoteJwks("https://jwks.test", fetchImpl, () => now);
    fail(true);
    await expect(source()).rejects.toThrow();
    fail(false);
    expect(await kids(source)).toEqual(["k1"]);
    fail(true);
    now = 120_000;
    expect(await kids(source)).toEqual(["k1"]);
    expect(fetchImpl.calls).toBe(3);
  });
});
