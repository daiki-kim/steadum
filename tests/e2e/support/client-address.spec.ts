import { expect, test } from "../fixtures";
import { uniqueClientAddress } from "./client-address";

/**
 * The guarantee tests/e2e/support/client-address.ts and the fixtures give
 * (FIX-31): each test names its own client address, and each address has its
 * own sign-in budget on the E2E server.
 */
test("a client address that used up its refused sign-ins is answered 429, and another address still gets the refusal itself", async ({ request, baseURL }) => {
  const refusedFrom = async (address: string) =>
    (await request.post("/api/v1/auth/login", { headers: { origin: baseURL!, "x-forwarded-for": address }, data: { credential: "header.payload.signature" } })).status();
  const spent = uniqueClientAddress();
  const statuses: number[] = [];
  for (let i = 0; i < 10; i += 1) statuses.push(await refusedFrom(spent));
  expect(statuses).toEqual(Array(10).fill(403));
  expect(await refusedFrom(spent)).toBe(429);
  expect(await refusedFrom(uniqueClientAddress())).toBe(403);
});

test("by default a test's browser requests name an address of their own, not the 127.0.0.1 every test shares", async ({ page }) => {
  const sent: string[] = [];
  await page.route("**/api/v1/auth/login-nonce", async (route) => {
    sent.push((await route.request().allHeaders())["x-forwarded-for"] ?? "");
    await route.fallback();
  });
  await page.goto("/login");
  await expect.poll(() => sent.length).toBeGreaterThan(0);
  expect(sent[0]).toMatch(/^2001:db8::[0-9a-f]{4}(:[0-9a-f]{4}){3}$/);
});
