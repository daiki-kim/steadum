import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { addDays, insertTargetSet, logFood, ownerToday } from "../meals/support";
import { signIn } from "../support/login";

/**
 * SEC-4: every HTML page is served with an enforced, nonce-based
 * Content-Security-Policy, and the main screens run under it without a single
 * violation. Google's script is replaced by a fake served from its real URL
 * (https://accounts.google.com/gsi/client), so the fake goes through the same
 * policy as the real one.
 */

const GIS = "https://accounts.google.com/gsi/client";

async function fakeGoogle(page: Page) {
  await page.route(GIS, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `window.google = { accounts: { id: {
        initialize(options) { window.__gisCallback = options.callback; },
        renderButton(host) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = "Fake Google";
          button.onclick = () => window.__gisCallback({ credential: "header.payload.signature" });
          host.replaceChildren(button);
        },
      } } };`,
    }),
  );
}

type Violation = { directive: string; blocked: string };

/** Records every CSP violation the page reports, as events and as console errors. */
async function watchViolations(page: Page) {
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (/Content Security Policy/i.test(message.text())) consoleErrors.push(message.text());
  });
  await page.addInitScript(() => {
    const list: Array<{ directive: string; blocked: string }> = [];
    (window as unknown as { __cspViolations: typeof list }).__cspViolations = list;
    document.addEventListener("securitypolicyviolation", (event) => list.push({ directive: event.effectiveDirective, blocked: event.blockedURI }));
  });
  return {
    consoleErrors,
    events: () => page.evaluate(() => (window as unknown as { __cspViolations: Violation[] }).__cspViolations),
  };
}

function directivesOf(policy: string): Map<string, string[]> {
  return new Map(policy.split(";").map((d) => d.trim().split(/\s+/)).map(([name, ...values]) => [name!, values]));
}

