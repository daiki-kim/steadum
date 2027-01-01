// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppDataProvider } from "@/client/provider";
import type { BodyRecordList } from "@/shared/body";
import type { Profile } from "@/shared/profile";

import { renderWithIntl } from "../../../tests/support/render";
import { SettingsIndex } from "./settings-index";

const PROFILE: Profile = { locale: "ja", timezone: "Asia/Tokyo", heightCm: 175, birthDate: "1990-06-15", bmrSex: "male", activityFactor: 1.55, version: 3 };
const BODY: BodyRecordList = { today: "2026-11-28", items: [{ date: "2026-11-27", weightKg: 70, bodyFatPercent: null, version: 1 }], hasMore: false };
const SESSION = { user: { id: "user-a", email: "someone.with.a.long.address@steadum.invalid" } };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
type Answers = { profile?: unknown; body?: unknown; session?: unknown; fail?: "profile" };
function answer({ profile = PROFILE, body = BODY, session = SESSION, fail }: Answers = {}) {
  return async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/v1/profile")) {
      if (fail === "profile") throw new TypeError("Failed to fetch");
      return json(profile);
    }
    if (url.startsWith("/api/v1/body-records")) return json(body);
    if (url.startsWith("/api/v1/auth/session")) return json(session);
    throw new Error(`unexpected ${url}`);
  };
}
const fetchMock = vi.fn<(input: RequestInfo | URL) => Promise<Response>>();

beforeEach(() => {
  sessionStorage.clear();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderIndex(adminRow: React.ReactNode = null, locale: "ja" | "en" = "ja") {
  return renderWithIntl(
    <AppDataProvider owner="user-a">
      <SettingsIndex adminRow={adminRow} />
    </AppDataProvider>,
    { locale },
  );
}

const rows = () => screen.getAllByRole("link").filter((link) => link.closest(".ui-list-row"));
const rowOf = (name: string) => screen.getByRole("link", { name: new RegExp(`^${name}`) });

describe("SettingsIndex (DESIGN-6)", () => {
  it("lists the categories in three cards of rows in order, each a link to its page with a chevron", async () => {
    fetchMock.mockImplementation(answer());
    renderIndex(<li data-testid="admin-row">admin</li>);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("設定");
    expect(rows().map((link) => [link.querySelector(".ui-list-row__title")?.textContent, link.getAttribute("href")])).toEqual([
      ["言語とタイムゾーン", "/settings/locale"],
      ["BMR・TDEE", "/settings/metabolism"],
      ["はじめのガイド", "/settings/guide"],
      ["アカウント", "/settings/account"],
      ["データのエクスポート", "/settings/export"],
      ["退会", "/settings/delete-account"],
    ]);
    for (const link of rows()) expect(link.querySelector("svg.ui-list-row__chevron")).not.toBeNull();
    const cards = [...document.querySelectorAll(".ui-card")];
    expect(cards.map((card) => card.querySelectorAll(".ui-list-row").length)).toEqual([3, 3, 0]);
    // The third card holds what the server passed for the admin, and no card has a title.
    expect(within(cards[2] as HTMLElement).getByTestId("admin-row")).toBeInTheDocument();
    expect(document.querySelectorAll(".ui-card__title")).toHaveLength(0);
    // The privacy line and the policy links close the list.
    expect(screen.getByText("記録は本人だけが閲覧でき、公開・広告・ランキングには使いません。")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "規約とポリシー" })).toBeInTheDocument();
  });

  it("gives no admin card to anyone the server did not pass a row for", async () => {
    fetchMock.mockImplementation(answer());
    renderIndex(null);
    expect(document.querySelectorAll(".ui-card")).toHaveLength(2);
    expect(document.body.innerHTML).not.toContain("/admin");
  });

  it("shows each row's current value: the language and zone, TDEE, and this session's email", async () => {
    fetchMock.mockImplementation(answer());
    renderIndex();
    expect(await screen.findByRole("link", { name: /^言語とタイムゾーン\s*日本語 · Asia\/Tokyo$/ })).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: /^BMR・TDEE\s*TDEE 2,509 kcal\/日$/ })).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: /^アカウント\s*someone\.with\.a\.long\.address@steadum\.invalid$/ })).toBeInTheDocument();
    // Rows without a value have no value line.
    expect(rowOf("はじめのガイド").querySelector(".ui-list-row__meta")).toBeNull();
  });

  it("shows BMR without an activity factor and 未計算 while an input is missing", async () => {
    fetchMock.mockImplementation(answer({ profile: { ...PROFILE, activityFactor: null } }));
    const first = renderIndex();
    expect(await screen.findByRole("link", { name: /^BMR・TDEE\s*BMR 1,619 kcal\/日$/ })).toBeInTheDocument();
    first.unmount();
    fetchMock.mockImplementation(answer({ body: { ...BODY, items: [] } }));
    renderIndex();
    expect(await screen.findByRole("link", { name: /^BMR・TDEE\s*未計算$/ })).toBeInTheDocument();
  });

  it("names the rows and values in English", async () => {
    fetchMock.mockImplementation(answer({ profile: { ...PROFILE, locale: "en" } }));
    renderIndex(null, "en");
    expect(await screen.findByRole("link", { name: /^Language and time zone\s*English · Asia\/Tokyo$/ })).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: /^BMR & TDEE\s*TDEE 2,509 kcal\/day$/ })).toBeInTheDocument();
    expect(rows().map((link) => link.querySelector(".ui-list-row__title")?.textContent)).toEqual(["Language and time zone", "BMR & TDEE", "Getting started", "Account", "Data export", "Delete account"]);
  });

  it("leaves a value out when its read fails, and the row still opens its page", async () => {
    fetchMock.mockImplementation(answer({ fail: "profile" }));
    renderIndex();
    expect(await screen.findByRole("link", { name: /^アカウント\s*someone\.with\.a\.long\.address@steadum\.invalid$/ })).toBeInTheDocument();
    await vi.waitFor(() => expect(rowOf("言語とタイムゾーン").querySelector(".ui-list-row__meta")).toBeNull(), { timeout: 5000 });
    expect(rowOf("BMR・TDEE").querySelector(".ui-list-row__meta")).toBeNull();
    expect(rowOf("言語とタイムゾーン")).toHaveAttribute("href", "/settings/locale");
  });
});
