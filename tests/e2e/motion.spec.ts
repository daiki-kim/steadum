import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { entryRow, logFood, ownerToday } from "./meals/support";
import { signIn } from "./support/login";

/**
 * DESIGN.md Layers and Motion (DESIGN-2, implemented by DESIGN-3) in a real browser: the translucent
 * chrome, bars and scrim with their solid fallbacks, the press states, the dialog and sheet motion,
 * list insert and remove, and prefers-reduced-motion (M7). The limits themselves are pinned on the
 * stylesheets in src/ui/style-contract.test.ts.
 */

type Locale = "ja" | "en";
const LOCALES: Locale[] = ["ja", "en"];
const mobile = { width: 390, height: 844 };
const desktop = { width: 1280, height: 800 };

async function useLocale(page: Page, locale: Locale) {
  if (locale === "ja") return;
  const headers = { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() };
  const profile = (await (await page.request.get("/api/v1/profile")).json()) as { version: number };
  const switched = await page.request.patch("/api/v1/profile", { data: { version: profile.version, locale }, headers });
  expect(switched.status()).toBe(200);
}

const style = (locator: Locator, property: string, pseudo?: string) =>
  locator.evaluate((el, [name, after]) => getComputedStyle(el, after || null).getPropertyValue(name), [property, pseudo ?? ""] as const);

/** The computed background and backdrop blur of a layer. */
async function layer(locator: Locator) {
  return { background: await style(locator, "background-color"), blur: await style(locator, "backdrop-filter") };
}

const CHROME = { background: "rgba(12, 14, 17, 0.85)", blur: "blur(16px)" };
const CHROME_SOLID = { background: "rgb(12, 14, 17)", blur: "none" };
const BAR = { background: "rgba(29, 32, 36, 0.9)", blur: "blur(12px)" };
const BAR_SOLID = { background: "rgb(29, 32, 36)", blur: "none" };

/** Chromium honours prefers-reduced-transparency; Playwright has no option for it, so it goes through CDP. */
async function reduceTransparency(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "reduce" }] });
}

/** The motion left on a dialog and its scrim: computed values and how many of their transitions still run. */
const dialogMotion = (dialog: Locator) =>
  dialog.evaluate((el) => ({
    transform: getComputedStyle(el).transform,
    opacity: getComputedStyle(el).opacity,
    scrim: getComputedStyle(el, "::backdrop").opacity,
    running: document.getAnimations().filter((animation) => (animation.effect as KeyframeEffect | null)?.target === el && animation.playState === "running").length,
  }));
const AT_REST = { transform: "none", opacity: "1", scrim: "1", running: 0 };

/**
 * Waits until an open dialog has come to rest: its body's data drawn (`content` shown, no loading status
 * left) and its entrance over, on the surface and the scrim. The 390px sheet slides in on transform with
 * its opacity at 1 all along, so an opacity check alone passes mid-slide; closed before its entrance has
 * moved, the sheet has nothing to leave from and starts no exit transition (FIX-36). A list that lands
 * after the close would also change the sheet's height mid-exit.
 */
async function untilAtRest(dialog: Locator, content?: Locator) {
  if (content) await expect(content).toBeVisible();
  await expect(dialog.locator(".ui-loading")).toHaveCount(0);
  await expect.poll(() => dialogMotion(dialog)).toEqual(AT_REST);
}

/** What a dialog looked like when its exit transition started, after its own close button was pressed. */
type ExitSample = { restingAtClose: boolean; exit: { property: string; open: boolean; connected: boolean; running: boolean; before: number; during: number; body: number } | null };

/**
 * Presses the open dialog's close button and reads the dialog when its own exit transition starts:
 * whether it is still in the page, closed, with a transition running, and as tall as before with its
 * body still there. Event-driven, so a slow machine cannot miss the exit; `exit` is null when none started.
 */
async function closeAndCatchExit(page: Page): Promise<ExitSample> {
  return page.evaluate(
    () =>
      new Promise<ExitSample>((resolve) => {
        const dialog = document.querySelector<HTMLDialogElement>("dialog[open]")!;
        const before = dialog.getBoundingClientRect().height;
        // At rest when the close is pressed (`untilAtRest`): no transition of its own or its scrim still running.
        const restingAtClose = !document.getAnimations().some((animation) => (animation.effect as KeyframeEffect | null)?.target === dialog && animation.playState === "running");
        dialog.addEventListener("transitionstart", (event) => {
          if (event.target !== dialog || !["transform", "opacity"].includes(event.propertyName)) return;
          resolve({
            restingAtClose,
            exit: {
            property: event.propertyName,
            open: dialog.open,
            connected: dialog.isConnected,
            running: dialog.getAnimations().some((animation) => animation.playState === "running"),
            before,
            during: dialog.getBoundingClientRect().height,
            body: dialog.querySelector(".ui-dialog__body")!.textContent!.trim().length,
            },
          });
        });
        setTimeout(() => resolve({ restingAtClose, exit: null }), 3000);
        dialog.querySelector<HTMLButtonElement>(".ui-dialog__header .ui-icon-button")!.click();
      }),
  );
}

function expectExitRan({ restingAtClose, exit }: ExitSample) {
  // Checked first: a dialog closed mid-entrance may start no exit at all, which is the test's fault, not the dialog's.
  expect(restingAtClose, "the dialog was at rest when it was closed").toBe(true);
  expect(exit, "an exit transition started").not.toBeNull();
  expect(exit!.connected).toBe(true);
  expect(exit!.open).toBe(false);
  expect(exit!.running).toBe(true);
  // The surface keeps its content and size while it leaves (no collapse mid-exit).
  expect(exit!.body).toBeGreaterThan(0);
  expect(Math.abs(exit!.during - exit!.before)).toBeLessThan(1);
}

