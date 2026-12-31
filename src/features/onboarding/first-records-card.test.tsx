// @vitest-environment jsdom
import { act, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { catalogs } from "@/i18n/messages";
import type { FirstRecords, LogFocus } from "@/shared/onboarding";

import { FirstRecordsCard, type FirstRecordsCardProps } from "./first-records-card";
import type { MutationRequest } from "@/client/mutation-queue";

import { changesFirstRecords } from "./first-records-query";

/**
 * ONB-7: Today's 最初の記録 card. Rows follow the stored focus, their state comes from the
 * server's pair, the text carries the state, and E5 (the Pulse line drawing) plays only when the card becomes
 * complete after its mount read has settled; a card that mounts complete is drawn at rest. The frames are CSS and
 * are measured in a real browser (tests/e2e/today/first-records.spec.ts).
 */

function motion(reduce: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({ matches: reduce && query === "(prefers-reduced-motion: reduce)", media: query, addEventListener() {}, removeEventListener() {} })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const NONE: FirstRecords = { workouts: false, meals: false };
const BOTH: FirstRecords = { workouts: true, meals: true };

function wrap(locale: "ja" | "en") {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <NextIntlClientProvider locale={locale} messages={catalogs[locale]} timeZone="Asia/Tokyo">
        {children}
      </NextIntlClientProvider>
    );
  };
}

function renderCard(props: Partial<FirstRecordsCardProps> = {}, locale: "ja" | "en" = "ja") {
  const onDismiss = vi.fn();
  const all: FirstRecordsCardProps = { focus: null, records: NONE, settled: true, onDismiss, ...props };
  const view = render(<FirstRecordsCard {...all} />, { wrapper: wrap(locale) });
  return { ...view, onDismiss, rerenderWith: (next: Partial<FirstRecordsCardProps>) => view.rerender(<FirstRecordsCard {...all} {...next} />) };
}

const card = () => screen.getByRole("region", { name: /^(最初の記録|First records)$/ });
const rows = () => within(card()).getAllByRole("listitem");
const pulse = (container: HTMLElement) => container.querySelector("svg.ui-pulse");

describe("FirstRecordsCard rows", () => {
  const cases: [LogFocus | null, string[]][] = [
    ["workouts", ["ワークアウト"]],
    ["meals", ["食事"]],
    ["both", ["ワークアウト", "食事"]],
    [null, ["ワークアウト", "食事"]],
  ];
  for (const [focus, labels] of cases) {
    it(`focus ${String(focus)}: ${labels.length} row(s), workout first`, () => {
      motion(false);
      renderCard({ focus });
      expect(rows().map((row) => row.querySelector(".onb-first__label")?.textContent)).toEqual(labels);
      expect(within(card()).getByText(`0 / ${labels.length}`)).toBeTruthy();
    });
  }

  it("a done row says 記録済み with ✓ and sits in its area's accent; an undone one says 未記録 with no ✓", () => {
    motion(false);
    renderCard({ focus: "both", records: { workouts: false, meals: true } });
    const [workout, meal] = rows();
    expect(workout!.textContent).toBe("–ワークアウト未記録");
    expect(workout!.hasAttribute("data-done")).toBe(false);
    expect(meal!.textContent).toBe("✓食事記録済み");
    expect(meal!.hasAttribute("data-done")).toBe(true);
    // The mark is decoration: the words carry the state.
    for (const row of [workout!, meal!]) expect(row.querySelector(".onb-first__mark")!.getAttribute("aria-hidden")).toBe("true");
    expect(meal!.classList.contains("ui-area--meal")).toBe(true);
    expect(workout!.classList.contains("ui-area--meal")).toBe(false);
    expect(within(card()).getByText("1 / 2")).toBeTruthy();
  });

  it("reads its state from the pair, not from the focus: a meal record does not count for a workouts card", () => {
    motion(false);
    renderCard({ focus: "workouts", records: { workouts: false, meals: true } });
    expect(rows().map((row) => row.textContent)).toEqual(["–ワークアウト未記録"]);
    expect(within(card()).getByText("0 / 1")).toBeTruthy();
    expect(within(card()).queryAllByRole("button")).toHaveLength(0);
  });

  it("en: the same rows and words", () => {
    motion(false);
    renderCard({ focus: null, records: { workouts: true, meals: false } }, "en");
    expect(rows().map((row) => row.textContent)).toEqual(["✓WorkoutsLogged", "–MealsNot logged"]);
    expect(within(card()).getByText("1 / 2")).toBeTruthy();
  });
});

