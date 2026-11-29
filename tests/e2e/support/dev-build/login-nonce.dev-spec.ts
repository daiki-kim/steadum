import { expect, test } from "../../fixtures";

/**
 * SEC-6 in the development build, where React StrictMode runs the login
 * panel's effect twice, so two login-nonce requests can be in flight at once.
 * Both must find the login cookie that came with the page (src/proxy.ts), so
 * neither reply replaces it and whichever nonce Google is finally initialized
 * with is bound to the cookie the browser keeps.
 */

const GIS = "https://accounts.google.com/gsi/client";

test("the login nonces of a StrictMode double effect are all bound to the one login cookie the page set", async ({ page, context }) => {
  await page.route(GIS, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `window.google = { accounts: { id: {
        initialize(options) { (window.__gisInits ||= []).push(options.nonce); },
        renderButton(host) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = "Fake Google";
          host.replaceChildren(button);
        },
      } } };`,
    }),
  );
  const requests: Array<{ cookie: string | undefined; setCookie: string | undefined }> = [];
  page.on("response", async (response) => {
    if (!response.url().endsWith("/api/v1/auth/login-nonce")) return;
    requests.push({ cookie: await response.request().headerValue("cookie") ?? undefined, setCookie: (await response.allHeaders())["set-cookie"] });
  });
  const res = await page.goto("/login");
  const pageCookie = (await res!.allHeaders())["set-cookie"]!.match(/^steadum_login=([\w-]{43});/)![1]!;
  await expect(page.getByRole("button", { name: "Fake Google" })).toBeVisible();
  await page.waitForLoadState("networkidle");

  expect(requests.length).toBeGreaterThanOrEqual(1);
  for (const { cookie, setCookie } of requests) {
    expect(cookie).toContain(`steadum_login=${pageCookie}`);
    expect(setCookie).toMatch(new RegExp(`^steadum_login=${pageCookie};`));
  }
  expect((await context.cookies()).find((c) => c.name === "steadum_login")?.value).toBe(pageCookie);
  // Development: no __Host- prefix and no Secure (plain http).
  expect((await context.cookies()).find((c) => c.name === "steadum_login")).toMatchObject({ secure: false, httpOnly: true });
  expect(await page.evaluate(() => (window as unknown as { __gisInits?: string[] }).__gisInits?.length)).toBeGreaterThanOrEqual(1);
});