test.describe("layers", () => {
  for (const locale of LOCALES) {
    test(`390px ${locale}: the top bar and bottom navigation are the chrome layer, solid under more contrast or reduced transparency`, async ({ page, context }) => {
      await page.setViewportSize(mobile);
      await signIn(context);
      await useLocale(page, locale);
      await page.goto("/settings");
      await expect(page.getByRole("heading", { level: 1, name: locale === "ja" ? "設定" : "Settings" })).toBeVisible();
      const header = page.locator(".ui-mobile-header");
      const nav = page.locator(".ui-bottom-nav");
      await expect(header).toBeVisible();
      await expect(nav).toBeVisible();
      expect(await layer(header)).toEqual(CHROME);
      expect(await layer(nav)).toEqual(CHROME);
      // The page title stays in the flow: nothing between it and the main region sticks.
      const pinned = await page.getByRole("heading", { level: 1 }).evaluate((el) => {
        const found: string[] = [];
        for (let node: Element | null = el; node && node.id !== "main"; node = node.parentElement) {
          const { position } = getComputedStyle(node);
          if (position === "sticky" || position === "fixed") found.push(node.className);
        }
        return found;
      });
      expect(pinned).toEqual([]);

      await page.emulateMedia({ contrast: "more" });
      expect(await layer(header)).toEqual(CHROME_SOLID);
      expect(await layer(nav)).toEqual(CHROME_SOLID);
      await page.emulateMedia({ contrast: "no-preference" });
      expect(await layer(nav)).toEqual(CHROME);
      await reduceTransparency(page);
      expect(await layer(header)).toEqual(CHROME_SOLID);
      expect(await layer(nav)).toEqual(CHROME_SOLID);
    });

    test(`1280px ${locale}: the sidebar stays opaque, with no blur`, async ({ page, context }) => {
      await page.setViewportSize(desktop);
      await signIn(context);
      await useLocale(page, locale);
      await page.goto("/settings");
      const sidebar = page.locator(".ui-sidebar");
      await expect(sidebar).toBeVisible();
      expect(await layer(sidebar)).toEqual(CHROME_SOLID);
    });
  }

  test("390px: the form's submit bar is the bar layer, solid under more contrast; at 1280px it has no layer", async ({ page, context }) => {
    await page.setViewportSize(mobile);
    await signIn(context);
    await page.goto("/progress/goals");
    const bar = page.getByTestId("goal-new").locator(".ui-submit-bar");
    await expect(bar).toBeVisible();
    expect(await layer(bar)).toEqual(BAR);
    await page.emulateMedia({ contrast: "more" });
    expect(await layer(bar)).toEqual(BAR_SOLID);
    await page.emulateMedia({ contrast: "no-preference" });
    await page.setViewportSize(desktop);
    expect(await layer(bar)).toEqual({ background: "rgba(0, 0, 0, 0)", blur: "none" });
  });
});

test.describe("press states", () => {
  test("a button shrinks to 0.98 with one fill step, a segment option and an area-nav item to 0.96, and all spring back on release", async ({ page }) => {
    await page.setViewportSize(mobile);
    await page.goto("/ui-fixtures");
    const primary = page.getByRole("button", { name: "主ボタン", exact: true });
    const fill = await style(primary, "background-color");
    await primary.hover();
    await page.mouse.down();
    await expect.poll(() => style(primary, "transform")).toBe("matrix(0.98, 0, 0, 0.98, 0, 0)");
    expect(await style(primary, "background-color")).not.toBe(fill);
    await page.mouse.up();
    await expect.poll(() => style(primary, "transform")).toBe("none");

    for (const small of [page.getByRole("radio", { name: "月" }), page.getByRole("link", { name: "エリアの項目" })]) {
      await small.hover();
      await page.mouse.down();
      await expect.poll(() => style(small, "transform")).toBe("matrix(0.96, 0, 0, 0.96, 0, 0)");
      // Released off the part, so the link does not navigate away.
      await page.mouse.move(1, 1);
      await page.mouse.up();
      await expect.poll(() => style(small, "transform")).toBe("none");
    }
  });

  test("a list row does not move; its surface steps up to the highest while pressed", async ({ page }) => {
    await page.goto("/ui-fixtures");
    const target = page.getByRole("link", { name: /行のリンク/ });
    const row = target.locator("xpath=..");
    await target.hover();
    await page.mouse.down();
    await expect.poll(() => style(row, "background-color")).toBe("rgb(35, 38, 42)");
    expect(await style(row, "transform")).toBe("none");
    expect(await style(target, "transform")).toBe("none");
    await page.mouse.up();
  });

  test("390px: only the bottom navigation item's icon shrinks; the label does not move", async ({ page, context }) => {
    await page.setViewportSize(mobile);
    await signIn(context);
    await page.goto("/settings");
    const link = page.locator(".ui-bottom-nav").getByRole("link", { name: "進捗" });
    await expect(link).toBeVisible();
    const icon = link.locator(".ui-nav__icon");
    await link.hover();
    await page.mouse.down();
    await expect.poll(() => style(icon, "transform")).toBe("matrix(0.9, 0, 0, 0.9, 0, 0)");
    expect(await style(link, "transform")).toBe("none");
    await page.mouse.up();
  });

  test("the page has no grey tap flash (M8)", async ({ page }) => {
    await page.goto("/ui-fixtures");
    expect(await style(page.locator("html"), "-webkit-tap-highlight-color")).toBe("rgba(0, 0, 0, 0)");
  });
});

