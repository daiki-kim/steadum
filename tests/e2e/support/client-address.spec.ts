import { expect, test } from "../fixtures";
import { uniqueClientAddress } from "./client-address";

/**
 * The guarantee tests/e2e/support/client-address.ts gives (FIX-31): each
 * address has its own sign-in budget on the E2E server. Never spends the
 * budget of 127.0.0.1, which the other tests share.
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