test.describe("Content-Security-Policy", () => {
  test("HTML responses carry the enforced policy, with a nonce that changes per request and is on Next's scripts", async ({ page, context }) => {
    await fakeGoogle(page);
    const nonces = new Set<string>();
    for (const path of ["/login", "/ui-fixtures", "/no-such-page"]) {
      const res = await page.goto(path);
      expect(res!.headers()["content-type"]).toContain("text/html");
      const policy = res!.headers()["content-security-policy"];
      expect(policy, path).toBeTruthy();
      expect(res!.headers()["content-security-policy-report-only"]).toBeUndefined();
      const d = directivesOf(policy!);
      for (const [name, value] of [["object-src", "'none'"], ["base-uri", "'none'"], ["frame-ancestors", "'none'"], ["form-action", "'self'"]] as const) {
        expect(d.get(name), `${path} ${name}`).toEqual([value]);
      }
      const nonce = d.get("script-src")!.find((v) => v.startsWith("'nonce-"))!.slice("'nonce-".length, -1);
      expect(nonce).toBeTruthy();
      nonces.add(nonce);
      // Next.js put this request's nonce on its own scripts (browsers hide the attribute value from the DOM, but not the property).
      // The GIS script is inserted by the app's code and allowed by 'strict-dynamic', without a nonce.
      const scriptNonces = await page
        .locator("script")
        .evaluateAll((scripts, gis) => scripts.filter((s) => (s as HTMLScriptElement).src !== gis).map((s) => (s as HTMLScriptElement).nonce), GIS);
      expect(scriptNonces.length).toBeGreaterThan(0);
      expect(scriptNonces.every((n) => n === nonce), path).toBe(true);
    }
    expect(nonces.size).toBe(3);

    await signIn(context);
    const today = await page.goto("/today");
    expect(today!.headers()["content-security-policy"]).toContain("'strict-dynamic'");
  });

  test("the sign-in screen runs without violations, and Google's (fake) button loads and signs in through the policy", async ({ page }) => {
    await fakeGoogle(page);
    const violations = await watchViolations(page);
    await page.goto("/login");
    await page.getByRole("button", { name: "Fake Google" }).click();
    // The fake token is refused: the coming-soon view (INV-0).
    await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toHaveText("Steadum はまもなく公開です");
    expect(await violations.events()).toEqual([]);
    expect(violations.consoleErrors).toEqual([]);
  });

  for (const path of ["/today", "/workouts", "/meals", "/progress", "/settings", "/settings/locale", "/settings/metabolism", "/settings/guide", "/settings/account", "/settings/export", "/settings/delete-account", "/admin/invites", "/admin/allowlist"]) {
    test(`${path} runs without violations`, async ({ page, context }) => {
      await fakeGoogle(page);
      await signIn(context);
      const violations = await watchViolations(page);
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await page.waitForLoadState("networkidle");
      expect(await violations.events()).toEqual([]);
      expect(violations.consoleErrors).toEqual([]);
    });
  }

  test("React's style attributes (the nutrition bars) apply without violations", async ({ page, context }) => {
    await fakeGoogle(page);
    const me = await signIn(context);
    const today = await ownerToday(page);
    await insertTargetSet(me.userId, addDays(today, -3), { calories: 1800, proteinG: 120, fatG: 50, carbG: 200 });
    await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: "lunch", quantity: 150 });
    const violations = await watchViolations(page);
    await page.goto("/meals");
    const fill = page.locator(".ml-bar__fill").first();
    await expect(fill).toBeVisible();
    expect(await fill.getAttribute("style")).toMatch(/width: ?[1-9]/);
    expect(await fill.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(0);
    expect(await violations.events()).toEqual([]);
    expect(violations.consoleErrors).toEqual([]);
  });

  test("the re-authentication before withdrawal loads Google's (fake) button without violations", async ({ page, context }) => {
    await fakeGoogle(page);
    await signIn(context);
    const violations = await watchViolations(page);
    await page.goto("/settings/delete-account");
    const card = page.getByTestId("account-deletion");
    await card.getByRole("button", { name: "退会の手続きを始める" }).click();
    await expect(card.getByRole("button", { name: "Fake Google" })).toBeVisible();
    expect(await violations.events()).toEqual([]);
    expect(violations.consoleErrors).toEqual([]);
  });

  test("the policy is enforced: injected inline script and <style> do not apply and an outside image is not fetched, all reported; style attributes still apply", async ({ page }) => {
    await fakeGoogle(page);
    const violations = await watchViolations(page);
    let outsideRequested = false;
    await page.route("https://example.com/**", (route) => {
      outsideRequested = true;
      return route.fulfill({ status: 200, contentType: "image/gif", body: "" });
    });
    // An attacker's markup in the HTML, without the nonce.
    await page.route("**/login", async (route) => {
      const res = await route.fetch();
      const body = (await res.text()).replace(
        "</body>",
        '<script>window.__injected = true</script><style>#csp-probe { color: rgb(1, 2, 3) }</style><div id="csp-probe" style="width: 37px">probe</div></body>',
      );
      await route.fulfill({ response: res, body });
    });
    await page.goto("/login");
    await expect(page.getByRole("button", { name: "Fake Google" })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __injected?: boolean }).__injected)).toBeUndefined();
    const probe = page.locator("#csp-probe");
    expect(await probe.evaluate((el) => getComputedStyle(el).color)).not.toBe("rgb(1, 2, 3)");
    expect(await probe.evaluate((el) => getComputedStyle(el).width)).toBe("37px");

    await page.evaluate(() => {
      const img = document.createElement("img");
      img.src = "https://example.com/pixel.gif";
      document.body.append(img);
    });
    await expect.poll(async () => (await violations.events()).map((v) => v.directive).sort()).toEqual(["img-src", "script-src-elem", "style-src-elem"]);
    expect(outsideRequested).toBe(false);
    expect(violations.consoleErrors.length).toBeGreaterThanOrEqual(3);
  });
});