test.describe("dialog and sheet", () => {
  for (const viewport of [mobile, desktop]) {
    test(`${viewport.width}px: opens over a 56% scrim with a 4px blur, with the ${viewport.width < 1024 ? "sheet" : "dialog"} timing, and comes to rest`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto("/ui-fixtures");
      await page.getByRole("button", { name: "ダイアログを開く" }).click();
      const dialog = page.getByRole("dialog", { name: "食品を追加" });
      await expect(dialog).toBeVisible();
      expect(await style(dialog, "background-color", "::backdrop")).toBe("rgba(6, 7, 9, 0.56)");
      expect(await style(dialog, "backdrop-filter", "::backdrop")).toBe("blur(4px)");
      // Opaque surface, no blur of its own.
      expect(await style(dialog, "background-color")).toBe("rgb(23, 26, 29)");
      expect(await style(dialog, "backdrop-filter")).toBe("none");
      expect((await style(dialog, "transition-duration")).split(", ")[0]).toBe(viewport.width < 1024 ? "0.22s" : "0.18s");
      await expect.poll(() => style(dialog, "transform")).toBe("none");
      await expect.poll(() => style(dialog, "opacity")).toBe("1");
      await expect.poll(() => style(dialog, "opacity", "::backdrop")).toBe("1");

      await page.emulateMedia({ contrast: "more" });
      expect(await style(dialog, "background-color", "::backdrop")).toBe("rgba(6, 7, 9, 0.72)");
      expect(await style(dialog, "backdrop-filter", "::backdrop")).toBe("none");
    });
  }

  test("opened again within 100ms of a close, it is open and at rest, not stuck mid-exit", async ({ page }) => {
    await page.setViewportSize(desktop);
    await page.goto("/ui-fixtures");
    const opener = page.getByRole("button", { name: "ダイアログを開く" });
    await opener.click();
    const dialog = page.getByRole("dialog", { name: "食品を追加" });
    await expect(dialog).toBeVisible();
    // Close and reopen in one task, so the exit (140ms) is surely still running.
    await page.evaluate(() => {
      const close = document.querySelector<HTMLButtonElement>("dialog .ui-icon-button")!;
      close.click();
      setTimeout(() => {
        [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "ダイアログを開く")!.click();
      }, 50);
    });
    await expect(page.getByTestId("plain-state")).toHaveText("開いている");
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate((el) => (el as HTMLDialogElement).open)).toBe(true);
    await page.waitForTimeout(300);
    expect(await style(dialog, "opacity")).toBe("1");
    expect(await style(dialog, "transform")).toBe("none");
    expect(await page.locator("dialog").count()).toBe(1);
  });

  test("closing runs the exit and then removes it", async ({ page }) => {
    await page.goto("/ui-fixtures");
    await page.getByRole("button", { name: "ダイアログを開く" }).click();
    const dialog = page.locator("dialog");
    await expect(dialog).toBeVisible();
    await untilAtRest(dialog);
    // The closed state transitions display and overlay discretely so the exit can be seen.
    expect(await style(dialog, "transition-behavior")).toContain("allow-discrete");
    expectExitRan(await closeAndCatchExit(page));
    await expect(dialog).toHaveCount(0);
  });
});

test.describe("list insert and remove", () => {
  test("only a row the user added enters; a removed row fades out and leaves; a reload marks none", async ({ page }) => {
    await page.goto("/ui-fixtures");
    const first = page.getByTestId("motion-row-1");
    await expect(first).toBeVisible();
    await expect(page.locator("[data-entered]")).toHaveCount(0);

    await page.getByRole("button", { name: "行を追加" }).click();
    const added = page.getByTestId("motion-row-3");
    await expect(added).toBeVisible();
    await expect(added).toHaveAttribute("data-entered", "");
    await expect(page.locator("[data-entered]")).toHaveCount(1);
    await expect.poll(() => style(added, "opacity")).toBe("1");
    await expect.poll(() => style(added, "transform")).toBe("none");

    await page.getByRole("button", { name: "行 1 を削除" }).click();
    await expect(first).toHaveAttribute("data-leaving", "");
    await expect(first).toHaveCount(0);
    await expect(page.getByTestId("motion-row-2")).toBeVisible();

    await page.reload();
    await expect(page.getByTestId("motion-row-1")).toBeVisible();
    await expect(page.locator("[data-entered]")).toHaveCount(0);
  });
});

