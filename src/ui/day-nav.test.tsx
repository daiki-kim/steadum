// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithIntl } from "../../tests/support/render";
import { DayNav } from "./day-nav";

const href = (date: string) => `/area/${date}`;

describe("DayNav (UX-11)", () => {
  it("on today: the previous day as a link labelled with its date, the day with the today badge, next disabled with the reason", () => {
    renderWithIntl(<DayNav date="2026-06-15" previous="2026-06-14" next={null} isToday href={href} todayHref={null} />);
    const nav = screen.getByRole("navigation", { name: "日付の移動" });
    const previous = within(nav).getByRole("link", { name: "前の日(2026/06/14(日))" });
    expect(previous.getAttribute("href")).toBe("/area/2026-06-14");
    expect(previous.textContent).toContain("前の日");
    expect(within(nav).getByText("2026/06/15(月)").closest("time")?.getAttribute("datetime")).toBe("2026-06-15");
    expect(within(nav).getByText("今日")).toBeTruthy();
    const next = within(nav).getByRole("button", { name: "次の日" });
    expect((next as HTMLButtonElement).disabled).toBe(true);
    expect(next.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(next.getAttribute("aria-describedby")!)?.textContent).toBe("今日より先の日には移動できません。");
    expect(within(nav).queryByRole("link", { name: /次の日/ })).toBeNull();
    expect(screen.queryByRole("link", { name: "今日へ" })).toBeNull();
  });

  it("marks which step is which, so a narrow bar can put the day above them (FIX-12)", () => {
    const { unmount } = renderWithIntl(<DayNav date="2026-06-15" previous="2026-06-14" next={null} isToday href={href} todayHref={null} />);
    const nav = screen.getByRole("navigation", { name: "日付の移動" });
    expect(within(nav).getByRole("link", { name: /^前の日/ }).classList.contains("ui-daynav__step--previous")).toBe(true);
    expect(within(nav).getByRole("button", { name: "次の日" }).classList.contains("ui-daynav__step--next")).toBe(true);
    unmount();
    renderWithIntl(<DayNav date="2026-06-10" previous="2026-06-09" next="2026-06-11" isToday={false} href={href} todayHref="/area" />);
    const past = screen.getByRole("navigation", { name: "日付の移動" });
    expect(within(past).getByRole("link", { name: /^次の日/ }).classList.contains("ui-daynav__step--next")).toBe(true);
    expect(within(past).getByRole("link", { name: /^次の日/ }).classList.contains("ui-daynav__step--previous")).toBe(false);
  });

  it("on a past day: next is a link labelled with its date, no badge, and a way back to today", () => {
    renderWithIntl(<DayNav date="2026-06-10" previous="2026-06-09" next="2026-06-11" isToday={false} href={href} todayHref="/area" />);
    const nav = screen.getByRole("navigation", { name: "日付の移動" });
    expect(within(nav).getByRole("link", { name: "次の日(2026/06/11(木))" }).getAttribute("href")).toBe("/area/2026-06-11");
    expect(within(nav).queryByText("今日")).toBeNull();
    expect(screen.getByRole("link", { name: "今日へ" }).getAttribute("href")).toBe("/area");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows why the day is held beside the way back to today", () => {
    renderWithIntl(<DayNav date="2026-06-10" previous="2026-06-09" next="2026-06-11" isToday={false} href={href} todayHref="/area/2026-06-11" note="Held" />);
    expect(screen.getByText("Held").closest("p")?.textContent).toContain("今日へ");
  });

  it("in English, the same labels with the date (WCAG 2.5.3: the visible text comes first)", () => {
    renderWithIntl(<DayNav date="2026-06-10" previous="2026-06-09" next="2026-06-11" isToday={false} href={href} todayHref="/area" />, { locale: "en" });
    const nav = screen.getByRole("navigation", { name: "Change day" });
    expect(within(nav).getByRole("link", { name: "Previous day (2026/06/09 (Tue))" })).toBeTruthy();
    expect(within(nav).getByRole("link", { name: "Next day (2026/06/11 (Thu))" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to today" })).toBeTruthy();
  });
});
