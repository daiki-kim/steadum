import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * WK-6 (DESIGN-7 2.3–2.5) against the production build: the session's
 * 所要時間 is entered (or, for a cardio-only session, its cardio total) and
 * never start-to-completion; 開始 is a date and a time in the user's
 * time-zone setting, and every list follows it; a past day's screen starts
 * a session dated that day.
 */

const API = "/api/v1/workout-sessions";

type Entry = { id: string; exerciseId: string; name: string; sets: { id: string; version: number }[]; version: number };
type Session = { id: string; name: string; status: string; startedAt: string; endedAt: string | null; durationSeconds: number | null; durationSource: string | null; templateId: string | null; exercises: Entry[]; version: number };

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

async function send<T>(page: Page, method: "post" | "patch", path: string, data: unknown): Promise<T> {
  const response = await page.request[method](path, { headers: headers(), data });
  expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return response.json();
}

async function exerciseId(page: Page, name: string): Promise<string> {
  const { items } = (await (await page.request.get("/api/v1/exercises")).json()) as { items: { id: string; name: string }[] };
  return items.find((item) => item.name === name)!.id;
}

async function readSession(page: Page, id: string): Promise<Session> {
  return (await page.request.get(`${API}/${id}`)).json();
}

async function todayOf(page: Page): Promise<string> {
  return ((await (await page.request.get("/api/v1/contributions")).json()) as { today: string }).today;
}

const shift = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** A session with one exercise per item (its sets through the API), completed at once when `completeAt` is given. */
async function sessionWith(page: Page, items: { exercise: string; sets: Record<string, unknown>[] }[], completeAt?: string): Promise<Session> {
  const session = await send<Session>(page, "post", API, {});
  for (const item of items) {
    const entry = await send<Entry>(page, "post", `${API}/${session.id}/exercises`, { exerciseId: await exerciseId(page, item.exercise) });
    for (const set of item.sets) await send(page, "post", `${API}/${session.id}/exercises/${entry.id}/sets`, set);
  }
  if (completeAt === undefined) return readSession(page, session.id);
  // Completed a minute after its start: the PO's "logged after the fact" case.
  return send<Session>(page, "patch", `${API}/${session.id}`, {
    version: session.version,
    status: "completed",
    startedAt: completeAt,
    endedAt: new Date(Date.parse(completeAt) + 60_000).toISOString(),
  });
}

async function setProfile(page: Page, values: Record<string, unknown>) {
  const profile = (await (await page.request.get("/api/v1/profile")).json()) as { version: number };
  await send(page, "patch", "/api/v1/profile", { version: profile.version, ...values });
}

const summary = (page: Page) => page.locator(".wk-summary");
const durationField = (page: Page) => page.getByRole("textbox", { name: "所要時間(分)" });