/** Records, from now on, every meal entry row that mounts entered or turns leaving, and the opacity transitions they run. */
async function watchEntryMotion(page: Page) {
  await page.evaluate(() => {
    const seen = { entered: [] as string[], leaving: [] as string[], runs: [] as string[], notInert: [] as string[], hiddenFocus: [] as string[] };
    (window as unknown as { __motion: typeof seen }).__motion = seen;
    const note = (el: Element) => {
      const id = el.getAttribute("data-entry");
      if (!id) return;
      if (el.hasAttribute("data-entered") && !seen.entered.includes(id)) seen.entered.push(id);
      if (el.hasAttribute("data-leaving") && !seen.leaving.includes(id)) seen.leaving.push(id);
      if (el.hasAttribute("data-leaving") && !(el as HTMLElement).inert) seen.notInert.push(id);
    };
    // Focus never lands on a row that is fading out or invisible.
    document.addEventListener("focusin", (event) => {
      const row = (event.target as Element).closest?.("[data-entry]");
      if (row && (row.hasAttribute("data-leaving") || getComputedStyle(row).opacity === "0")) seen.hiddenFocus.push(row.getAttribute("data-entry")!);
    });
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes") note(record.target as Element);
        for (const node of record.addedNodes) if (node instanceof Element) [node, ...node.querySelectorAll("[data-entry]")].forEach(note);
      }
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-entered", "data-leaving"] });
    document.addEventListener("transitionrun", (event) => {
      const el = event.target as Element;
      const id = el.getAttribute?.("data-entry");
      if (id && event.propertyName === "opacity") seen.runs.push(`${el.hasAttribute("data-leaving") ? "leave" : "enter"}:${id}`);
    });
  });
}
type EntryMotion = { entered: string[]; leaving: string[]; runs: string[]; notInert: string[]; hiddenFocus: string[] };
const entryMotion = (page: Page) => page.evaluate(() => (window as unknown as { __motion: EntryMotion }).__motion);
/** Where focus is: the data-entry of the row holding it and whether that row is leaving or invisible. */
const focusedRow = (page: Page) =>
  page.evaluate(() => {
    const row = document.activeElement?.closest("[data-entry]");
    return row ? { entry: row.getAttribute("data-entry"), hidden: row.hasAttribute("data-leaving") || getComputedStyle(row).opacity === "0" } : null;
  });

test.describe("list insert and remove on a real list: meal entries", () => {
  for (const viewport of [mobile, desktop]) {
    test(`${viewport.width}px: a food logged in this tab enters, one deleted fades out and then leaves, and a re-read or reload marks none`, async ({ page, context }) => {
      await page.setViewportSize(viewport);
      await signIn(context);
      const today = await ownerToday(page);
      await page.goto(`/meals/${today}`);
      const rice = await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: "lunch", quantity: 150 });
      await page.reload();
      const riceRow = entryRow(page, "昼食", "ごはん(精白米)");
      await expect(riceRow).toBeVisible();
      await expect(page.locator("[data-entered], [data-leaving]")).toHaveCount(0);
      await watchEntryMotion(page);

      // Logged in this tab: the new row enters, and settles at full opacity in place.
      await page.getByRole("region", { name: "朝食", exact: true }).getByRole("button", { name: "朝食に追加" }).click();
      const dialog = page.getByRole("dialog", { name: "食品を追加" });
      await dialog.getByLabel("食品を検索").fill("サラダチキン");
      await dialog.getByRole("button", { name: "サラダチキン(プレーン)を選ぶ" }).click();
      await dialog.getByLabel("摂取量").fill("110");
      await dialog.getByRole("button", { name: "朝食に記録する" }).click();
      const chickenRow = entryRow(page, "朝食", "サラダチキン(プレーン)");
      await expect(chickenRow).toBeVisible();
      const chicken = (await chickenRow.getAttribute("data-entry"))!;
      await expect.poll(async () => (await entryMotion(page)).entered).toEqual([chicken]);
      await expect.poll(async () => (await entryMotion(page)).runs).toContain(`enter:${chicken}`);
      await expect.poll(() => style(chickenRow, "opacity")).toBe("1");
      await expect.poll(() => style(chickenRow, "transform")).toBe("none");

      // Another device logs a dinner; this tab's delete re-reads the day and shows it, with no entrance.
      await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: "dinner", quantity: 100 });
      await riceRow.getByRole("button", { name: "ごはん(精白米)を削除" }).click();
      await page.getByRole("dialog", { name: "「ごはん(精白米)」を削除しますか" }).getByRole("button", { name: "削除する" }).click();
      await expect.poll(async () => (await entryMotion(page)).leaving).toEqual([rice.id]);
      await expect.poll(async () => (await entryMotion(page)).runs).toContain(`leave:${rice.id}`);
      await expect(page.locator(`[data-entry="${rice.id}"]`)).toHaveCount(0);
      await expect(page.getByRole("region", { name: "昼食", exact: true })).toContainText("記録なし");
      await expect(entryRow(page, "夕食", "ごはん(精白米)")).toBeVisible();
      expect((await entryMotion(page)).entered).toEqual([chicken]);
      // The leaving row was inert while it faded, and focus never went into it.
      expect((await entryMotion(page)).notInert).toEqual([]);
      expect((await entryMotion(page)).hiddenFocus).toEqual([]);
      expect((await focusedRow(page))?.hidden ?? false).toBe(false);

      await page.reload();
      await expect(chickenRow).toBeVisible();
      await expect(page.locator("[data-entered], [data-leaving]")).toHaveCount(0);
    });
  }
});

