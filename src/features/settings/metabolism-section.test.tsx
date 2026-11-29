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

function renderSection(profile: Profile = PROFILE) {
  return renderWithIntl(
    <AppDataProvider owner="user-a">
      <MetabolismSection profile={profile} />
      <BodySaved />
    </AppDataProvider>,
  );
}

describe("MetabolismSection (spec 10, 15)", () => {
  it("reads only the newest 体組成 record and shows BMR / TDEE with what they came from", async () => {
    fetchMock.mockImplementation(async () => json(list(70)));
    renderSection();
    expect(await screen.findByTestId("metabolism-bmr")).toHaveTextContent("1,619 kcal/日");
    expect(screen.getByTestId("metabolism-tdee")).toHaveTextContent("2,509 kcal/日");
    expect(screen.getByTestId("metabolism-basis")).toHaveTextContent("体重 70 kg(2026年11月27日 の記録)・身長 175 cm・36 歳・男性・活動係数 1.55");
    expect(String(fetchMock.mock.calls[0]![0])).toBe("/api/v1/body-records?limit=1");
    expect(screen.getByText(/栄養目標には自動で反映しません/)).toBeInTheDocument();
    expect(screen.getByText(/医療診断・治療・専門家の助言の代わりではありません/)).toBeInTheDocument();
  });

  it("follows a 体組成 save (its query sits under the 体組成 key)", async () => {
    fetchMock.mockImplementation(async () => json(list(70)));
    renderSection();
    expect(await screen.findByTestId("metabolism-bmr")).toHaveTextContent("1,619");
    fetchMock.mockImplementation(async () => json(list(72.4)));
    await userEvent.click(screen.getByRole("button", { name: "saved" }));
    expect(await screen.findByText("1,643 kcal/日")).toBeInTheDocument();
    expect(screen.getByTestId("metabolism-tdee")).toHaveTextContent("2,546 kcal/日");
  });

  it("calculates nothing without the BMR inputs and links to each missing one", async () => {
    fetchMock.mockImplementation(async () => json(list(null)));
    renderSection({ ...PROFILE, heightCm: null, bmrSex: null });
    const missing = await screen.findByTestId("metabolism-missing");
    expect(screen.queryByTestId("metabolism-bmr")).toBeNull();
    expect(screen.queryByTestId("metabolism-tdee")).toBeNull();
    const links = within(missing).getAllByRole("link");
    expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["身長を入力する", "#settings-height-cm"],
      ["BMR 計算用の性別を選ぶ", "#settings-bmr-sex"],
      ["体組成(体重)を記録する", "/progress/body"],
    ]);
  });

  it("shows BMR but not TDEE without the activity factor", async () => {
    fetchMock.mockImplementation(async () => json(list(70)));
    renderSection({ ...PROFILE, activityFactor: null });
    expect(await screen.findByTestId("metabolism-bmr")).toHaveTextContent("1,619 kcal/日");
    expect(screen.queryByTestId("metabolism-tdee")).toBeNull();
    expect(within(screen.getByTestId("metabolism-missing")).getByRole("link", { name: "活動係数を入力する" })).toHaveAttribute("href", "#settings-activity-factor");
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

  it("offers a retry when the latest weight cannot be read", async () => {
    fetchMock.mockImplementation(async () => {
      throw new TypeError("Failed to fetch");
    });
    renderSection();
    expect(await screen.findByRole("button", { name: "再試行" }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByTestId("metabolism-bmr")).toBeNull();
  });
});
