import type { Page } from "@playwright/test";
import postgres from "postgres";

import { adminUrl } from "../../support/test-database";
import { expect, test } from "../fixtures";
import { settledBox } from "../support/layout";
import { signIn } from "../support/login";

/**
 * The Google button of the withdrawal re-authentication (FIX-11) is shown whole.
 *
 * Google's script is replaced by a fake that builds what the real one builds
 * after its button frame has reported its size (client `renderButton` and the
 * button frame's resize command, accounts.google.com/gsi): a relatively
 * positioned wrapper holding a frame 20px wider than the pill and 44px high,
 * with -2px / -10px margins, around a pill exactly as wide as the `width` asked
 * for and 40px high (300×44 around 280×40 where the card has room). The frame's
 * box must lie inside the card, inside every ancestor that clips, inside the
 * viewport once scrolled to, and nothing on the page may cover any part of it.
 */

const GIS = "https://accounts.google.com/gsi/client";

let sql: postgres.Sql;

test.beforeAll(() => {
  const url = new URL(adminUrl());
  url.pathname = `/${process.env.E2E_DATABASE_NAME}`;
  sql = postgres(url.toString(), { max: 2, onnotice: () => {} });
});

test.afterAll(async () => {
  await sql.end();
});

async function fakeGoogleFrame(page: Page) {
  await page.route(GIS, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `window.google = { accounts: { id: {
        initialize(options) { window.__gisCallback = options.callback; },
        renderButton(host, options) {
          const wrapper = document.createElement("div");
          wrapper.style.position = "relative";
          const frame = document.createElement("div");
          frame.setAttribute("data-testid", "gis-frame");
          Object.assign(frame.style, { display: "block", position: "relative", top: "0", left: "0", width: options.width + 20 + "px", height: "44px", margin: "-2px -10px", padding: "2px 10px" });
          const pill = document.createElement("button");
          pill.type = "button";
          pill.textContent = "Fake Google";
          pill.onclick = () => window.__gisCallback({ credential: "header.payload.signature" });
          Object.assign(pill.style, { display: "block", width: options.width + "px", height: "40px", margin: "0", padding: "0", border: "0", borderRadius: "20px", boxSizing: "border-box" });
          frame.append(pill);
          wrapper.append(frame);
          host.append(wrapper);
        },
      } } };`,
    }),
  );
}

type Geometry = {
  frame: { x: number; y: number; width: number; height: number };
  viewport: { width: number; height: number };
  clippedBy: string[];
  outsideCard: boolean;
  covered: string[];
};

/** Where the frame is, which clipping ancestors cut it, and what is painted over it at its corners and centre. */
async function frameGeometry(page: Page): Promise<Geometry> {
  return page.getByTestId("gis-frame").evaluate((frame) => {
    const box = frame.getBoundingClientRect();
    const clippedBy: string[] = [];
    for (let e = frame.parentElement; e; e = e.parentElement) {
      const style = getComputedStyle(e);
      if (style.overflowX === "visible" && style.overflowY === "visible" && style.clipPath === "none" && style.contain.indexOf("paint") === -1) continue;
      const r = e.getBoundingClientRect();
      const inside = box.left >= r.left - 0.5 && box.right <= r.right + 0.5 && box.top >= r.top - 0.5 && box.bottom <= r.bottom + 0.5;
      if (!inside) clippedBy.push(`${e.tagName.toLowerCase()}.${e.className}`);
    }
    const card = frame.closest("[data-testid=account-deletion]")!.getBoundingClientRect();
    const outsideCard = box.left < card.left || box.right > card.right || box.top < card.top || box.bottom > card.bottom;
    const covered: string[] = [];
    const points: [number, number][] = [
      [box.left + 1, box.top + 1],
      [box.right - 1, box.top + 1],
      [box.left + 1, box.bottom - 1],
      [box.right - 1, box.bottom - 1],
      [box.left + box.width / 2, box.top + box.height / 2],
    ];
    for (const [x, y] of points) {
      const hit = document.elementFromPoint(x, y);
      if (!hit || !frame.contains(hit)) covered.push(`${Math.round(x)},${Math.round(y)}: ${hit ? hit.tagName.toLowerCase() + "." + hit.className : "nothing"}`);
    }
    return {
      frame: { x: box.x, y: box.y, width: box.width, height: box.height },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      clippedBy,
      outsideCard,
      covered,
    };
  });
}