test.describe("list remove when the re-read after the delete fails", () => {
  for (const viewport of [mobile, desktop]) {
    test(`${viewport.width}px: the deleted row stays shown, never an invisible row, and focus never lands on a hidden one`, async ({ page, context }) => {
      await page.setViewportSize(viewport);
      await signIn(context);
      const today = await ownerToday(page);
      await page.goto(`/meals/${today}`);
      const rice = await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: "lunch", quantity: 150 });
      await page.reload();
      const riceRow = entryRow(page, "昼食", "ごはん(精白米)");
      await expect(riceRow).toBeVisible();
      await watchEntryMotion(page);

      // The delete reaches the server; every re-read of the day after it fails.
      await page.route(`**/api/v1/food-days/${today}`, (route) =>
        route.request().method() === "GET" ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "internal", message: "Down." } }) }) : route.continue(),
      );
      const reread = page.waitForResponse((response) => response.url().endsWith(`/api/v1/food-days/${today}`) && response.status() === 500);
      await riceRow.getByRole("button", { name: "ごはん(精白米)を削除" }).click();
      await page.getByRole("dialog", { name: "「ごはん(精白米)」を削除しますか" }).getByRole("button", { name: "削除する" }).click();
      await reread;
      await expect(page.locator("dialog")).toHaveCount(0);

      // The list still holds it: it is shown as it is, not faded and not inert, and stays so.
      await page.waitForTimeout(500);
      await expect(riceRow).toBeVisible();
      expect(await style(riceRow, "opacity")).toBe("1");
      await expect(riceRow).not.toHaveAttribute("data-leaving");
      await expect(riceRow).not.toHaveAttribute("inert");
      expect((await entryMotion(page)).leaving).toEqual([]);
      expect((await entryMotion(page)).hiddenFocus).toEqual([]);
      expect((await focusedRow(page))?.hidden ?? false).toBe(false);
      for (let step = 0; step < 6; step += 1) {
        await page.keyboard.press("Tab");
        expect((await focusedRow(page))?.hidden ?? false).toBe(false);
      }

      // Once the server answers again, a reload shows the day without it.
      await page.unroute(`**/api/v1/food-days/${today}`);
      await page.reload();
      await expect(page.locator(`[data-entry="${rice.id}"]`)).toHaveCount(0);
    });
  }
});

test.describe("prefers-reduced-motion (M7)", () => {
  test.use({ reducedMotion: "reduce" });

  test("turns every transition off, the scrim's included, and a removed row leaves at once", async ({ page }) => {
    await page.goto("/ui-fixtures");
    const primary = page.getByRole("button", { name: "主ボタン", exact: true });
    expect(await style(primary, "transition-duration")).toBe("0s");
    await page.getByRole("button", { name: "ダイアログを開く" }).click();
    const dialog = page.getByRole("dialog", { name: "食品を追加" });
    await expect(dialog).toBeVisible();
    expect(await style(dialog, "transition-duration")).toBe("0s");
    expect(await style(dialog, "transition-duration", "::backdrop")).toBe("0s");
    expect(await style(dialog, "opacity")).toBe("1");
    await dialog.getByRole("button", { name: "閉じる" }).click();
    await expect(page.locator("dialog")).toHaveCount(0);

    await page.getByRole("button", { name: "行 1 を削除" }).click();
    await expect(page.getByTestId("motion-row-1")).toHaveCount(0);
  });
});

test.describe("dialog exit on the real screens", () => {
  for (const viewport of [mobile, desktop]) {
    test(`${viewport.width}px: the Meals add-food dialog, unmounted by its screen, still runs its exit, then leaves`, async ({ page, context }) => {
      await page.setViewportSize(viewport);
      await signIn(context);
      await page.goto("/meals");
      await page.getByRole("button", { name: "朝食に追加", exact: true }).first().click();
      const dialog = page.getByRole("dialog", { name: "食品を追加" });
      await expect(dialog).toBeVisible();
      // Any food of the unsearched list marks the list as loaded (which foods come first is the catalog's, FOOD-11).
      await untilAtRest(dialog, dialog.getByRole("button", { name: /を選ぶ$/ }).first());
      expectExitRan(await closeAndCatchExit(page));
      await expect(page.locator("dialog")).toHaveCount(0);
    });
  }

  test("390px: the meal entry correction sheet keeps its form while it slides out", async ({ page, context }) => {
    await page.setViewportSize(mobile);
    await signIn(context);
    await page.goto("/meals");
    const today = await ownerToday(page);
    await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: "lunch", quantity: 150 });
    await page.reload();
    const row = entryRow(page, "昼食", "ごはん(精白米)");
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "ごはん(精白米)を訂正" }).click();
    const dialog = page.getByRole("dialog", { name: "記録を訂正" });
    await untilAtRest(dialog, dialog.getByLabel("摂取量"));
    expectExitRan(await closeAndCatchExit(page));
    await expect(page.locator("dialog")).toHaveCount(0);
  });
});


/** What the open dialog's height did from its close until it left the page, sampled on every frame. */
type ExitHeights = { restingAtClose: boolean; before: number; heights: number[]; bodyChangedMidExit: boolean; samplesAfterChange: number; left: boolean };

/**
 * Presses the open dialog's close button and samples its height on every frame of its exit (while it is still
 * drawn), until it leaves the page; `release` runs right after the press (the delayed list then lands mid-exit). `bodyChangedMidExit` says the
 * body's own content changed while the closed dialog was still drawn (not yet display: none), and `samplesAfterChange` how many
 * frames were measured after that change, so a constant height is not vacuous. Heights are layout heights (offsetHeight),
 * which the exit's translate does not change.
 */
