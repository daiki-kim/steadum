// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { renderWithIntl } from "../../../tests/support/render";
import { ContributionHeatmap } from "./contribution-heatmap";

/**
 * Text, levels and links of one map (spec 11, 14). Keyboard movement, the
 * initial scroll position and tap sizes are checked in a real browser
 * (tests/e2e/heatmap).
 */

const TODAY = "2026-11-29"; // Sunday

function grid() {
  return screen.getByRole("grid");
}

function cell(date: string) {
  return grid().querySelector<HTMLAnchorElement>(`a[data-date="${date}"]`)!;
}

describe("ContributionHeatmap", () => {
  it("has one link per day of the 53 weeks, each to its own dated screen", () => {
    renderWithIntl(<ContributionHeatmap kind="workouts" today={TODAY} days={[]} />);
    const links = within(grid()).getAllByRole("link", { hidden: true });
    expect(links).toHaveLength(52 * 7 + 1);
    expect(cell(TODAY).getAttribute("href")).toBe(`/workouts/${TODAY}`);
    expect(cell("2025-11-30").getAttribute("href")).toBe("/workouts/2025-11-30");
  });

  it("meal cells link to the meal screen of the day", () => {
    renderWithIntl(<ContributionHeatmap kind="meals" today={TODAY} days={[]} />);
    expect(cell("2026-11-03").getAttribute("href")).toBe("/meals/2026-11-03");
  });

  it("names every cell with its date and count, and shades it by the spec levels", () => {
    renderWithIntl(
      <ContributionHeatmap
        kind="workouts"
        today={TODAY}
        days={[
          { date: "2026-11-02", count: 4, level: 1 },
          { date: "2026-11-03", count: 13, level: 4 },
        ]}
      />,
    );
    expect(cell("2026-11-02")).toHaveAccessibleName("2026年11月2日月曜日: 本番セット\u00a04\u00a0件");
    expect(cell("2026-11-02").dataset.level).toBe("1");
    expect(cell("2026-11-03")).toHaveAccessibleName("2026年11月3日火曜日: 本番セット\u00a013\u00a0件");
    expect(cell("2026-11-03").dataset.level).toBe("4");
    expect(cell("2026-11-04")).toHaveAccessibleName("2026年11月4日水曜日: 記録なし");
    expect(cell("2026-11-04").dataset.level).toBe("0");
  });

  it("a day with cardio names its working sets and its cardio minutes, not cardio as 本番セット (WK-5)", () => {
    renderWithIntl(
      <ContributionHeatmap
        kind="workouts"
        today={TODAY}
        days={[
          { date: "2026-11-02", count: 4, level: 1 },
          // 3 sets and 72 min of cardio (8 set-equivalents): level 3 as spec 11.2.
          { date: "2026-11-03", count: 11, level: 3, cardio: { strengthSets: 3, cardioSeconds: 4320 } },
          // Cardio alone, 61 min 29 s: the minutes round to the nearest.
          { date: "2026-11-05", count: 7, level: 2, cardio: { strengthSets: 0, cardioSeconds: 3689 } },
          // Under half a minute still reads 1 minute, never 0.
          { date: "2026-11-06", count: 1, level: 1, cardio: { strengthSets: 0, cardioSeconds: 20 } },
        ]}
      />,
    );
    expect(cell("2026-11-02")).toHaveAccessibleName("2026年11月2日月曜日: 本番セット\u00a04\u00a0件");
    expect(cell("2026-11-03")).toHaveAccessibleName("2026年11月3日火曜日: 本番セット\u00a03\u00a0件 · 有酸素\u00a072\u00a0分");
    expect(cell("2026-11-03").dataset.level).toBe("3");
    expect(cell("2026-11-05")).toHaveAccessibleName("2026年11月5日木曜日: 有酸素\u00a061\u00a0分");
    expect(cell("2026-11-06")).toHaveAccessibleName("2026年11月6日金曜日: 有酸素\u00a01\u00a0分");
    const rows = screen.getAllByRole("row").map((row) => row.textContent);
    expect(rows).toContain("2026/11/03(火)本番セット\u00a03\u00a0件\u00a0· 有酸素\u00a072\u00a0分");
    expect(rows).toContain("2026/11/02(月)本番セット\u00a04\u00a0件");
  });

  it("in English, a day with cardio reads its minutes of cardio", () => {
    renderWithIntl(
      <ContributionHeatmap kind="workouts" today={TODAY} days={[{ date: "2026-11-03", count: 9, level: 3, cardio: { strengthSets: 1, cardioSeconds: 4320 } }, { date: "2026-11-05", count: 7, level: 2, cardio: { strengthSets: 0, cardioSeconds: 3660 } }]} />,
      { locale: "en" },
    );
    expect(cell("2026-11-03")).toHaveAccessibleName("Tuesday, November 3, 2026: 1\u00a0working\u00a0set · 72\u00a0min\u00a0cardio");
    expect(cell("2026-11-05")).toHaveAccessibleName("Thursday, November 5, 2026: 61\u00a0min\u00a0cardio");
  });

  it("is one tab stop: only today's cell is in the tab order at first", () => {
    renderWithIntl(<ContributionHeatmap kind="workouts" today={TODAY} days={[]} />);
    const tabbable = grid().querySelectorAll('a[tabindex="0"]');
    expect(tabbable).toHaveLength(1);
    expect(tabbable[0]).toBe(cell(TODAY));
    expect(grid()).toHaveAccessibleName("ワークアウトの継続(直近 53 週)");
    expect(grid()).toHaveAccessibleDescription(/矢印キーで日を移動/);
  });

  it("moves the tab stop back to the new today when today changes (e.g. after midnight)", async () => {
    const user = userEvent.setup();
    const { rerender } = renderWithIntl(<ContributionHeatmap kind="workouts" today={TODAY} days={[]} />);
    cell(TODAY).focus();
    await user.keyboard("{ArrowLeft}");
    expect(cell("2026-11-22")).toHaveAttribute("tabindex", "0");

    rerender(<ContributionHeatmap kind="workouts" today="2026-11-30" days={[]} />);
    expect(grid().querySelectorAll('a[tabindex="0"]')).toHaveLength(1);
    expect(cell("2026-11-30")).toHaveAttribute("tabindex", "0");
    expect(screen.getByTestId("heatmap-workouts-detail")).toHaveTextContent("2026/11/30(月)");
  });

  it("writes the selected day out under the map, today first, then the hovered cell", async () => {
    const user = userEvent.setup();
    renderWithIntl(<ContributionHeatmap kind="meals" today={TODAY} days={[{ date: "2026-11-20", count: 3, level: 3 }]} />);
    const detail = screen.getByTestId("heatmap-meals-detail");
    expect(detail).toHaveTextContent("2026/11/29(日): 記録なし");
    await user.hover(cell("2026-11-20"));
    expect(detail).toHaveTextContent("2026/11/20(金): 食事 3 区分を記録");
  });

  it("shows the legend in words and lists the days with records as a table, newest first", () => {
    renderWithIntl(
      <ContributionHeatmap
        kind="workouts"
        today={TODAY}
        days={[
          { date: "2026-10-01", count: 6, level: 2 },
          { date: "2026-11-01", count: 2, level: 1 },
        ]}
      />,
    );
    const legend = screen.getByRole("list", { name: "濃さの目安" });
    expect(within(legend).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "記録なし",
      "1〜4 セット",
      "5〜8 セット",
      "9〜12 セット",
      "13 セット以上",
    ]);
    expect(screen.getByText("数値で見る(記録のある日 2 日)")).toBeInTheDocument();
    const table = screen.getByRole("table", { hidden: true });
    const rows = within(table).getAllByRole("row", { hidden: true }).slice(1);
    expect(rows.map((row) => row.textContent)).toEqual(["2026/11/01(日)本番セット\u00a02\u00a0件", "2026/10/01(木)本番セット\u00a06\u00a0件"]);
    expect(within(rows[0]!).getByRole("link", { hidden: true }).getAttribute("href")).toBe("/workouts/2026-11-01");
  });

  it("with no records offers the next step as a button, without an explanation (UX-4)", () => {
    renderWithIntl(<ContributionHeatmap kind="meals" today={TODAY} days={[]} />);
    expect(screen.queryByText(/食品を記録すると/)).toBeNull();
    expect(screen.getByRole("link", { name: "食事を記録する" }).getAttribute("href")).toBe("/meals");
    expect(screen.queryByRole("table", { hidden: true })).toBeNull();
  });

  it("in English, with plural units", () => {
    renderWithIntl(
      <ContributionHeatmap
        kind="workouts"
        today={TODAY}
        days={[
          { date: "2026-11-02", count: 1, level: 1 },
          { date: "2026-11-03", count: 5, level: 2 },
        ]}
      />,
      { locale: "en" },
    );
    expect(cell("2026-11-02")).toHaveAccessibleName("Monday, November 2, 2026: 1\u00a0working\u00a0set");
    expect(cell("2026-11-03")).toHaveAccessibleName("Tuesday, November 3, 2026: 5\u00a0working\u00a0sets");
    expect(cell("2026-11-04")).toHaveAccessibleName("Wednesday, November 4, 2026: no records");
    expect(grid()).toHaveAccessibleName("Workout consistency (last 53 weeks)");
    expect(screen.getByTestId("heatmap-workouts-detail")).toHaveTextContent("2026/11/29 (Sun): no records");
    expect(screen.getByText("Show as numbers (2 days with records)")).toBeInTheDocument();
  });
});