test.describe("the duration (spec 6.4, DESIGN-7 2.3)", () => {
  test("the PO's walk: 1:00:00 of cardio completed a minute after the start shows 1 時間 0 分 with 「有酸素の合計」 in the field, on the summary, the day list and the history", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const today = await todayOf(page);
    const day = shift(today, -2);
    const walk = await sessionWith(page, [{ exercise: "Walking", sets: [{ durationSeconds: 3600, distanceM: 5200 }] }], `${day}T07:30:00+09:00`);

    await page.goto(`/workouts/sessions/${walk.id}`);
    await expect(summary(page).getByRole("term")).toHaveText(["開始", "所要時間", "有酸素の記録", "有酸素の時間", "有酸素の距離"]);
    await expect(summary(page).getByRole("definition").nth(1)).toHaveText("1 時間 0 分");
    await expect(durationField(page)).toBeVisible();
    await expect(durationField(page)).toHaveValue("60");
    await expect(durationField(page)).toHaveAccessibleDescription(/有酸素の合計/);
    await expect(page.getByText("有酸素の合計", { exact: true })).toBeVisible();

    await page.goto(`/workouts/${day}`);
    await expect(page.getByRole("list", { name: "この日のセッション" }).getByRole("listitem")).toContainText("1 時間 0 分");
    await page.goto("/workouts/history");
    await expect(page.locator(`[data-session-id="${walk.id}"]`)).toContainText("1 時間 0 分");
  });

  test("a strength exercise removes the duration everywhere; an entered 45 shows 45 分 and stays; clearing it goes back to the cardio total", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const day = shift(await todayOf(page), -2);
    const walk = await sessionWith(page, [{ exercise: "Walking", sets: [{ durationSeconds: 2415 }] }], `${day}T07:30:00+09:00`);
    await page.goto(`/workouts/sessions/${walk.id}`);
    // 40:15 is floored to whole minutes.
    await expect(durationField(page)).toHaveValue("40");

    // Bench makes it mixed: nothing is entered, so no duration anywhere.
    const bench = await send<Entry>(page, "post", `${API}/${walk.id}/exercises`, { exerciseId: await exerciseId(page, "Barbell Bench Press") });
    await send(page, "post", `${API}/${walk.id}/exercises/${bench.id}/sets`, { weightKg: 60, reps: 8 });
    await page.reload();
    await expect(page.getByRole("article")).toHaveCount(2);
    await expect(summary(page).getByRole("term")).not.toContainText(["所要時間"]);
    await expect(durationField(page)).toHaveValue("");
    await expect(page.getByText("有酸素の合計", { exact: true })).toHaveCount(0);
    await page.goto("/workouts/history");
    const row = page.locator(`[data-session-id="${walk.id}"]`);
    await expect(row).toBeVisible();
    await expect(row).not.toContainText("分");

    // Entered: it wins, in the field, the summary and the history.
    await page.goto(`/workouts/sessions/${walk.id}`);
    await durationField(page).fill("45");
    await durationField(page).blur();
    await expect.poll(async () => (await readSession(page, walk.id)).durationSeconds).toBe(2700);
    await expect(summary(page).getByRole("definition").nth(1)).toHaveText("45 分");
    await page.goto("/workouts/history");
    await expect(row).toContainText("45 分");

    // Without bench and cleared: back to the cardio total.
    const current = await readSession(page, walk.id);
    const response = await page.request.delete(`${API}/${walk.id}/exercises/${bench.id}`, { headers: headers(), data: { version: current.exercises[1]!.version } });
    expect(response.status()).toBe(204);
    await page.goto(`/workouts/sessions/${walk.id}`);
    await expect(durationField(page)).toHaveValue("45");
    await durationField(page).fill("");
    await durationField(page).blur();
    await expect.poll(async () => (await readSession(page, walk.id)).durationSource).toBe("cardio");
    await expect(durationField(page)).toHaveValue("40");
    await expect(page.getByText("有酸素の合計", { exact: true })).toBeVisible();
  });

  test("0, 1441 and 1.5 are field errors by the input and are not sent", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const session = await sessionWith(page, [{ exercise: "Barbell Bench Press", sets: [{ weightKg: 60, reps: 8 }] }]);
    const sent: unknown[] = [];
    page.on("request", (request) => {
      if (request.method() === "PATCH" && request.url().endsWith(`${API}/${session.id}`)) sent.push(request.postDataJSON());
    });
    await page.goto(`/workouts/sessions/${session.id}`);
    for (const value of ["0", "1441", "1.5"]) {
      await durationField(page).fill(value);
      await durationField(page).blur();
      await expect(page.getByText("1〜1440 の整数で入力してください")).toBeVisible();
      await expect(durationField(page)).toHaveAttribute("aria-invalid", "true");
    }
    // The words alone by the input (the one "!" is the save status's), across the field's width, not the 12rem input row:
    // "1〜1440" never splits.
    const error = page.locator(".wk-duration-field > .ui-field__error");
    await expect(error).toHaveText("1〜1440 の整数で入力してください");
    const widths = await error.evaluate((el) => ({ error: el.getBoundingClientRect().width, control: el.parentElement!.querySelector(".ui-field__control")!.getBoundingClientRect().width, lines: Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)) }));
    expect(widths.error).toBeGreaterThan(widths.control);
    expect(widths.lines).toBe(1);
    await durationField(page).fill("1440");
    await durationField(page).blur();
    await expect.poll(() => sent).toEqual([{ version: session.version, durationSeconds: 86_400 }]);
    await expect(page.getByText("1〜1440 の整数で入力してください")).toHaveCount(0);
  });
});