async function closeAndSampleHeights(page: Page): Promise<ExitHeights> {
  return page.evaluate(
    () =>
      new Promise<ExitHeights>((resolve) => {
        const dialog = document.querySelector<HTMLDialogElement>("dialog[open]")!;
        const body = dialog.querySelector(".ui-dialog__body")!;
        const before = dialog.offsetHeight;
        const restingAtClose = !document.getAnimations().some((animation) => (animation.effect as KeyframeEffect | null)?.target === dialog && animation.playState === "running");
        const heights: number[] = [];
        const drawn = () => getComputedStyle(dialog).display !== "none";
        // The number of heights sampled when the body first changed mid-exit; null until it does.
        let changedAt: number | null = null;
        const observer = new MutationObserver(() => {
          // Once the exit has run the dialog is display: none: a change then is not mid-exit.
          if (changedAt === null && dialog.isConnected && !dialog.open && drawn()) changedAt = heights.length;
        });
        observer.observe(body, { subtree: true, childList: true, characterData: true });
        const started = performance.now();
        const sample = () => {
          if (!dialog.isConnected || performance.now() - started > 3000) {
            observer.disconnect();
            resolve({ restingAtClose, before, heights, bodyChangedMidExit: changedAt !== null, samplesAfterChange: changedAt === null ? 0 : heights.length - changedAt, left: !dialog.isConnected });
            return;
          }
          // Once its exit has run, the closed dialog is display: none (a 0 box) until it is removed: not part of the exit.
          if (drawn()) heights.push(dialog.offsetHeight);
          requestAnimationFrame(sample);
        };
        dialog.querySelector<HTMLButtonElement>(".ui-dialog__header .ui-icon-button")!.click();
        void (window as unknown as { __releaseFoods: () => Promise<void> }).__releaseFoods();
        sample();
      }),
  );
}

test.describe("dialog exit while its body is still loading (FIX-40)", () => {
  for (const locale of LOCALES) {
    for (const viewport of [mobile, desktop]) {
      test(`${viewport.width}px ${locale}: the add-food ${viewport.width < 1024 ? "sheet" : "dialog"} keeps its height while it leaves, though its list lands mid-exit`, async ({ page, context }) => {
        await page.setViewportSize(viewport);
        await signIn(context);
        await useLocale(page, locale);
        // The food list is held until the close is pressed, then lands within the 140ms exit.
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        await page.exposeFunction("__releaseFoods", () => release());
        await page.route((url) => url.pathname === "/api/v1/foods", async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          const response = await route.fetch();
          await gate;
          await route.fulfill({ response });
        });
        await page.goto("/meals");
        await page.getByRole("button", { name: locale === "ja" ? "朝食に追加" : "Add to Breakfast", exact: true }).first().click();
        const dialog = page.locator("dialog[open]");
        await expect(dialog).toBeVisible();
        // Still loading, and the entrance over (closed mid-entrance, the sheet would start no exit).
        await expect(dialog.locator(".ui-loading")).toBeVisible();
        await expect.poll(() => dialogMotion(dialog)).toEqual(AT_REST);

        const sample = await closeAndSampleHeights(page);
        expect(sample.restingAtClose, "the dialog was at rest when it was closed").toBe(true);
        expect(sample.left, "the dialog left the page after its exit").toBe(true);
        expect(sample.bodyChangedMidExit, "the list landed while the closed dialog was still drawn").toBe(true);
        expect(sample.samplesAfterChange, "the height was measured on a frame after the list landed").toBeGreaterThanOrEqual(1);
        expect(sample.heights.length).toBeGreaterThan(1);
        const tallest = Math.max(...sample.heights);
        const shortest = Math.min(...sample.heights);
        expect({ before: sample.before, shortest, tallest }, "the height on every frame of the exit").toEqual({ before: sample.before, shortest: expect.closeTo(sample.before, 0), tallest: expect.closeTo(sample.before, 0) });
        await expect(page.locator("dialog")).toHaveCount(0);
      });
    }
  }
});


/**
 * DESIGN.md Motion > Moments (MOTION-2) on /ui-fixtures: Reveal, Stepper, the shared grid's cascade and the Pulse
 * line, at rest on the first render and played by 「瞬間を再生」 (each part mounted again asked to play). Timings are
 * read from the browser's own animations (delay + duration), so a slower token or a longer stagger fails here.
 */
type Timing = { part: string; delay: number; duration: number; end: number; name: string };

/** Every animation whose target sits inside the Moments fixture, with its timing in ms. */
const momentAnimations = (page: Page) =>
  page.evaluate(() => {
    const root = document.querySelector('[data-testid="moments"]')!;
    return document
      .getAnimations()
      .filter((animation) => {
        const target = (animation.effect as KeyframeEffect | null)?.target;
        return target instanceof Element && root.contains(target);
      })
      .map((animation) => {
        const target = (animation.effect as KeyframeEffect).target as Element;
        const timing = animation.effect!.getComputedTiming();
        const part = target.closest(".ui-grid")
          ? "grid"
          : target.closest(".ui-pulse")
            ? target.closest('[data-testid="moments-pulse"]')
              ? "pulse"
              : "map-pulse"
            : target.closest(".ui-stepper__segment")
              ? "stepper"
              : "reveal";
        return {
          part,
          name: (animation as CSSAnimation).animationName ?? "",
          delay: Number(timing.delay ?? 0),
          duration: Number(timing.duration ?? 0),
          end: Number(timing.endTime ?? 0),
        };
      });
  });

const byPart = (timings: Timing[], part: string) => timings.filter((timing) => timing.part === part);

