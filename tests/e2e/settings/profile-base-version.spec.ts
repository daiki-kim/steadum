import { randomUUID } from "node:crypto";

import type { BrowserContext, Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * FIX-9: a Settings profile field never silently overwrites a change to it
 * that the user has not seen. The profile has one version and every save is a
 * partial PATCH, so:
 * - once saved, a field follows the profile (its own answer, then every
 *   re-read): another device's change that the screen has read is on screen,
 *   and editing over it is a deliberate override that saves;
 * - a 409 caused only by another field (or before a re-read, by a change to
 *   another field) is resent on the latest version with no conflict shown;
 * - a change to this field that the screen has not read yet is a 409 with the
 *   conflict choice right under the field.
 * The page's own saves, one after another, never conflict. Re-reads happen
 * when the connection drops and comes back (TanStack Query re-reads on
 * reconnect); "not read yet" blocks the screen's GETs. Run against the
 * production build.
 */

const PROFILE = "/api/v1/profile";
const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

type Profile = {
  locale: string;
  timezone: string;
  heightCm: number | null;
  birthDate: string | null;
  bmrSex: string | null;
  activityFactor: number | null;
  version: number;
};

async function readProfile(page: Page): Promise<Profile> {
  return (await (await page.request.get(PROFILE)).json()) as Profile;
}

/** Another device saves the profile on top of the version it reads now. */
async function otherDevice(page: Page, change: Partial<Profile>) {
  const { version } = await readProfile(page);
  const response = await page.request.patch(PROFILE, { headers: headers(), data: { ...change, version } });
  expect(response.status(), await response.text()).toBe(200);
}

/** The connection drops and comes back: the screen reads the profile again, and the read of `version` lands. */
async function reconnect(page: Page, context: BrowserContext, version: number) {
  const reread = page.waitForResponse(
    async (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname === PROFILE &&
      response.ok() &&
      ((await response.json()) as Profile).version === version,
  );
  await context.setOffline(true);
  await context.setOffline(false);
  await reread;
}

/** From now on the screen cannot read the profile again (its re-reads fail); its saves still go through. */
async function blockReads(page: Page) {
  await page.route(`**${PROFILE}`, (route) => (route.request().method() === "GET" ? route.abort("internetdisconnected") : route.fallback()));
}

/** Every PATCH body the page itself sends (the other device's requests go through `page.request`, which this does not see). */
function sentPatches(page: Page) {
  const bodies: Record<string, unknown>[] = [];
  page.on("request", (request) => {
    if (request.method() === "PATCH" && new URL(request.url()).pathname === PROFILE) bodies.push(request.postDataJSON() as Record<string, unknown>);
  });
  return bodies;
}

/** The field's wrapper (input, save status and conflict choice). */
const fieldWith = (page: Page, control: Locator) => page.locator(".settings-field").filter({ has: control });

type SettingsPath = "/settings/metabolism" | "/settings/locale";

/** Opens the Settings page that holds the field (DESIGN-6): the BMR・TDEE inputs, or the language and the time zone. */
async function openSettings(page: Page, path: SettingsPath = "/settings/metabolism") {
  await page.goto(path);
  const first = path === "/settings/metabolism" ? /^(身長\(任意\)|Height \(optional\))$/ : /^(タイムゾーン|Time zone)$/;
  await expect(page.getByLabel(first)).toBeVisible();
}

type Value = { ui: string; api: unknown };

type Case = {
  name: string;
  /** The Settings page the field is on (the BMR・TDEE page when left out). */
  path?: SettingsPath;
  key: keyof Profile;
  /** The field's input (or radio group). */
  control: (page: Page) => Locator;
  /** Puts `ui` in the field and confirms it (leaves the input, or picks the radio). */
  set: (page: Page, ui: string) => Promise<void>;
  /** The field shows `ui`. */
  shows: (page: Page, ui: string) => Promise<void>;
  /** The page's first save, another device's change to this field, the page's second edit. */
  first: Value;
  theirs: Value;
  mine: Value;
  /** How the conflict choice shows `theirs` and `mine`. */
  theirsText: string;
  mineText: string;
  /** Another device's change to a different field. */
  otherField: Partial<Profile>;
};

const height = (page: Page) => page.getByLabel("身長(任意)", { exact: true });
const factor = (page: Page) => page.getByLabel("活動係数(任意)", { exact: true });
const birth = (page: Page) => page.getByLabel("生年月日(任意)", { exact: true });
const sex = (page: Page) => page.getByRole("radiogroup", { name: "BMR 計算用の性別" });
const zone = (page: Page) => page.getByLabel("タイムゾーン", { exact: true });

async function typeAndLeave(input: Locator, value: string) {
  await input.fill(value);
  await input.blur();
}

const typed = (control: (page: Page) => Locator) => ({
  control,
  set: (page: Page, ui: string) => typeAndLeave(control(page), ui),
  shows: (page: Page, ui: string) => expect(control(page)).toHaveValue(ui),
});

const CASES: Case[] = [
  {
    name: "height",
    key: "heightCm",
    ...typed(height),
    first: { ui: "172.5", api: 172.5 },
    theirs: { ui: "180", api: 180 },
    mine: { ui: "175", api: 175 },
    theirsText: "180 cm",
    mineText: "175 cm",
    otherField: { birthDate: "1985-01-15" },
  },
  {
    name: "activity factor",
    key: "activityFactor",
    ...typed(factor),
    first: { ui: "1.55", api: 1.55 },
    theirs: { ui: "1.7", api: 1.7 },
    mine: { ui: "1.6", api: 1.6 },
    theirsText: "1.7",
    mineText: "1.6",
    otherField: { heightCm: 180 },
  },
  {
    name: "birth date",
    key: "birthDate",
    ...typed(birth),
    first: { ui: "1990-04-01", api: "1990-04-01" },
    theirs: { ui: "1985-01-15", api: "1985-01-15" },
    mine: { ui: "1991-02-02", api: "1991-02-02" },
    theirsText: "1985-01-15",
    mineText: "1991-02-02",
    otherField: { heightCm: 180 },
  },
  {
    name: "sex for BMR",
    key: "bmrSex",
    control: sex,
    set: (page, ui) => sex(page).getByRole("radio", { name: ui }).click(),
    shows: (page, ui) => expect(sex(page).getByRole("radio", { name: ui })).toHaveAttribute("aria-checked", "true"),
    first: { ui: "女性", api: "female" },
    theirs: { ui: "男性", api: "male" },
    mine: { ui: "未設定", api: null },
    theirsText: "男性",
    mineText: "未設定",
    otherField: { heightCm: 180 },
  },
  {
    name: "time zone",
    key: "timezone",
    path: "/settings/locale",
    control: zone,
    set: async (page, ui) => {
      await zone(page).focus();
      await zone(page).selectOption(ui);
      await zone(page).blur();
    },
    shows: (page, ui) => expect(zone(page)).toHaveValue(ui),
    first: { ui: "Pacific/Kiritimati", api: "Pacific/Kiritimati" },
    theirs: { ui: "Europe/London", api: "Europe/London" },
    mine: { ui: "Pacific/Pago_Pago", api: "Pacific/Pago_Pago" },
    theirsText: "Europe/London",
    mineText: "Pacific/Pago_Pago",
    otherField: { heightCm: 180 },
  },
];

const statusIn = (page: Page, control: Locator) => fieldWith(page, control).locator(".ui-save-status");
const conflictIn = (page: Page, control: Locator) => fieldWith(page, control).getByRole("group", { name: /ほかの操作で更新されました/ });
const settled = (page: Page, version: number) => expect.poll(async () => (await readProfile(page)).version).toBe(version);

/** Signs in, opens Settings and saves the field's first value (version 1 → 2). */
async function savedOnce(page: Page, context: BrowserContext, field: Case) {
  await signIn(context);
  await openSettings(page, field.path);
  const patches = sentPatches(page);
  await field.set(page, field.first.ui);
  await expect(statusIn(page, field.control(page))).toHaveAttribute("data-state", "saved");
  await settled(page, 2);
  return patches;
}

test.describe("Settings profile fields never overwrite a change to them the user has not seen (FIX-9)", () => {
  for (const field of CASES) {
    for (const reread of ["read again", "not read yet"] as const) {
      test(`${field.name}: another device changed another field (${reread}); editing the saved field saves, with no conflict`, async ({ page, context }) => {
        const patches = await savedOnce(page, context, field);
        if (reread === "not read yet") await blockReads(page);
        await otherDevice(page, field.otherField);
        if (reread === "read again") await reconnect(page, context, 3);

        await field.set(page, field.mine.ui);
        await settled(page, 4);
        await expect(statusIn(page, field.control(page))).toHaveAttribute("data-state", "saved");
        await expect(conflictIn(page, field.control(page))).toHaveCount(0);
        expect(await readProfile(page)).toMatchObject({ ...field.otherField, [field.key]: field.mine.api, version: 4 });
        expect(patches.at(-1)).toEqual({ [field.key]: field.mine.api, version: 3 });
      });
    }

    for (const choice of ["use the latest value", "keep mine"] as const) {
      test(`${field.name}: another device changed it and the screen has not read it yet; editing is a conflict, and "${choice}" settles it`, async ({ page, context }) => {
        const patches = await savedOnce(page, context, field);
        await blockReads(page);
        await otherDevice(page, { [field.key]: field.theirs.api });

        await field.set(page, field.mine.ui);
        const conflict = conflictIn(page, field.control(page));
        await expect(conflict).toBeVisible();
        await expect(conflict.locator("dd").first()).toContainText(field.theirsText);
        await expect(conflict.locator("dd").last()).toContainText(field.mineText);
        await expect(statusIn(page, field.control(page))).toHaveAttribute("data-state", "conflict");
        expect(patches).toEqual([
          { [field.key]: field.first.api, version: 1 },
          { [field.key]: field.mine.api, version: 2 },
        ]);
        expect(await readProfile(page)).toMatchObject({ [field.key]: field.theirs.api, version: 3 });

        if (choice === "use the latest value") {
          await conflict.getByRole("button", { name: "最新の値を使う" }).click();
          await expect(conflict).toHaveCount(0);
          await field.shows(page, field.theirs.ui);
          await field.set(page, field.mine.ui);
        } else {
          await conflict.getByRole("button", { name: "自分の入力で上書き" }).click();
        }
        await settled(page, 4);
        await expect(statusIn(page, field.control(page))).toHaveAttribute("data-state", "saved");
        await expect(conflict).toHaveCount(0);
        await field.shows(page, field.mine.ui);
        expect(await readProfile(page)).toMatchObject({ [field.key]: field.mine.api });
        expect(patches.at(-1)).toEqual({ [field.key]: field.mine.api, version: 3 });
      });
    }

    test(`${field.name}: after its own save the field follows a re-read, and editing over another device's change it shows saves`, async ({ page, context }) => {
      const patches = await savedOnce(page, context, field);
      await otherDevice(page, { [field.key]: field.theirs.api });
      await reconnect(page, context, 3);
      await field.shows(page, field.theirs.ui);

      await field.set(page, field.mine.ui);
      await settled(page, 4);
      await expect(statusIn(page, field.control(page))).toHaveAttribute("data-state", "saved");
      await expect(conflictIn(page, field.control(page))).toHaveCount(0);
      expect(patches.at(-1)).toEqual({ [field.key]: field.mine.api, version: 3 });
      expect(await readProfile(page)).toMatchObject({ [field.key]: field.mine.api, version: 4 });
    });
  }

  for (const reread of ["read again", "not read yet"] as const) {
    test(`language (en): another device changed the time zone (${reread}); switching the language again saves, with no conflict`, async ({ page, context }) => {
      await signIn(context);
      await openSettings(page, "/settings/locale");
      const patches = sentPatches(page);
      await page.getByRole("radiogroup", { name: "言語" }).getByRole("radio", { name: "English" }).click();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Language and time zone");
      const language = page.getByRole("radiogroup", { name: "Language" });
      await expect(statusIn(page, language)).toHaveAttribute("data-state", "saved");
      await settled(page, 2);

      if (reread === "not read yet") await blockReads(page);
      await otherDevice(page, { timezone: "Europe/London" });
      if (reread === "read again") {
        await reconnect(page, context, 3);
        await expect(page.getByLabel("Time zone", { exact: true })).toHaveValue("Europe/London");
      }

      await language.getByRole("radio", { name: "日本語" }).click();
      await settled(page, 4);
      await expect(page.locator("html")).toHaveAttribute("lang", "ja");
      await expect(page.getByRole("group", { name: /changed elsewhere|ほかの操作で更新されました/ })).toHaveCount(0);
      expect(patches.at(-1)).toEqual({ locale: "ja", version: 3 });
      expect(await readProfile(page)).toMatchObject({ locale: "ja", timezone: "Europe/London", version: 4 });
    });
  }

  test("height (en): another device changed it and the screen has not read it yet; the conflict is shown in English", async ({ page, context }) => {
    await signIn(context);
    await otherDevice(page, { locale: "en" });
    await openSettings(page);
    const patches = sentPatches(page);
    const input = page.getByLabel("Height (optional)", { exact: true });

    await typeAndLeave(input, "172.5");
    await expect(statusIn(page, input)).toHaveAttribute("data-state", "saved");
    await settled(page, 3);
    await blockReads(page);
    await otherDevice(page, { heightCm: 180 });

    await typeAndLeave(input, "175");
    const conflict = fieldWith(page, input).getByRole("group", { name: "Height was changed elsewhere" });
    await expect(conflict).toBeVisible();
    await expect(conflict).toContainText("Latest value180 cm");
    await expect(conflict).toContainText("Your input175 cm");
    expect(patches).toEqual([
      { heightCm: 172.5, version: 2 },
      { heightCm: 175, version: 3 },
    ]);
    expect(await readProfile(page)).toMatchObject({ heightCm: 180, version: 4 });
  });

  test("the page's own saves, one after another on one field and across fields, with re-reads between them, never conflict", async ({ page, context }) => {
    await signIn(context);
    await openSettings(page);
    const patches = sentPatches(page);

    // Typing pauses (the autosave delay) on one field, without leaving it.
    await height(page).fill("170");
    await settled(page, 2);
    await height(page).fill("171");
    await settled(page, 3);
    await height(page).blur();

    // Another field, then the first again, with re-reads of the profile between them.
    await typeAndLeave(birth(page), "1990-04-01");
    await settled(page, 4);
    await reconnect(page, context, 4);
    await typeAndLeave(height(page), "172");
    await settled(page, 5);
    await sex(page).getByRole("radio", { name: "女性" }).click();
    await settled(page, 6);
    await typeAndLeave(height(page), "173");
    await settled(page, 7);
    await reconnect(page, context, 7);
    await typeAndLeave(birth(page), "1991-02-02");
    await settled(page, 8);

    await expect(statusIn(page, birth(page))).toHaveAttribute("data-state", "saved");
    await expect(page.getByRole("group", { name: /ほかの操作で更新されました/ })).toHaveCount(0);
    expect(patches.map((body) => body.version)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(await readProfile(page)).toMatchObject({ heightCm: 173, birthDate: "1991-02-02", bmrSex: "female", version: 8 });
  });

  test("an unsent edit restored after a reload is never resent over another device's change to the field: a conflict", async ({ page, context }) => {
    const patches = await savedOnce(page, context, CASES[0]!);
    await page.route(`**${PROFILE}`, (route) => (route.request().method() === "PATCH" ? route.abort("internetdisconnected") : route.fallback()));
    await typeAndLeave(height(page), "175");
    await expect(statusIn(page, height(page))).toHaveAttribute("data-state", "networkError");
    await otherDevice(page, { heightCm: 180 });

    // The reload reads the profile with their change, while the field shows the unsent input.
    await page.reload();
    await expect(height(page)).toHaveValue("175");
    await expect(statusIn(page, height(page))).toHaveAttribute("data-state", "networkError");
    await page.unroute(`**${PROFILE}`);
    await statusIn(page, height(page)).getByRole("button", { name: /再試行/ }).click();

    const conflict = conflictIn(page, height(page));
    await expect(conflict).toBeVisible();
    await expect(conflict.locator("dd").first()).toContainText("180 cm");
    await expect(conflict.locator("dd").last()).toContainText("175 cm");
    expect(patches.filter((body) => body.version === 3)).toEqual([]);
    expect(await readProfile(page)).toMatchObject({ heightCm: 180, version: 3 });
  });

  for (const then of ["retried", "typed over"] as const) {
    test(`an unsent edit restored after a reload over another device's change to the field, ${then} after a later change to another field, is a conflict`, async ({ page, context }) => {
      const patches = await savedOnce(page, context, CASES[0]!);
      await page.route(`**${PROFILE}`, (route) => (route.request().method() === "PATCH" ? route.abort("internetdisconnected") : route.fallback()));
      await typeAndLeave(height(page), "175");
      await expect(statusIn(page, height(page))).toHaveAttribute("data-state", "networkError");
      await otherDevice(page, { heightCm: 180 });

      // The reload reads version 3 (their 180) while the field shows the unsent 175; then another field changes (version 4), unread.
      await page.reload();
      await expect(height(page)).toHaveValue("175");
      await expect(statusIn(page, height(page))).toHaveAttribute("data-state", "networkError");
      await otherDevice(page, { birthDate: "1985-01-15" });
      if (then === "typed over") await typeAndLeave(height(page), "176");
      await page.unroute(`**${PROFILE}`);
      await statusIn(page, height(page)).getByRole("button", { name: /再試行/ }).click();

      const conflict = conflictIn(page, height(page));
      await expect(conflict).toBeVisible();
      await expect(conflict.locator("dd").first()).toContainText("180 cm");
      expect(patches.filter((body) => body.version === 4)).toEqual([]);
      expect(await readProfile(page)).toMatchObject({ heightCm: 180, birthDate: "1985-01-15", version: 4 });
    });
  }

  test("a save's answer that arrives after a newer read never puts the older profile back on screen", async ({ page, context }) => {
    await signIn(context);
    await openSettings(page);
    let release!: () => void;
    const answer = new Promise<void>((resolve) => (release = resolve));
    await page.route(`**${PROFILE}`, async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      const response = await route.fetch();
      await answer;
      await route.fulfill({ response });
    });

    // The save reaches the server (version 2), but its answer is held back.
    await typeAndLeave(height(page), "172.5");
    await settled(page, 2);
    await otherDevice(page, { birthDate: "1985-01-15" });
    await reconnect(page, context, 3);
    await expect(birth(page)).toHaveValue("1985-01-15");

    // No read after the answer: only the answer itself could take the screen back to version 2.
    await blockReads(page);
    release();
    await expect(statusIn(page, height(page))).toHaveAttribute("data-state", "saved");
    await expect(birth(page)).toHaveValue("1985-01-15");
    await expect(height(page)).toHaveValue("172.5");
  });

  test("a saved field and another field edited while offline both save once the connection is back, with no conflict", async ({ page, context }) => {
    const patches = await savedOnce(page, context, CASES[0]!);
    await page.route(`**${PROFILE}`, (route) => (route.request().method() === "PATCH" ? route.abort("internetdisconnected") : route.fallback()));

    await typeAndLeave(height(page), "175");
    await expect(statusIn(page, height(page))).toHaveAttribute("data-state", "networkError");
    await typeAndLeave(factor(page), "1.45");
    await expect(statusIn(page, factor(page))).toHaveAttribute("data-state", "networkError");
    expect((await readProfile(page)).version).toBe(2);

    await page.unroute(`**${PROFILE}`);
    await page.getByRole("region", { name: /未送信の変更が \d+ 件あります/ }).getByRole("button", { name: "すべて再試行" }).click();
    await settled(page, 4);
    await expect(statusIn(page, height(page))).toHaveAttribute("data-state", "saved");
    await expect(statusIn(page, factor(page))).toHaveAttribute("data-state", "saved");
    await expect(page.getByRole("group", { name: /ほかの操作で更新されました/ })).toHaveCount(0);
    expect(await readProfile(page)).toMatchObject({ heightCm: 175, activityFactor: 1.45, version: 4 });
    expect(patches.at(-1)).toMatchObject({ version: 3 });
  });
});