describe("FirstRecordsCard complete", () => {
  it("incomplete: no button at all, and the polite live region is there, empty", () => {
    motion(false);
    renderCard({ focus: "both", records: { workouts: true, meals: false } });
    expect(within(card()).queryAllByRole("button")).toHaveLength(0);
    const status = within(card()).getByRole("status");
    expect(status.textContent).toBe("");
  });

  it("complete: the phrase in the live region, the 120px line and 閉じる as the one button, named with its visible word", () => {
    motion(false);
    const { container, onDismiss } = renderCard({ focus: "both", records: BOTH });
    expect(within(card()).getByRole("status").textContent).toBe("最初の記録がそろいました");
    expect(pulse(container)!.getAttribute("width")).toBe("120");
    const buttons = within(card()).getAllByRole("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.textContent).toBe("閉じる");
    expect(buttons[0]!.getAttribute("aria-label")).toBe("最初の記録を閉じる");
    act(() => buttons[0]!.click());
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("en: the phrase and Dismiss", () => {
    motion(false);
    renderCard({ focus: "meals", records: { workouts: false, meals: true } }, "en");
    expect(within(card()).getByRole("status").textContent).toBe("Your first records are in.");
    expect(within(card()).getByRole("button").getAttribute("aria-label")).toBe("Dismiss first records");
    expect(within(card()).getByRole("button").textContent).toBe("Dismiss");
  });
});

describe("FirstRecordsCard E5 (first-records-complete)", () => {
  it("a card that mounts complete shows the line drawn: no play", () => {
    motion(false);
    const { container } = renderCard({ focus: "both", records: BOTH });
    expect(pulse(container)!.hasAttribute("data-play")).toBe(false);
  });

  it("plays when it becomes complete while mounted, after its mount read settled", () => {
    motion(false);
    const view = renderCard({ focus: "both", records: { workouts: true, meals: false } });
    expect(pulse(view.container)).toBeNull();
    view.rerenderWith({ records: BOTH });
    expect(pulse(view.container)!.hasAttribute("data-play")).toBe(true);
    expect(within(card()).getByRole("status").textContent).toBe("最初の記録がそろいました");
  });

  it("does not play when the mount read itself brings the completion (a re-fetch, not the user's step)", () => {
    motion(false);
    const view = renderCard({ focus: "both", records: { workouts: false, meals: true }, settled: false });
    view.rerenderWith({ records: BOTH, settled: true });
    expect(pulse(view.container)!.hasAttribute("data-play")).toBe(false);
    // A later change keeps it drawn at rest: nothing replays on a re-render.
    view.rerenderWith({ records: BOTH, settled: true, focus: "both" });
    expect(pulse(view.container)!.hasAttribute("data-play")).toBe(false);
  });

  it("does not play under reduced motion, even when it becomes complete while mounted", () => {
    motion(true);
    const view = renderCard({ focus: "meals", records: NONE });
    view.rerenderWith({ records: { workouts: false, meals: true } });
    expect(pulse(view.container)!.hasAttribute("data-play")).toBe(false);
    expect(within(card()).getByRole("status").textContent).toBe("最初の記録がそろいました");
  });
});

describe("FirstRecordsCard pending (a read under way after the user's own record landed elsewhere)", () => {
  it("shows the areas but no state, no mark and no count: never a 未記録 that may be wrong", () => {
    motion(false);
    renderCard({ focus: "both", records: NONE, settled: false, pending: true });
    expect(card().getAttribute("aria-busy")).toBe("true");
    expect(rows().map((row) => row.textContent)).toEqual(["ワークアウト", "食事"]);
    expect(card().querySelector(".onb-first__count")!.textContent).toBe("");
    expect(card().querySelector(".onb-first__count .ui-loading__spinner")!.getAttribute("aria-hidden")).toBe("true");
    expect(card().textContent).not.toContain("未記録");
  });

  it("keeps the complete state's room only when the answer can complete the card (every other row done)", () => {
    motion(false);
    const view = renderCard({ focus: "both", records: NONE, settled: false, pending: true });
    expect(card().querySelector(".onb-first__reserve")).toBeNull();
    view.rerenderWith({ records: { workouts: false, meals: true } });
    expect(card().querySelector(".onb-first__reserve")).not.toBeNull();
    view.rerenderWith({ focus: null, records: NONE });
    expect(card().querySelector(".onb-first__reserve")).toBeNull();
  });

  it("shows no spinner once the answer is in", () => {
    motion(false);
    renderCard({ focus: "both", records: NONE, settled: true });
    expect(card().querySelector(".ui-loading__spinner")).toBeNull();
    expect(card().hasAttribute("aria-busy")).toBe(false);
  });

  it("keeps the complete state's room unseen: out of the accessibility tree and the tab order, no live text", () => {
    motion(false);
    renderCard({ focus: "workouts", records: NONE, settled: false, pending: true });
    const reserve = card().querySelector(".onb-first__reserve")!;
    expect(reserve.getAttribute("aria-hidden")).toBe("true");
    expect(reserve.hasAttribute("inert")).toBe(true);
    expect(reserve.querySelector(".onb-first__complete svg.ui-pulse")).not.toBeNull();
    expect(reserve.querySelector(".onb-first__actions button")).not.toBeNull();
    expect(within(card()).queryAllByRole("button")).toHaveLength(0);
    expect(within(card()).getByRole("status").textContent).toBe("");
  });

  it("the answer fills it in at rest: a completion the read brings plays no moment, and the reserve goes", () => {
    motion(false);
    const view = renderCard({ focus: "workouts", records: NONE, settled: false, pending: true });
    view.rerenderWith({ records: { workouts: true, meals: false }, settled: true, pending: false });
    expect(rows().map((row) => row.textContent)).toEqual(["✓ワークアウト記録済み"]);
    expect(within(card()).getByRole("status").textContent).toBe("最初の記録がそろいました");
    expect(pulse(view.container)!.hasAttribute("data-play")).toBe(false);
    expect(card().querySelector(".onb-first__reserve")).toBeNull();
    expect(card().hasAttribute("aria-busy")).toBe(false);
  });
});

describe("changesFirstRecords (the changes that re-read the pair app-wide)", () => {
  const S = "/api/v1/workout-sessions";
  it("names the changes that can make or remove a first record", () => {
    const flips: MutationRequest[] = [
      { method: "POST", path: S, body: {} },
      { method: "PATCH", path: `${S}/0b1c`, body: { version: 3, status: "completed" } },
      { method: "DELETE", path: `${S}/0b1c`, body: { version: 4 } },
      { method: "POST", path: "/api/v1/food-entries", body: {} },
      { method: "DELETE", path: "/api/v1/food-entries/3d", body: { version: 1 } },
      { method: "POST", path: "/api/v1/custom-menus/5e/food-entries", body: {} },
    ];
    for (const request of flips) expect(changesFirstRecords(request), `${request.method} ${request.path}`).toBe(true);
  });

  it("leaves out a session's autosaves, an entry's edit and changes elsewhere", () => {
    const keeps: MutationRequest[] = [
      { method: "PATCH", path: `${S}/0b1c`, body: { version: 3, exerciseOrder: ["a"] } },
      { method: "PATCH", path: `${S}/0b1c`, body: { version: 3, notes: "completed" } },
      { method: "POST", path: `${S}/0b1c/exercises`, body: {} },
      { method: "POST", path: `${S}/0b1c/exercises/9f/sets`, body: {} },
      { method: "PATCH", path: `${S}/0b1c/exercises/9f/sets/7a`, body: {} },
      { method: "DELETE", path: `${S}/0b1c/exercises/9f/sets/7a`, body: {} },
      { method: "PATCH", path: "/api/v1/food-entries/3d", body: {} },
      { method: "POST", path: "/api/v1/custom-menus", body: {} },
      { method: "PATCH", path: "/api/v1/body-records/2026-06-15", body: {} },
      { method: "POST", path: "/api/v1/onboarding/hints", body: {} },
    ];
    for (const request of keeps) expect(changesFirstRecords(request), `${request.method} ${request.path}`).toBe(false);
  });
});