test.describe("the start (spec 6.4, DESIGN-7 2.3)", () => {
  test("the pair saves once when focus leaves it, not per part; a future start is an error by the pair and is not sent", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const today = await todayOf(page);
    const session = await sessionWith(page, [{ exercise: "Barbell Bench Press", sets: [{ weightKg: 60, reps: 8 }] }], `${shift(today, -3)}T10:00:00+09:00`);
    const sent: Record<string, unknown>[] = [];
    page.on("request", (request) => {
      if (request.method() === "PATCH" && request.url().endsWith(`${API}/${session.id}`)) sent.push(request.postDataJSON());
    });
    // Timers stand still, so only leaving the pair can save (no rest-autosave between the parts, whatever the load).
    await page.clock.install();
    await page.goto(`/workouts/sessions/${session.id}`);
    const date = page.getByLabel("開始日", { exact: true });
    const time = page.getByLabel("開始時刻", { exact: true });
    await expect(page.getByRole("group", { name: "開始" })).toBeVisible();
    await expect(date).toHaveValue(shift(today, -3));
    await expect(time).toHaveValue("10:00");

    await date.fill(shift(today, -4));
    await time.focus();
    await time.fill("21:15");
    expect(sent).toEqual([]);
    await page.getByLabel("名称", { exact: true }).focus();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toEqual({ version: session.version, startedAt: new Date(`${shift(today, -4)}T21:15:00+09:00`).toISOString() });

    await date.fill(shift(today, 1));
    await page.getByLabel("名称", { exact: true }).focus();
    const error = page.locator('[data-testid="session-start"] ~ .ui-field__error');
    // The words alone (the one "!" is the save status's).
    await expect(error).toHaveText("未来の日時は入力できません");
    // Only the part that makes it future is marked: here the day.
    await expect(date).toHaveAttribute("aria-invalid", "true");
    await expect(time).not.toHaveAttribute("aria-invalid");
    await expect(date).toHaveAccessibleDescription(/未来の日時は入力できません/);
    expect(sent).toHaveLength(1);

    // Today at a later time: only the time is marked (skipped in the last minutes of a day, when no later time is left).
    const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
    if (clock < "23:50") {
      await date.fill(today);
      await time.focus();
      await time.fill("23:59");
      await page.getByLabel("名称", { exact: true }).focus();
      await expect(error).toHaveText("未来の日時は入力できません");
      await expect(time).toHaveAttribute("aria-invalid", "true");
      await expect(date).not.toHaveAttribute("aria-invalid");
      expect(sent).toHaveLength(1);
    }
  });

  test.describe("the date boundary is the profile's zone, not the device's", () => {
    // The device is in Tokyo; the profile says New York (14 hours behind in winter).
    test.use({ timezoneId: "Asia/Tokyo" });

    test("moving a start from 00:30 to 23:30 of the day before (New York) moves the session on the day screens, in history and on the map; the back link leads to the new day", async ({ page, context }) => {
      await signIn(context);
      await page.goto("/workouts");
      await setProfile(page, { timezone: "America/New_York" });
      const today = await todayOf(page);
      const day = shift(today, -5);
      const previous = shift(day, -1);
      const session = await sessionWith(page, [{ exercise: "Barbell Bench Press", sets: [{ weightKg: 60, reps: 8 }] }], new Date(`${day}T00:30:00-05:00`).toISOString());

      await page.goto(`/workouts/sessions/${session.id}`);
      await expect(page.getByLabel("開始日", { exact: true })).toHaveValue(day);
      await expect(page.getByLabel("開始時刻", { exact: true })).toHaveValue("00:30");
      await expect(page.getByRole("link", { name: "この日のセッション一覧" })).toHaveAttribute("href", `/workouts/${day}`);

      await page.getByLabel("開始日", { exact: true }).fill(previous);
      await page.getByLabel("開始時刻", { exact: true }).fill("23:30");
      await page.getByLabel("名称", { exact: true }).focus();
      await expect.poll(async () => (await readSession(page, session.id)).startedAt).toBe(new Date(`${previous}T23:30:00-05:00`).toISOString());
      await expect(page.getByRole("link", { name: "この日のセッション一覧" })).toHaveAttribute("href", `/workouts/${previous}`);

      await page.getByRole("link", { name: "この日のセッション一覧" }).click();
      await expect(page).toHaveURL(new RegExp(`/workouts/${previous}$`));
      await expect(page.getByRole("list", { name: "この日のセッション" }).getByRole("listitem")).toHaveCount(1);
      await page.goto(`/workouts/${day}`);
      await expect(page.getByText("この日の記録はありません")).toBeVisible();
      await page.goto("/workouts/history");
      await expect(page.locator(`[data-session-id="${session.id}"]`).getByRole("link").first()).toHaveAttribute("href", `/workouts/${previous}`);
      await page.goto("/progress");
      const cell = (date: string) => page.getByTestId("heatmap-workouts").locator(`a[data-date="${date}"]`);
      await expect(cell(previous)).not.toHaveAttribute("data-level", "0");
      await expect(cell(day)).toHaveAttribute("data-level", "0");
    });
  });
});