for (const locale of ["ja", "en"] as const) {
  // 320-360: the row inside the card is narrower than Google's usual 280px (FIX-21).
  for (const width of [320, 344, 360, 390, 1280]) {
    test(`the whole Google button is visible in the re-authentication step (${locale}, ${width}px)`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      await fakeGoogleFrame(page);
      const me = await signIn(context);
      if (locale === "en") {
        await sql`UPDATE profiles SET locale = 'en' WHERE owner_id = ${me.userId}`;
        await context.addCookies([{ name: "steadum_locale", value: "en", url: process.env.E2E_BASE_URL! }]);
      }
      await page.goto("/settings");
      const card = page.getByRole("region", { name: locale === "ja" ? "退会" : "Delete account" });
      await card.getByRole("button", { name: locale === "ja" ? "退会の手続きを始める" : "Start account deletion" }).click();
      const group = card.getByRole("group", { name: locale === "ja" ? "Google で本人確認" : "Confirm with Google" });
      await expect(group).not.toHaveAttribute("aria-busy", "true");
      const pill = card.getByRole("button", { name: "Fake Google" });
      await expect(pill).toBeVisible();
      // Measured once the page's fonts are in: a late font swap moved the frame by a fraction of a pixel
      // after it had been scrolled to, past the viewport's bottom edge, under a loaded machine.
      await expect.poll(() => page.evaluate(() => document.fonts.status)).toBe("loaded");
      // Start from the frame half under the fold, as the click above sometimes left it (FIX-22). From there
      // Playwright's scrollIntoViewIfNeeded (Chromium's scroll-if-needed) only aligns the frame's nearest
      // edge with the viewport's: its page offset is fractional (….34px) and the scroll offset snaps to a
      // whole pixel, so the frame stayed 0.34px past the bottom (behind the bottom navigation on a phone).
      // Centred, the frame is in view whatever the scroll position before.
      await page.getByTestId("gis-frame").evaluate((frame) => {
        const box = frame.getBoundingClientRect();
        window.scrollBy(0, box.top + box.height / 2 - window.innerHeight);
      });
      await page.getByTestId("gis-frame").evaluate((frame) => frame.scrollIntoView({ block: "center", inline: "nearest" }));
      await settledBox(page.getByTestId("gis-frame"));

      // Google is asked for no more than the group's row: 280px where it has room, the row's width below that.
      const row = await group.evaluate((g) => g.clientWidth);
      const asked = Math.min(280, Math.floor(row));
      // The row measured above is the card's own (it does not grow to fit a wider button): 246px at 320, 270px at 344.
      expect(asked).toBe(({ 320: 246, 344: 270 } as Record<number, number>)[width] ?? 280);
      const geometry = await frameGeometry(page);
      expect(geometry.frame.width).toBe(asked + 20);
      expect(geometry.frame.height).toBe(44);
      expect(geometry.clippedBy).toEqual([]);
      expect(geometry.outsideCard).toBe(false);
      expect(geometry.covered).toEqual([]);
      expect(geometry.frame.x).toBeGreaterThanOrEqual(0);
      expect(geometry.frame.y).toBeGreaterThanOrEqual(0);
      expect(geometry.frame.x + geometry.frame.width).toBeLessThanOrEqual(geometry.viewport.width);
      expect(geometry.frame.y + geometry.frame.height).toBeLessThanOrEqual(geometry.viewport.height);

      // The button keeps Google's own width: the group does not stretch it to the card.
      const host = await group.evaluate((g) => (g.lastElementChild as HTMLElement).getBoundingClientRect().width);
      expect(host).toBe(asked);
      expect(await pill.evaluate((p) => p.getBoundingClientRect().width)).toBe(asked);
      // Nothing sticks out of the page (a 280px button on a 320px phone scrolled it sideways).
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      // The text under it starts below the frame (the frame's negative margins pull nothing over it).
      const below = await group.evaluate((g) => {
        let next = g.nextElementSibling as HTMLElement | null;
        while (next && next.getBoundingClientRect().height === 0) next = next.nextElementSibling as HTMLElement | null;
        return next ? next.getBoundingClientRect().top : Infinity;
      });
      expect(below).toBeGreaterThanOrEqual(geometry.frame.y + geometry.frame.height);
    });
  }
}

test("a Google sign-in that cannot be loaded leaves no empty button space", async ({ page, context }) => {
  await page.route(GIS, (route) => route.abort("internetdisconnected"));
  await signIn(context);
  await page.goto("/settings");
  const card = page.getByRole("region", { name: "退会" });
  await card.getByRole("button", { name: "退会の手続きを始める" }).click();
  await expect(card.getByText("Google ログインを読み込めませんでした(通信を確認して再試行してください)。")).toBeVisible();
  const box = await card.locator(".settings-delete__google").boundingBox();
  expect(box).toBeNull();
});

test("while Google's button is set up again after a refused attempt, the group says it is loading instead of an empty box", async ({ page, context }) => {
  await fakeGoogleFrame(page);
  await signIn(context);
  await page.goto("/settings");
  const card = page.getByRole("region", { name: "退会" });
  await card.getByRole("button", { name: "退会の手続きを始める" }).click();
  await expect(card.getByRole("button", { name: "Fake Google" })).toBeVisible();
  // The next nonce (for the button set up again) is held until the checks below are done.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/v1/auth/reauth-nonce", async (route) => {
    await held;
    await route.continue();
  });
  // The real reauth route refuses the fake credential (not a Google-signed token).
  await card.getByRole("button", { name: "Fake Google" }).click();
  await expect(card.getByText("本人確認できませんでした(ログイン中と同じアカウントを選んでください)。")).toBeVisible();
  const group = card.getByRole("group", { name: "Google で本人確認" });
  await expect(group.getByText("Google ログインを読み込み中")).toBeVisible();
  await expect(group).toHaveAttribute("aria-busy", "true");
  release();
  await expect(card.getByRole("button", { name: "Fake Google" })).toBeVisible();
  await expect(group.getByText("Google ログインを読み込み中")).toHaveCount(0);
});
