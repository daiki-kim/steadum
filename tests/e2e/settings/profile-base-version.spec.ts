import { randomUUID } from "node:crypto";

import type { BrowserContext, Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * FIX-9: the Settings profile fields (one autosave per field) send the profile
 * version their typed input started from (FIX-8's `record`/`recordOf`). Once a
 * field has been saved, its input stays on screen built on its own save's
 * answer; when another device then changes the profile and the screen reads it
 * again (here: the connection drops and comes back, and TanStack Query re-reads
 * on reconnect), the field's next save is a 409 with the conflict choice right
 * under it, never a silent overwrite. The page's own saves, one after another,
 * on one field or across fields, never conflict with each other. Run against
 * the production build.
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

/** The connection drops and comes back: the screen reads the profile again (and that read lands). */
async function reconnect(page: Page, context: BrowserContext) {
  const reread = page.waitForResponse((response) => response.request().method() === "GET" && new URL(response.url()).pathname === PROFILE && response.ok());
  await context.setOffline(true);
  await context.setOffline(false);
  await reread;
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

async function openSettings(page: Page) {
  await page.goto("/settings");
  await expect(page.getByLabel(/^(身長\(任意\)|Height \(optional\))$/)).toBeVisible();
}

type Case = {
  name: string;
  /** The field's input (or radio group). */
  control: (page: Page) => Locator;
  /** The profile key the field saves. */
  key: keyof Profile;
  /** The page saves this first (and waits for it to be acknowledged). */
  first: (page: Page) => Promise<void>;
  firstValue: unknown;
  /** Another device's change to the profile. */
  other: Partial<Profile>;
  /** What the field still shows after the re-read (the user's input). */
  shows: (control: Locator) => Promise<void>;
  /** The page's second edit of the field. */
  second: (page: Page) => Promise<void>;
  secondValue: unknown;
  /** The conflict choice's "latest" and "mine" texts. */
  latest: string;
  mine: string;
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

const CASES: Case[] = [
  {
    name: "height",
    control: height,
    key: "heightCm",
    first: (page) => typeAndLeave(height(page), "172.5"),
    firstValue: 172.5,
    other: { heightCm: 180 },
    shows: (control) => expect(control).toHaveValue("172.5"),
    second: (page) => typeAndLeave(height(page), "175"),
    secondValue: 175,
    latest: "180 cm",
    mine: "175 cm",
  },
  {
    name: "activity factor",
    control: factor,
    key: "activityFactor",
    first: (page) => typeAndLeave(factor(page), "1.55"),
    firstValue: 1.55,
    other: { activityFactor: 1.7 },
    shows: (control) => expect(control).toHaveValue("1.55"),
    second: (page) => typeAndLeave(factor(page), "1.6"),
    secondValue: 1.6,
    latest: "1.7",
    mine: "1.6",
  },
  {
    name: "birth date",
    control: birth,
    key: "birthDate",
    first: (page) => typeAndLeave(birth(page), "1990-04-01"),
    firstValue: "1990-04-01",
    other: { birthDate: "1985-01-15" },
    shows: (control) => expect(control).toHaveValue("1990-04-01"),
    second: (page) => typeAndLeave(birth(page), "1991-02-02"),
    secondValue: "1991-02-02",
    latest: "1985-01-15",
    mine: "1991-02-02",
  },
  {
    name: "sex for BMR",
    control: sex,
    key: "bmrSex",
    first: (page) => sex(page).getByRole("radio", { name: "女性" }).click(),
    firstValue: "female",
    other: { bmrSex: "male" },
    shows: (control) => expect(control.getByRole("radio", { name: "女性" })).toHaveAttribute("aria-checked", "true"),
    second: (page) => sex(page).getByRole("radio", { name: "未設定" }).click(),
    secondValue: null,
    latest: "男性",
    mine: "未設定",
  },
  {
    name: "time zone",
    control: zone,
    key: "timezone",
    first: async (page) => {
      await zone(page).focus();
      await zone(page).selectOption("Pacific/Kiritimati");
      await zone(page).blur();
    },
    firstValue: "Pacific/Kiritimati",
    other: { timezone: "Europe/London" },
    shows: (control) => expect(control).toHaveValue("Pacific/Kiritimati"),
    second: async (page) => {
      await zone(page).focus();
      await zone(page).selectOption("Pacific/Pago_Pago");
      await zone(page).blur();
    },
    secondValue: "Pacific/Pago_Pago",
    latest: "Europe/London",
    mine: "Pacific/Pago_Pago",
  },
];

test.describe("Settings profile fields send the version their input started from (FIX-9)", () => {
  for (const field of CASES) {
    test(`${field.name}: saved once, then edited again after another device changed it and the screen read it again, is a conflict, not an overwrite`, async ({ page, context }) => {
      await signIn(context);
      await openSettings(page);
      const patches = sentPatches(page);
      const control = field.control(page);
      const status = fieldWith(page, control).locator(".ui-save-status");

      await field.first(page);
      await expect(status).toHaveAttribute("data-state", "saved");
      await expect.poll(async () => (await readProfile(page))[field.key]).toBe(field.firstValue);

      await otherDevice(page, field.other);
      await reconnect(page, context);
      await field.shows(control);

      await field.second(page);
      const conflict = fieldWith(page, control).getByRole("group", { name: /ほかの操作で更新されました/ });
      await expect(conflict).toBeVisible();
      await expect(conflict).toContainText(field.latest);
      await expect(conflict).toContainText(field.mine);
      await expect(status).toHaveAttribute("data-state", "conflict");
      expect(patches).toEqual([
        { [field.key]: field.firstValue, version: 1 },
        { [field.key]: field.secondValue, version: 2 },
      ]);
      // The other device's change is kept.
      expect(await readProfile(page)).toMatchObject({ ...field.other, version: 3 });

      // Taking the latest value: the next edit builds on it and saves.
      await conflict.getByRole("button", { name: "最新の値を使う" }).click();
      await expect(conflict).toHaveCount(0);
      await field.second(page);
      await expect(status).toHaveAttribute("data-state", "saved");
      await expect.poll(async () => (await readProfile(page))[field.key]).toBe(field.secondValue);
      expect(patches.at(-1)).toEqual({ [field.key]: field.secondValue, version: 3 });
    });
  }

  test("language (en): saved once, then edited again after another device changed the profile and the screen read it again, is a conflict", async ({ page, context }) => {
    await signIn(context);
    await openSettings(page);
    const patches = sentPatches(page);
    const language = page.getByRole("radiogroup", { name: "言語" });
    await language.getByRole("radio", { name: "English" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Settings");
    const english = page.getByRole("radiogroup", { name: "Language" });
    const status = fieldWith(page, english).locator(".ui-save-status");
    await expect(status).toHaveAttribute("data-state", "saved");

    await otherDevice(page, { heightCm: 180 });
    await reconnect(page, context);
    await expect(page.getByLabel("Height (optional)", { exact: true })).toHaveValue("180");

    await english.getByRole("radio", { name: "日本語" }).click();
    const conflict = fieldWith(page, english).getByRole("group", { name: "Language was changed elsewhere" });
    await expect(conflict).toBeVisible();
    await expect(conflict).toContainText("Latest value");
    expect(patches).toEqual([
      { locale: "en", version: 1 },
      { locale: "ja", version: 2 },
    ]);
    expect(await readProfile(page)).toMatchObject({ locale: "en", heightCm: 180, version: 3 });
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
  });

  test("height (en): another device's change after a re-read is a conflict shown in English", async ({ page, context }) => {
    await signIn(context);
    await otherDevice(page, { locale: "en" });
    await openSettings(page);
    const patches = sentPatches(page);
    const input = page.getByLabel("Height (optional)", { exact: true });
    const status = fieldWith(page, input).locator(".ui-save-status");

    await typeAndLeave(input, "172.5");
    await expect(status).toHaveAttribute("data-state", "saved");
    await expect.poll(async () => (await readProfile(page)).heightCm).toBe(172.5);
    await otherDevice(page, { heightCm: 180 });
    await reconnect(page, context);
    await expect(input).toHaveValue("172.5");

    await typeAndLeave(input, "175");
    const conflict = fieldWith(page, input).getByRole("group", { name: "Height was changed elsewhere" });
    await expect(conflict).toBeVisible();
    await expect(conflict).toContainText("180 cm");
    await expect(conflict).toContainText("175 cm");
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
    const heightStatus = fieldWith(page, height(page)).locator(".ui-save-status");
    const savedVersion = (version: number) => expect.poll(async () => (await readProfile(page)).version).toBe(version);

    // Typing pauses (the autosave delay) on one field, without leaving it.
    await height(page).fill("170");
    await savedVersion(2);
    await height(page).fill("171");
    await savedVersion(3);
    await height(page).blur();

    // Another field, then the first again, with a re-read of the profile between them.
    await typeAndLeave(birth(page), "1990-04-01");
    await savedVersion(4);
    await reconnect(page, context);
    await typeAndLeave(height(page), "172");
    await savedVersion(5);
    await sex(page).getByRole("radio", { name: "女性" }).click();
    await savedVersion(6);
    await typeAndLeave(height(page), "173");
    await savedVersion(7);
    await reconnect(page, context);
    await typeAndLeave(birth(page), "1991-02-02");
    await savedVersion(8);

    await expect(heightStatus).toHaveAttribute("data-state", "saved");
    await expect(page.getByRole("group", { name: /ほかの操作で更新されました/ })).toHaveCount(0);
    expect(patches.map((body) => body.version)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(await readProfile(page)).toMatchObject({ heightCm: 173, birthDate: "1991-02-02", bmrSex: "female", version: 8 });
  });
});