test.describe("Moments parts (MOTION-2)", () => {
  for (const viewport of [mobile, desktop]) {
    test(`${viewport.width}px: nothing plays on the first render; played, every part ends within its limit`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto("/ui-fixtures");
      const grid = page.getByTestId("moments-grid");
      await expect(grid).toBeVisible();
      // No part animates on its first render without play.
      expect(await momentAnimations(page)).toEqual([]);

      await page.getByRole("button", { name: "瞬間を再生" }).click();
      await expect(page.locator(".ui-grid--cascade")).toHaveCount(1);
      const timings = await momentAnimations(page);

      // The cascade: one fade per square over --motion-base, column c of n waiting c × 460 / (n − 1); the last ends at 640ms.
      const columns = await grid.locator(".ui-grid__row").first().locator(".ui-grid__cell").count();
      const squares = await grid.locator(".ui-grid__mark").count();
      const cascade = byPart(timings, "grid");
      expect(cascade).toHaveLength(squares);
      expect(new Set(cascade.map((timing) => timing.duration))).toEqual(new Set([180]));
      expect(Math.max(...cascade.map((timing) => timing.end))).toBeCloseTo(640, 3);
      expect(Math.max(...cascade.map((timing) => timing.end))).toBeLessThanOrEqual(640);
      expect(new Set(cascade.map((timing) => Math.round(timing.delay * 1000) / 1000)).size).toBe(columns);
      expect(Math.min(...cascade.map((timing) => timing.delay))).toBe(0);

      // The line under the map draws over --motion-draw from 160ms, so the moment ends by 800ms; the fixed line from 0.
      expect(byPart(timings, "map-pulse").map(({ delay, duration }) => [delay, duration])).toEqual([[160, 640]]);
      expect(byPart(timings, "pulse").map(({ delay, duration }) => [delay, duration])).toEqual([[0, 640]]);
      expect(Math.max(...timings.map((timing) => timing.end))).toBeLessThanOrEqual(800);

      // The stepper fills the current segment only, over --motion-fill.
      expect(byPart(timings, "stepper").map(({ name, delay, duration }) => [name, delay, duration])).toEqual([["ui-stepper-fill", 0, 480]]);
      // Reveal: 5 children over --motion-reveal, 40ms apart, the stagger stopping at the 4th.
      expect(byPart(timings, "reveal").map(({ delay, duration }) => [delay, duration])).toEqual([
        [0, 320],
        [40, 320],
        [80, 320],
        [120, 320],
        [120, 320],
      ]);
      // Settled: every part at rest in its final state.
      await page.waitForTimeout(900);
      const rest = await page.evaluate(() => ({
        dash: getComputedStyle(document.querySelector('[data-testid="moments-pulse"] .ui-pulse path')!).strokeDashoffset,
        fill: getComputedStyle(document.querySelector('.ui-stepper__segment[data-state="current"] > .ui-stepper__fill')!).transform,
        reveal: [...document.querySelectorAll('[data-testid="moments-reveal"] > *')].map((el) => [getComputedStyle(el).opacity, getComputedStyle(el).transform]),
      }));
      expect(rest.dash).toMatch(/^0(px)?$/);
      expect(["none", "matrix(1, 0, 0, 1, 0, 0)"]).toContain(rest.fill);
      for (const [opacity, transform] of rest.reveal) {
        expect(opacity).toBe("1");
        expect(["none", "matrix(1, 0, 0, 1, 0, 0)"]).toContain(transform);
      }
    });

    test(`${viewport.width}px: the map fills its container with whole weeks, today last and ringed, the line's peak over today`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto("/ui-fixtures");
      const grid = page.getByTestId("moments-grid");
      await expect(grid).toBeVisible();
      const measured = await grid.evaluate((el) => {
        const box = el.parentElement!.getBoundingClientRect();
        const gridBox = el.getBoundingClientRect();
        const today = el.querySelector<HTMLElement>(".ui-grid__mark[data-today]")!;
        const todayBox = today.getBoundingClientRect();
        const row = today.closest(".ui-grid__row")!;
        const svg = el.parentElement!.querySelector("svg.ui-pulse")!;
        const peak = Number(/L([\d.]+) 2/.exec(svg.querySelector("path")!.getAttribute("d")!)![1]);
        return {
          container: box.width,
          grid: gridBox.width,
          weeks: row.children.length,
          todayIsLast: row.lastElementChild!.contains(today),
          todayDate: today.dataset.date,
          todayCentre: todayBox.left + todayBox.width / 2,
          svgWidth: svg.getBoundingClientRect().width,
          peakX: svg.getBoundingClientRect().left + peak,
          ring: getComputedStyle(today).boxShadow,
          ringColour: getComputedStyle(today).color,
        };
      });
      // weeks = clamp(floor((width + 3) / 14), 4, 53): the most whole weeks that fit.
      expect(measured.weeks).toBe(Math.min(53, Math.max(4, Math.floor((measured.container + 3) / 14))));
      expect(measured.grid).toBeLessThanOrEqual(measured.container);
      expect(measured.grid).toBe(measured.weeks * 14 - 3);
      expect(measured.todayIsLast).toBe(true);
      expect(measured.todayDate).toBe("2026-06-18");
      expect(Math.abs(measured.svgWidth - measured.grid)).toBeLessThanOrEqual(1);
      expect(Math.abs(measured.peakX - measured.todayCentre)).toBeLessThanOrEqual(1);
      // The inset 1px ring in the area accent (green here).
      expect(measured.ring).toBe("rgb(95, 184, 141) 0px 0px 0px 1px inset");
    });

    test(`${viewport.width}px: today's ring and the Pulse line take each map's tone; on a filled square the ring is the page colour`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto("/ui-fixtures");
      const GREEN = "rgb(95, 184, 141)";
      const SKY = "rgb(122, 179, 224)";
      const BG = "rgb(12, 14, 17)";
      const maps = { "moments-grid": GREEN, "moments-grid-meal-area": SKY, "moments-grid-meal-tone": SKY } as const;
      const read = (id: string) =>
        page.getByTestId(id).evaluate((grid) => {
          const today = grid.querySelector<HTMLElement>(".ui-grid__mark[data-today]")!;
          return {
            level: today.dataset.level,
            ring: getComputedStyle(today).boxShadow,
            fill: getComputedStyle(today).backgroundColor,
            stroke: getComputedStyle(grid.parentElement!.querySelector(".ui-pulse path")!).stroke,
          };
        });
      for (const [id, tone] of Object.entries(maps)) {
        await expect(page.getByTestId(id)).toBeVisible();
        const empty = await read(id);
        expect(empty.level, id).toBe("0");
        expect(empty.ring, id).toBe(`${tone} 0px 0px 0px 1px inset`);
        expect(empty.stroke, id).toBe(tone);
      }
      // The fixed line outside a map: the area accent (green here).
      expect(await page.getByTestId("moments-pulse").locator("path").evaluate((el) => getComputedStyle(el).stroke)).toBe(GREEN);
      // Filled at every level, the ring is the page colour, never the fill's own tone (level 3 is the tone itself).
      for (const level of ["1", "2", "3", "4"]) {
        await page.getByRole("button", { name: "今日を記録" }).click();
        for (const [id, tone] of Object.entries(maps)) {
          await expect(page.getByTestId(id).locator(".ui-grid__mark[data-today]")).toHaveAttribute("data-level", level);
          // The edge keeps the level's fill (the square keeps its size); the page-colour line runs one pixel inside.
          // Polled: the fill fades to its new level (the user's own press), the ring's edge follows it at rest.
          await expect
            .poll(async () => {
              const filled = await read(id);
              return filled.ring === `${filled.fill} 0px 0px 0px 1px inset, ${BG} 0px 0px 0px 2px inset` ? "edge in the fill, line inside" : filled.ring;
            }, `${id} level ${level}`)
            .toBe("edge in the fill, line inside");
          if (level === "3") await expect.poll(async () => (await read(id)).fill, `${id} level 3 is the tone`).toBe(tone);
        }
      }
    });

    // GAP-19: this map is fed only by local state (the fixture's press), so every change since mount is the user's own
    // (the grid's default); the server-read maps fade only after the user's own save (tests/e2e/heatmap/today-change.spec.ts).
    // The title stays as spec-coverage cites it.
    test(`${viewport.width}px: today's square fades to its new level only after a change since mount`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto("/ui-fixtures");
      const today = page.getByTestId("moments-grid").locator(".ui-grid__mark[data-today]");
      await expect(today).toHaveAttribute("data-level", "0");
      await expect(today).not.toHaveAttribute("data-changed");
      expect(await style(today, "transition-duration")).toBe("0s");
      await page.getByRole("button", { name: "今日を記録" }).click();
      await expect(today).toHaveAttribute("data-level", "1");
      await expect(today).toHaveAttribute("data-changed", "");
      expect(await style(today, "transition-property")).toBe("background-color");
      expect(await style(today, "transition-duration")).toBe("0.18s");
      // The other squares never transition.
      expect(await page.getByTestId("moments-grid").locator(".ui-grid__mark[data-changed]").count()).toBe(1);
    });
  }
});

