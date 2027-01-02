// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppDataProvider } from "@/client/provider";
import { ToastProvider } from "@/ui";
import { menuTotals, type Menu } from "@/shared/menus";

import { renderWithIntl } from "../../../tests/support/render";
import { MenuAdder } from "./menu-adder";

/**
 * The parts of `MenuAdder` the E2E (tests/e2e/menus) cannot reach from the
 * menu screens, which always add to today: a day after today is refused
 * before sending. The browser flow (three taps, retry, refusal) is in the E2E.
 */

const RICE = { calories: 156, proteinG: 2.5, fatG: 0.3, carbG: 37.1, sugarG: 35.6, fiberG: 1.5, saltG: 0 };
const items = [{ id: "i1", foodId: "rice", name: "ごはん(精白米)", nameEn: "Cooked white rice", unit: "g" as const, quantity: 150, basis: RICE, sources: { calories: "table", proteinG: "table", fatG: "table", carbG: "table", sugarG: "derived", fiberG: "table", saltG: "table" } as const, common: true, archived: false }];
const MENU: Menu = { id: "m1", name: "朝定食", note: "", items, totals: menuTotals(items), archived: false, version: 1 };

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  if ((init?.method ?? "GET") === "GET" && String(input).endsWith("/api/v1/custom-menus")) return Response.json({ items: [MENU] });
  return new Response(null, { status: 500 });
});

beforeEach(() => {
  sessionStorage.clear();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  vi.useFakeTimers({ toFake: ["Date"] });
  // 2026-06-10 08:30 in Tokyo.
  vi.setSystemTime(new Date("2026-06-09T23:30:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");

describe("MenuAdder", () => {
  it("refuses a day after the user's today before sending, and says why", async () => {
    renderWithIntl(
      <AppDataProvider owner="user-a">
        <ToastProvider>
        <MenuAdder date="2026-06-11" />
        </ToastProvider>
      </AppDataProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "「朝定食」を選ぶ" }));
    expect(screen.getByText("未来の日付には追加できません。")).toBeTruthy();
    const add = screen.getByRole("button", { name: /^(朝食|昼食|夕食|間食)に追加$/ });
    expect((add as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(add);
    expect(posts()).toEqual([]);
  });

  it("preselects the slot from the hour of the user's day (08:30 in Tokyo → 朝), or the one the caller gives", async () => {
    const { unmount } = renderWithIntl(
      <AppDataProvider owner="user-a">
        <ToastProvider>
        <MenuAdder date="2026-06-10" initialMenuId="m1" />
        </ToastProvider>
      </AppDataProvider>,
    );
    expect(await screen.findByRole("button", { name: "朝食に追加" })).toBeTruthy();
    expect(screen.queryByText("未来の日付には追加できません。")).toBeNull();
    unmount();
    renderWithIntl(
      <AppDataProvider owner="user-a">
        <ToastProvider>
        <MenuAdder date="2026-06-10" initialMenuId="m1" initialMeal="snack" />
        </ToastProvider>
      </AppDataProvider>,
    );
    expect(await screen.findByRole("button", { name: "間食に追加" })).toBeTruthy();
  });

  it("while an add of the menu is unsent, it names that day and slot and offers only its retry and discard: nothing else is sent under its key", async () => {
    // B-025 review: a second add with another slot or day used to go out under the failed add's key (422 idempotency_key_reused).
    renderWithIntl(
      <AppDataProvider owner="user-a">
        <ToastProvider>
          <MenuAdder date="2026-06-10" initialMenuId="m1" initialMeal="snack" />
        </ToastProvider>
      </AppDataProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "間食に追加" }));
    expect(await screen.findByText(/2026\/06\/10\(水\)・間食への「朝定食」の追加が未送信です。/)).toBeTruthy();
    // No way to send a different slot, day or amount under the same key.
    expect(screen.queryByRole("radio", { name: "夕食" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^(朝食|昼食|夕食|間食)に追加$/ })).toBeNull();
    expect(posts()).toHaveLength(1);

    // Discarding brings back the choices (as they were), and the next add is a new request with a new key.
    await userEvent.click(screen.getByRole("button", { name: "未送信の追加を破棄" }));
    expect(screen.queryByText(/への「朝定食」の追加が未送信です。/)).toBeNull();
    await userEvent.click(screen.getByRole("radio", { name: "夕食" }));
    await userEvent.click(screen.getByRole("button", { name: "夕食に追加" }));
    await vi.waitFor(() => expect(posts()).toHaveLength(2));
    const [first, second] = posts().map(([, init]) => ({ key: new Headers(init!.headers).get("Idempotency-Key"), body: JSON.parse(String(init!.body)) as { meal: string } }));
    expect(first!.body.meal).toBe("snack");
    expect(second!.body.meal).toBe("dinner");
    expect(second!.key).not.toBe(first!.key);
  });
});