test.describe("starting on a past day (DESIGN-7 2.5)", () => {
  /** The local date and "HH:MM" of `iso` in Tokyo (the profile's default zone). */
  const tokyo = (iso: string) => {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso));
    const get = (type: string) => parts.find((part) => part.type === type)!.value;
    return { date: `${get("year")}-${get("month")}-${get("day")}`, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
  };

  test("the primary and a template's 「記録」 start a session dated that day at the current clock time; its back link leads there; the empty day has no button of its own", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const template = await send<{ id: string; name: string }>(page, "post", "/api/v1/workout-templates", { name: "脚", exerciseIds: [await exerciseId(page, "Barbell Back Squat")] });
    const day = shift(await todayOf(page), -2);
    await page.goto(`/workouts/${day}`);
    await expect(page.getByRole("region", { name: "この日に記録" })).toBeVisible();
    const list = page.getByRole("region", { name: "この日のセッション" });
    await expect(list.getByText("この日の記録はありません")).toBeVisible();
    await expect(list.getByRole("button")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "空のセッションを開始" })).toHaveCount(0);

    const before = Date.now();
    await page.getByRole("button", { name: "この日のセッションを記録" }).click();
    await expect(page).toHaveURL(/\/workouts\/sessions\/[0-9a-f-]{36}$/);
    const first = await readSession(page, page.url().split("/").at(-1)!);
    const now = tokyo(new Date(before).toISOString());
    expect(tokyo(first.startedAt).date).toBe(day);
    // Within a minute of the clock, across midnight too (23:59 and 00:00 are one minute apart).
    const apart = Math.abs(tokyo(first.startedAt).minutes - now.minutes);
    expect(Math.min(apart, 1440 - apart)).toBeLessThanOrEqual(1);
    await expect(page.getByRole("link", { name: "この日のセッション一覧" })).toHaveAttribute("href", `/workouts/${day}`);
    // Discarded so the template start below has nothing in progress.
    expect((await page.request.delete(`${API}/${first.id}`, { headers: headers(), data: { version: first.version } })).status()).toBe(204);

    await page.goto(`/workouts/${day}`);
    await page.getByRole("button", { name: `テンプレート「${template.name}」でこの日に記録` }).click();
    await expect(page).toHaveURL(/\/workouts\/sessions\/[0-9a-f-]{36}$/);
    const second = await readSession(page, page.url().split("/").at(-1)!);
    expect(second).toMatchObject({ templateId: template.id, name: "脚" });
    expect(tokyo(second.startedAt).date).toBe(day);
  });

  test("today's screen is unchanged and a future day offers no start", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    await expect(page.getByRole("button", { name: "空のセッションを開始" })).toBeVisible();
    await expect(page.getByRole("button", { name: "この日のセッションを記録" })).toHaveCount(0);
    await page.goto(`/workouts/${shift(await todayOf(page), 1)}`);
    await expect(page.getByRole("region", { name: "この日のセッション" })).toBeVisible();
    await expect(page.getByRole("button", { name: /セッションを記録|セッションを開始|この日に記録/ })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "この日に記録" })).toHaveCount(0);
  });

  test("with a session in progress a past-day start asks; cancel sends nothing more, resume opens it, discard and start logs the same template on that day", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const template = await send<{ id: string; name: string }>(page, "post", "/api/v1/workout-templates", { name: "背中", exerciseIds: [await exerciseId(page, "Barbell Back Squat")] });
    const active = await send<Session>(page, "post", API, {});
    const day = shift(await todayOf(page), -3);
    const starts: unknown[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith(API)) starts.push(request.postDataJSON());
    });
    await page.goto(`/workouts/${day}`);
    // The primary stays the past day's job with one in progress.
    await expect(page.getByRole("button", { name: "この日のセッションを記録" })).toBeVisible();
    await expect(page.getByRole("region", { name: "この日に記録" }).getByText("進行中のセッション")).toBeVisible();
    const startButton = page.getByRole("button", { name: `テンプレート「${template.name}」でこの日に記録` });

    await startButton.click();
    const dialog = page.getByRole("dialog", { name: "進行中のセッションがあります" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    await expect(dialog).toBeHidden();
    expect(starts).toEqual([{ templateId: template.id, startedOn: day }]);

    await startButton.click();
    await dialog.getByRole("button", { name: "進行中のセッションを再開" }).click();
    await expect(page).toHaveURL(new RegExp(`/workouts/sessions/${active.id}$`));

    await page.goto(`/workouts/${day}`);
    await startButton.click();
    await dialog.getByRole("button", { name: "破棄して新しく開始" }).click();
    await expect(page).toHaveURL(/\/workouts\/sessions\/[0-9a-f-]{36}$/);
    const started = await readSession(page, page.url().split("/").at(-1)!);
    expect(started.id).not.toBe(active.id);
    expect(started.templateId).toBe(template.id);
    expect(tokyo(started.startedAt).date).toBe(day);
    expect((await page.request.get(`${API}/${active.id}`)).status()).toBe(404);
    expect(starts.at(-1)).toEqual({ templateId: template.id, startedOn: day });
  });
});