test.describe("fit-to-width maps keep their height from the server markup (MOTION-2)", () => {
  for (const viewport of [mobile, desktop]) {
    test(`${viewport.width}px: the map and its line take the same height before and after they measure`, async ({ browser }) => {
      const heights = async (javaScriptEnabled: boolean) => {
        const context = await browser.newContext({ viewport, javaScriptEnabled, baseURL: process.env.E2E_BASE_URL });
        const page = await context.newPage();
        await page.goto("/ui-fixtures");
        if (javaScriptEnabled) await expect(page.getByTestId("moments-grid")).toBeVisible();
        else await expect(page.locator(".ui-grid-fit")).toHaveCount(3);
        const measured = await page.locator(".ui-grid-fit").evaluateAll((boxes) =>
          boxes.map((box) => ({ height: box.getBoundingClientRect().height, drawn: box.children.length })),
        );
        await context.close();
        return measured;
      };
      const server = await heights(false);
      const measured = await heights(true);
      // Server markup: an empty box (nothing measured yet), already 7 × 11px squares + 6 × 3px gaps + the line's row.
      expect(server.map(({ drawn }) => drawn)).toEqual([0, 0, 0]);
      expect(server.map(({ height }) => height)).toEqual([117, 117, 117]);
      expect(measured.map(({ drawn }) => drawn)).toEqual([2, 2, 2]);
      expect(measured.map(({ height }) => height)).toEqual(server.map(({ height }) => height));
    });
  }
});

test.describe("Moments parts under reduced motion (MOTION-2, M7)", () => {
  test.use({ reducedMotion: "reduce" });

  for (const viewport of [mobile, desktop]) {
    test(`${viewport.width}px: played, nothing animates and every part shows its final state`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto("/ui-fixtures");
      await expect(page.getByTestId("moments-grid")).toBeVisible();
      expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
      await page.getByRole("button", { name: "瞬間を再生" }).click();
      await page.getByRole("button", { name: "今日を記録" }).click();
      await expect(page.getByTestId("moments-grid").locator(".ui-grid__mark[data-today]")).toHaveAttribute("data-level", "1");
      expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
      const state = await page.evaluate(() => ({
        played: document.querySelectorAll('[data-testid="moments"] [data-play], [data-testid="moments"] .ui-grid--cascade, [data-testid="moments"] [data-changed]').length,
        dash: [...document.querySelectorAll('[data-testid="moments"] .ui-pulse path')].map((path) => getComputedStyle(path).strokeDashoffset),
      }));
      expect(state.played).toBe(0);
      for (const dash of state.dash) expect(dash).toMatch(/^0(px)?$/);
    });
  }
});
