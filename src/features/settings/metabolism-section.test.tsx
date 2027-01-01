// @vitest-environment jsdom
import { useQueryClient } from "@tanstack/react-query";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppDataProvider } from "@/client/provider";
import { BODY_QUERY_KEY } from "@/features/body";
import type { BodyRecordList } from "@/shared/body";
import type { Profile } from "@/shared/profile";

import { renderWithIntl } from "../../../tests/support/render";
import { MetabolismSection } from "./metabolism-section";

const PROFILE: Profile = {
  locale: "ja",
  timezone: "Asia/Tokyo",
  heightCm: 175,
  birthDate: "1990-06-15",
  bmrSex: "male",
  activityFactor: 1.55,
  version: 3,
};

const list = (weightKg: number | null): BodyRecordList => ({
  today: "2026-11-28",
  items: weightKg === null ? [] : [{ date: "2026-11-27", weightKg, bodyFatPercent: null, version: 1 }],
  hasMore: false,
});

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const fetchMock = vi.fn<(input: RequestInfo | URL) => Promise<Response>>(async () => json(list(70)));

beforeEach(() => {
  sessionStorage.clear();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function BodySaved() {
  const queryClient = useQueryClient();
  return (
    <button type="button" onClick={() => void queryClient.invalidateQueries({ queryKey: [...BODY_QUERY_KEY] })}>
      saved
    </button>
  );
}

function renderSection(profile: Profile = PROFILE, locale: "ja" | "en" = "ja") {
  return renderWithIntl(
    <AppDataProvider owner="user-a">
      <MetabolismSection profile={profile} />
      <BodySaved />
    </AppDataProvider>,
    { locale },
  );
}

const section = () => screen.getByTestId("metabolism-section");

/** The notes at the card's foot are there in every state (spec 10, 15). */
function expectFootNotes() {
  expect(within(section()).getByText("栄養目標には自動で反映しません")).toBeInTheDocument();
  expect(within(section()).getByText("BMR・TDEE は参考値です(診断・治療・助言に代わりません)。")).toBeInTheDocument();
}

describe("MetabolismSection (spec 10, 15, DESIGN-6)", () => {
  it("reads only the newest 体組成 record and shows BMR / TDEE with the weight and age they came from", async () => {
    fetchMock.mockImplementation(async () => json(list(70)));
    renderSection();
    expect(await screen.findByTestId("metabolism-bmr")).toHaveTextContent("1,619 kcal/日");
    expect(screen.getByTestId("metabolism-tdee")).toHaveTextContent("2,509 kcal/日");
    // Height, sex and the factor are in the fields on the same page: the basis names only the weight and the age.
    expect(screen.getByTestId("metabolism-basis")).toHaveTextContent(/^体重 70 kg\(2026\/11\/27 の記録\)・36 歳で計算$/);
    expect(String(fetchMock.mock.calls[0]![0])).toBe("/api/v1/body-records?limit=1");
    expect(screen.queryByTestId("metabolism-missing")).toBeNull();
    expectFootNotes();
  });

  it("follows a 体組成 save (its query sits under the 体組成 key) and announces the new figures once", async () => {
    fetchMock.mockImplementation(async () => json(list(70)));
    renderSection();
    expect(await screen.findByTestId("metabolism-bmr")).toHaveTextContent("1,619");
    const announce = screen.getByTestId("metabolism-announce");
    expect(announce).toHaveAttribute("role", "status");
    // Nothing is announced for the figures the card was opened with.
    expect(announce).toHaveTextContent(/^$/);
    fetchMock.mockImplementation(async () => json(list(72.4)));
    await userEvent.click(screen.getByRole("button", { name: "saved" }));
    expect(await screen.findByText("1,643")).toBeInTheDocument();
    expect(screen.getByTestId("metabolism-tdee")).toHaveTextContent("2,546 kcal/日");
    expect(announce).toHaveTextContent(/^BMR 1,643 kcal\/日・TDEE 2,546 kcal\/日$/);
    // The figure that changed is drawn anew (the changed-figure fade, DESIGN.md Motion).
    expect(screen.getByTestId("metabolism-bmr").querySelector(".ui-figure")).toHaveAttribute("data-changed", "");
  });

  it("without the BMR inputs names every missing one in field order, with one button for the weight and no links to fields", async () => {
    fetchMock.mockImplementation(async () => json(list(null)));
    renderSection({ ...PROFILE, heightCm: null, bmrSex: null });
    const missing = await screen.findByTestId("metabolism-missing");
    expect(screen.queryByTestId("metabolism-bmr")).toBeNull();
    expect(screen.queryByTestId("metabolism-tdee")).toBeNull();
    expect(within(missing).getByRole("heading")).toHaveTextContent(/^あと 身長・BMR 計算用の性別・体重 で計算できます$/);
    const links = within(section()).getAllByRole("link");
    expect(links.map((link) => [link.textContent, link.getAttribute("href"), link.className])).toEqual([["体重を記録", "/progress/body", "ui-button ui-button--secondary"]]);
    expect(section().querySelectorAll('a[href^="#"]')).toHaveLength(0);
    expectFootNotes();
  });

  it("with the weight there, offers no button: the missing inputs are the fields on this page", async () => {
    fetchMock.mockImplementation(async () => json(list(70)));
    renderSection({ ...PROFILE, heightCm: null, birthDate: null, bmrSex: null, activityFactor: null });
    const missing = await screen.findByTestId("metabolism-missing");
    const heading = within(missing).getByRole("heading");
    expect(heading).toHaveTextContent(/^あと 身長・生年月日・BMR 計算用の性別・活動係数 で計算できます$/);
    // Each item is its own unbreakable piece; the separators and the words around them are not.
    expect([...heading.querySelectorAll(".settings-metabolism__item")].map((item) => item.textContent)).toEqual(["身長", "生年月日", "BMR 計算用の性別", "活動係数"]);
    expect(within(section()).queryAllByRole("link")).toEqual([]);
  });

  it("joins the missing items as an English list", async () => {
    fetchMock.mockImplementation(async () => json(list(null)));
    renderSection({ ...PROFILE, heightCm: null, birthDate: null, bmrSex: null, activityFactor: null }, "en");
    const missing = await screen.findByTestId("metabolism-missing");
    expect(within(missing).getByRole("heading")).toHaveTextContent(/^Add height, date of birth, sex for BMR, activity factor and weight to calculate$/);
    expect(within(section()).getByRole("link", { name: "Record weight" })).toHaveAttribute("href", "/progress/body");
  });

  it("shows BMR but not TDEE without the activity factor, and names the factor", async () => {
    fetchMock.mockImplementation(async () => json(list(70)));
    renderSection({ ...PROFILE, activityFactor: null });
    expect(await screen.findByTestId("metabolism-bmr")).toHaveTextContent("1,619 kcal/日");
    expect(screen.queryByTestId("metabolism-tdee")).toBeNull();
    expect(screen.getByTestId("metabolism-basis")).toHaveTextContent(/^体重 70 kg\(2026\/11\/27 の記録\)・36 歳で計算$/);
    expect(within(screen.getByTestId("metabolism-missing")).getByRole("heading")).toHaveTextContent(/^あと 活動係数 で TDEE を計算できます$/);
    expect(within(section()).queryAllByRole("link")).toEqual([]);
    expectFootNotes();
  });

  it("says when the values cannot give a result, with the notes still there", async () => {
    fetchMock.mockImplementation(async () => json(list(20)));
    renderSection({ ...PROFILE, heightCm: 50, birthDate: "1900-01-01", bmrSex: "female" });
    expect(await screen.findByText("この値では計算できません(身長・体重・生年月日を確認してください)。")).toBeInTheDocument();
    expect(screen.queryByTestId("metabolism-bmr")).toBeNull();
    expect(screen.queryByTestId("metabolism-missing")).toBeNull();
    expectFootNotes();
  });

  it("keeps the last figures with a retry when a refetch fails", async () => {
    fetchMock.mockImplementation(async () => json(list(70)));
    renderSection();
    expect(await screen.findByTestId("metabolism-bmr")).toHaveTextContent("1,619 kcal/日");
    fetchMock.mockImplementation(async () => {
      throw new TypeError("Failed to fetch");
    });
    await userEvent.click(screen.getByRole("button", { name: "saved" }));
    expect(await screen.findByRole("button", { name: "再試行" }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByTestId("metabolism-bmr")).toHaveTextContent("1,619 kcal/日");
  });

  it("offers a retry when the latest weight cannot be read, with the notes still there", async () => {
    fetchMock.mockImplementation(async () => {
      throw new TypeError("Failed to fetch");
    });
    renderSection();
    expect(await screen.findByRole("button", { name: "再試行" }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByTestId("metabolism-bmr")).toBeNull();
    expectFootNotes();
  });
});