test.describe("layout (DESIGN-7 §8)", () => {
  for (const locale of ["ja", "en"] as const) {
    for (const width of [320, 344, 360, 390, 1280]) {
      test(`${width}px ${locale}: the session details do not scroll sideways, the start pair and the duration are 44px tall, in the order name, start, duration, note`, async ({ page, context }) => {
        await page.setViewportSize({ width, height: 900 });
        await signIn(context);
        await page.goto("/workouts");
        if (locale === "en") await setProfile(page, { locale: "en" });
        const day = shift(await todayOf(page), -1);
        const walk = await sessionWith(page, [{ exercise: "Walking", sets: [{ durationSeconds: 3600, distanceM: 5200 }] }], `${day}T07:30:00+09:00`);
        await page.goto(`/workouts/sessions/${walk.id}`);
        const info = page.locator(".wk-info");
        const names = locale === "en" ? ["Start date", "Start time", "Duration (min)"] : ["開始日", "開始時刻", "所要時間(分)"];
        for (const name of names) {
          const box = (await page.getByLabel(name, { exact: true }).boundingBox())!;
          expect(box.height, name).toBeGreaterThanOrEqual(44);
        }
        // The date and the time are at least as wide as their whole value needs (their auto width):
        // at 320px the date showed "2026/12/3" under its calendar icon.
        for (const part of [".wk-start-pair__date", ".wk-start-pair__time"]) {
          const fit = await page.locator(part).evaluate((el) => {
            const copy = el.cloneNode(true) as HTMLInputElement;
            copy.value = (el as HTMLInputElement).value;
            copy.style.cssText = "width: auto; flex: none; position: absolute; visibility: hidden";
            el.parentElement!.append(copy);
            const need = copy.getBoundingClientRect().width;
            copy.remove();
            return { have: el.getBoundingClientRect().width, need };
          });
          expect(fit.have, `${part} ${JSON.stringify(fit)}`).toBeGreaterThanOrEqual(fit.need - 0.5);
        }
        await expect(page.getByText(locale === "en" ? "Cardio total" : "有酸素の合計", { exact: true })).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        const order = await info.locator("input, textarea").evaluateAll((inputs) => inputs.map((input) => input.getAttribute("aria-label") ?? (input as HTMLInputElement).labels?.[0]?.textContent ?? ""));
        expect(order).toEqual(locale === "en" ? ["Name", "Start date", "Start time", "Duration (min)", "Note"] : ["名称", "開始日", "開始時刻", "所要時間(分)", "メモ"]);
        const overflow = await info.locator("input, textarea").evaluateAll((inputs) => {
          const card = inputs[0]!.closest(".wk-info")!.getBoundingClientRect();
          return inputs.filter((input) => input.getBoundingClientRect().right > card.right + 0.5).length;
        });
        expect(overflow).toBe(0);
      });
    }
  }
});
