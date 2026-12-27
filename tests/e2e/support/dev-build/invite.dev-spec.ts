import { expect, test } from "../../fixtures";

/**
 * INV-2 in the development build, where React StrictMode runs the /invite
 * page's effect twice: the second run sees the fragment already cleared, and
 * must not send the browser to /login before the first run's hand-over has
 * set the invite cookie.
 */

const GIS = "https://accounts.google.com/gsi/client";

test("the invite hand-over of a StrictMode double effect posts the token once and keeps the cookie", async ({ page, context }) => {
  await page.route(GIS, (route) => route.fulfill({ contentType: "text/javascript", body: "" }));
  const token = "C".repeat(21) + "d".repeat(22);
  const posts: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/v1/auth/invite") posts.push(`${request.method()} ${request.postData()}`);
  });
  await page.goto(`/invite#${token}`);
  await expect(page).toHaveURL(/\/login$/);
  expect(posts).toEqual([`POST ${JSON.stringify({ token })}`]);
  // Development: no __Host- prefix and no Secure (plain http).
  expect((await context.cookies()).find((c) => c.name === "steadum_invite")).toMatchObject({ value: token, httpOnly: true, secure: false });
});
