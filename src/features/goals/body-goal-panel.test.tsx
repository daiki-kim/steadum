// @vitest-environment jsdom
import { useQueryClient } from "@tanstack/react-query";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppDataProvider } from "@/client/provider";
import { BODY_QUERY_KEY } from "@/features/body";
import type { BodyGoalsView } from "@/shared/goals";

import { renderWithIntl } from "../../../tests/support/render";
import { BodyGoalPanel } from "./body-goal-panel";

const VIEW: BodyGoalsView = {
  today: "2026-06-10",
  current: { weight: { date: "2026-06-09", value: 70.5 }, bodyFat: { date: "2026-06-01", value: 19 } },
  active: {
    id: "00000000-0000-4000-8000-000000000001",
    targetWeightKg: 68,
    targetBodyFatPercent: 15,
    deadline: null,
    status: "active",
    startWeightKg: 72,
    startBodyFatPercent: 20,
    startedAt: "2026-05-01T00:00:00.000Z",
    startedOn: "2026-05-01",
    endedAt: null,
    endedOn: null,
    version: 1,
  },
  past: [],
};

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const fetchMock = vi.fn(async () => json(VIEW));

beforeEach(() => {
  sessionStorage.clear();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Invalidates what a body composition save invalidates. */
function BodySaved() {
  const queryClient = useQueryClient();
  return (
    <button type="button" onClick={() => void queryClient.invalidateQueries({ queryKey: [...BODY_QUERY_KEY] })}>
      saved
    </button>
  );
}

function renderPanel() {
  return renderWithIntl(
    <AppDataProvider owner="user-a">
      <BodyGoalPanel />
      <BodySaved />
    </AppDataProvider>,
  );
}

describe("BodyGoalPanel", () => {
  it("shows the record date of each current value and the start date of the start values", async () => {
    fetchMock.mockImplementation(async () => json(VIEW));
    renderPanel();
    const weight = await screen.findByTestId("goal-series-weight");
    expect(within(weight).getByTestId("goal-current")).toHaveTextContent("70.5 kg");
    expect(within(weight).getByTestId("goal-current-date")).toHaveTextContent("2026/06/09 の記録");
    expect(within(weight).getByTestId("goal-start-date")).toHaveTextContent("2026/05/01 開始時点");
    const bodyFat = screen.getByTestId("goal-series-body-fat");
    expect(within(bodyFat).getByTestId("goal-current-date")).toHaveTextContent("2026/06/01 の記録");
  });

  it("omits the dates where there is no value", async () => {
    fetchMock.mockImplementation(async () =>
      json({ ...VIEW, current: { weight: null, bodyFat: null }, active: { ...VIEW.active!, startWeightKg: null, startBodyFatPercent: null } }),
    );
    renderPanel();
    const weight = await screen.findByTestId("goal-series-weight");
    expect(within(weight).queryByTestId("goal-current-date")).toBeNull();
    expect(within(weight).queryByTestId("goal-start-date")).toBeNull();
  });

  it("refreshes after a 体組成 save, and says so with a retry when that refresh fails (keeping the last figures)", async () => {
    fetchMock.mockImplementation(async () => json(VIEW));
    renderPanel();
    await screen.findByTestId("goal-series-weight");

    fetchMock.mockImplementation(async () => json({ ...VIEW, current: { ...VIEW.current, weight: { date: "2026-06-10", value: 69 } } }));
    await userEvent.click(screen.getByRole("button", { name: "saved" }));
    expect(await screen.findByText("69 kg")).toBeInTheDocument();

    fetchMock.mockImplementation(async () => {
      throw new TypeError("Failed to fetch");
    });
    await userEvent.click(screen.getByRole("button", { name: "saved" }));
    const alert = await screen.findByRole("alert", {}, { timeout: 5000 });
    expect(alert).toHaveTextContent("表示できません");
    expect(screen.getByText("69 kg")).toBeInTheDocument();

    fetchMock.mockImplementation(async () => json(VIEW));
    await userEvent.click(within(alert).getByRole("button", { name: "再試行" }));
    expect(await screen.findByText("70.5 kg")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("BodyGoalPanel variant=compact (the Today screen, B-042)", () => {
  function renderCompact() {
    return renderWithIntl(
      <AppDataProvider owner="user-a">
        <BodyGoalPanel variant="compact" />
        <BodySaved />
      </AppDataProvider>,
    );
  }

  it("shows only 現在 (with its record date), 目標まで and the 期限 of each series", async () => {
    // The deadline counts from the browser's today (useOwnerToday), so pin the clock to the view's day.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-10T12:00:00+09:00"));
    fetchMock.mockImplementation(async () => json({ ...VIEW, active: { ...VIEW.active!, deadline: "2026-06-20" } }));
    renderCompact();
    const weight = await screen.findByTestId("goal-series-weight");
    expect(within(weight).getByTestId("goal-current")).toHaveTextContent("70.5 kg");
    expect(within(weight).getByTestId("goal-current-date")).toHaveTextContent("2026/06/09 の記録");
    expect(within(weight).getByTestId("goal-to-target")).toHaveTextContent("-2.5 kg");
    expect(within(weight).queryByTestId("goal-start")).toBeNull();
    expect(within(weight).queryByTestId("goal-since-start")).toBeNull();
    const bodyFat = screen.getByTestId("goal-series-body-fat");
    expect(within(bodyFat).getByTestId("goal-current-date")).toHaveTextContent("2026/06/01 の記録");
    expect(within(bodyFat).getByTestId("goal-to-target")).toHaveTextContent("-4 %");
    expect(screen.getByTestId("goal-deadline")).toHaveTextContent("2026/06/20(あと 10 日)");
    expect(screen.getByRole("link", { name: "目標を見る" })).toHaveAttribute("href", "/progress/goals");
  });

  it("without an active goal, says so and links to setting one", async () => {
    fetchMock.mockImplementation(async () => json({ ...VIEW, active: null }));
    renderCompact();
    expect(await screen.findByText("進行中の目標はありません")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "目標を設定する" })).toHaveAttribute("href", "/progress/goals");
  });

  it("keeps the last figures and shows Unavailable with a retry when a refetch fails", async () => {
    fetchMock.mockImplementation(async () => json(VIEW));
    renderCompact();
    await screen.findByTestId("goal-series-weight");
    fetchMock.mockImplementation(async () => {
      throw new TypeError("Failed to fetch");
    });
    await userEvent.click(screen.getByRole("button", { name: "saved" }));
    const alert = await screen.findByRole("alert", {}, { timeout: 5000 });
    expect(alert).toHaveTextContent("表示できません");
    expect(within(screen.getByTestId("goal-series-weight")).getByTestId("goal-current")).toHaveTextContent("70.5 kg");
    fetchMock.mockImplementation(async () => json(VIEW));
    await userEvent.click(within(alert).getByRole("button", { name: "再試行" }));
    await vi.waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});
