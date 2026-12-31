// @vitest-environment jsdom
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { contributionLevel } from "@/shared/contributions";

import { renderWithIntl } from "../../../../tests/support/render";
import { TryMealStep } from "./try-meal";
import { TryWorkoutStep } from "./try-workout";

/*
 * ONB-6: the try-it samples (spec 4.5 steps 2–3). Local state only: each press adds a sample row, moves today's
 * square by the map's own level rule (the function the server's contributions use, spied on here, never a copy)
 * and updates the caption; nothing is saved or sent (the E2E in tests/e2e/onboarding/try-it.spec.ts watches the
 * network). Motion itself is measured in a real browser; here only the marks that start it.
 */

vi.mock("@/shared/contributions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/shared/contributions")>();
  return { ...actual, contributionLevel: vi.fn(actual.contributionLevel) };
});

const TODAY = "2026-06-15";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-06-15T19:30:00+09:00"));
  // jsdom lays nothing out: report a 400px preview so the fitted map renders its squares.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly report: ResizeObserverCallback) {}
      observe(target: Element) {
        this.report([{ target, contentRect: { width: 400 } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })),
  );
  vi.mocked(contributionLevel).mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const todayMark = (container: HTMLElement) => container.querySelector<HTMLElement>(".ui-grid__mark[data-today]")!;
const rows = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>(".onb-try__rows > li")];
const caption = () => screen.getByRole("status");

describe("TryWorkoutStep", () => {
  it("starts with no set: today's square empty (level 0) and the caption 「記録なし」", () => {
    const { container } = renderWithIntl(<TryWorkoutStep today={TODAY} />);
    expect(rows(container)).toHaveLength(0);
    expect(todayMark(container).getAttribute("data-date")).toBe(TODAY);
    expect(todayMark(container).getAttribute("data-level")).toBe("0");
    expect(todayMark(container).hasAttribute("data-changed")).toBe(false);
    expect(caption().textContent).toBe("今日 記録なし");
  });

  it("appends a set per press with the list-insert mark, and moves today's square by the shared rule: the first press to level 1, 5 sets level 2", () => {
    const { container } = renderWithIntl(<TryWorkoutStep today={TODAY} />);
    const add = screen.getByRole("button", { name: "セットを追加" });
    const seen: { level: string; caption: string }[] = [];
    for (let press = 1; press <= 5; press += 1) {
      fireEvent.click(add);
      seen.push({ level: todayMark(container).getAttribute("data-level")!, caption: caption().textContent! });
    }
    expect(seen).toEqual([
      { level: "1", caption: "今日 1〜4 セット" },
      { level: "1", caption: "今日 1〜4 セット" },
      { level: "1", caption: "今日 1〜4 セット" },
      { level: "1", caption: "今日 1〜4 セット" },
      { level: "2", caption: "今日 5〜8 セット" },
    ]);
    expect(rows(container).map((row) => row.textContent)).toEqual(["160 kg × 8", "260 kg × 8", "360 kg × 8", "460 kg × 8", "560 kg × 8"]);
    expect(rows(container).every((row) => row.hasAttribute("data-entered"))).toBe(true);
    expect(todayMark(container).hasAttribute("data-changed")).toBe(true);
    // The level comes from the map's own function, with the set count as its input.
    expect(vi.mocked(contributionLevel).mock.calls).toEqual(expect.arrayContaining([["workouts", 0], ["workouts", 1], ["workouts", 4], ["workouts", 5]]));
    expect(contributionLevel("workouts", 0)).toBe(0);
    for (const sets of [1, 2, 3, 4]) expect(contributionLevel("workouts", sets)).toBe(1);
    expect(contributionLevel("workouts", 5)).toBe(2);
  });

  it("at 5 sets keeps the button, focusable and labelled the same, as aria-disabled; a further press adds nothing", () => {
    const { container } = renderWithIntl(<TryWorkoutStep today={TODAY} />);
    const add = screen.getByRole("button", { name: "セットを追加" });
    for (let press = 1; press <= 4; press += 1) fireEvent.click(add);
    expect(add.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(add);
    expect(add.getAttribute("aria-disabled")).toBe("true");
    expect(add.hasAttribute("disabled")).toBe(false);
    expect(add.textContent).toBe("＋ セットを追加");
    fireEvent.click(add);
    expect(rows(container)).toHaveLength(5);
  });

  it("is a sample: the Sample chip, no save state on its rows, and the caption a polite live region from the first render", () => {
    const { container } = renderWithIntl(<TryWorkoutStep today={TODAY} />);
    expect(within(container.querySelector(".onb-preview__head")!).getByText("見本")).toBeTruthy();
    expect(container.querySelectorAll("[role=status]")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "セットを追加" }));
    expect(container.querySelector(".ui-save-status")).toBeNull();
    expect(container.querySelectorAll("[role=status]")).toHaveLength(1);
    expect(caption().getAttribute("aria-live") ?? "polite").toBe("polite");
  });

  it("starts over when it is shown again", () => {
    const first = renderWithIntl(<TryWorkoutStep today={TODAY} />);
    fireEvent.click(screen.getByRole("button", { name: "セットを追加" }));
    expect(rows(first.container)).toHaveLength(1);
    first.unmount();
    const again = renderWithIntl(<TryWorkoutStep today={TODAY} />);
    expect(rows(again.container)).toHaveLength(0);
    expect(todayMark(again.container).getAttribute("data-level")).toBe("0");
  });

  it("writes the English labels", () => {
    const { container } = renderWithIntl(<TryWorkoutStep today={TODAY} />, { locale: "en" });
    const add = screen.getByRole("button", { name: "Add set" });
    expect(caption().textContent).toBe("Today No records");
    fireEvent.click(add);
    expect(caption().textContent).toBe("Today 1–4 sets");
    for (let press = 2; press <= 5; press += 1) fireEvent.click(add);
    expect(caption().textContent).toBe("Today 5–8 sets");
    expect(add.textContent).toBe("＋ Add set");
    expect(within(container.querySelector(".onb-preview__head")!).getByText("Sample")).toBeTruthy();
  });
});

const tiles = (container: HTMLElement) =>
  Object.fromEntries([...container.querySelectorAll<HTMLElement>(".onb-try__tile")].map((tile) => [tile.dataset.nutrient, tile.querySelector("dd")!.textContent]));

describe("TryMealStep", () => {
  it("starts with breakfast not logged, the tiles at zero, today's square empty and the nutrition note", () => {
    const { container } = renderWithIntl(<TryMealStep today={TODAY} />);
    expect(container.querySelector(".onb-preview__head")!.textContent).toBe("朝食 · 未記録見本");
    expect(rows(container)).toHaveLength(0);
    expect(tiles(container)).toEqual({ calories: "0 kcal", proteinG: "0 g", fatG: "0 g", carbG: "0 g" });
    expect(todayMark(container).getAttribute("data-level")).toBe("0");
    expect(caption().textContent).toBe("今日 記録なし");
    expect(screen.getByText("栄養値は参考情報です(診断・治療・助言に代わらず、完全性や適合も保証しません)。")).toBeTruthy();
    expect(screen.getByRole("button", { name: "オートミールを追加" }).textContent).toBe("＋ オートミールを追加");
  });

  it("adds through breakfast, lunch, dinner and snack, summing the tiles, with today's square at levels 1–4", () => {
    const { container } = renderWithIntl(<TryMealStep today={TODAY} />);
    const add = screen.getByRole("button", { name: "オートミールを追加" });
    const seen: { label: string; head: string; level: string; caption: string }[] = [];
    for (let press = 1; press <= 4; press += 1) {
      fireEvent.click(add);
      seen.push({ label: add.textContent!, head: container.querySelector(".onb-map__title")!.textContent!, level: todayMark(container).getAttribute("data-level")!, caption: caption().textContent! });
      if (press === 1) expect(tiles(container)).toEqual({ calories: "152 kcal", proteinG: "5.4 g", fatG: "2.8 g", carbG: "27 g" });
    }
    expect(seen).toEqual([
      { label: "＋ 昼食に追加", head: "朝食 · 記録済み 1 品", level: "1", caption: "今日 1 区分" },
      { label: "＋ 夕食に追加", head: "昼食 · 記録済み 1 品", level: "2", caption: "今日 2 区分" },
      { label: "＋ 間食に追加", head: "夕食 · 記録済み 1 品", level: "3", caption: "今日 3 区分" },
      // At the cap the label stays the one just pressed.
      { label: "＋ 間食に追加", head: "間食 · 記録済み 1 品", level: "4", caption: "今日 4 区分" },
    ]);
    expect(tiles(container)).toEqual({ calories: "608 kcal", proteinG: "21.6 g", fatG: "11.2 g", carbG: "108 g" });
    // The head's meal holds its one row; the day's tiles hold the four.
    expect(rows(container).map((row) => row.textContent)).toEqual(["オートミール 40 g152 kcal"]);
    expect(rows(container)[0]!.hasAttribute("data-entered")).toBe(true);
    expect(container.querySelector(".onb-try__rows")!.getAttribute("aria-label")).toBe("間食の食品");
    expect(vi.mocked(contributionLevel).mock.calls).toEqual(expect.arrayContaining([["meals", 0], ["meals", 4]]));
    expect(add.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(add);
    expect(container.querySelector(".onb-map__title")!.textContent).toBe("間食 · 記録済み 1 品");
    expect(tiles(container).calories).toBe("608 kcal");
  });

  it("draws each meal's row as a new row, so it enters as an added one", () => {
    const { container } = renderWithIntl(<TryMealStep today={TODAY} />);
    const add = screen.getByRole("button", { name: "オートミールを追加" });
    fireEvent.click(add);
    const breakfast = rows(container)[0];
    fireEvent.click(add);
    expect(rows(container)).toHaveLength(1);
    expect(rows(container)[0]).not.toBe(breakfast);
    expect(rows(container)[0]!.hasAttribute("data-entered")).toBe(true);
  });

  it("marks a figure changed only after a press, and draws a changed figure anew (fades in, no counting)", () => {
    const { container } = renderWithIntl(<TryMealStep today={TODAY} />);
    const figure = () => container.querySelector<HTMLElement>('.onb-try__tile[data-nutrient="calories"] .ui-figure')!;
    expect(figure().hasAttribute("data-changed")).toBe(false);
    const before = figure();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "オートミールを追加" }));
    });
    expect(figure().hasAttribute("data-changed")).toBe(true);
    // A new element, so its fade starts from the beginning; its text is the final figure at once.
    expect(figure()).not.toBe(before);
    expect(figure().textContent).toBe("152 kcal");
  });

  it("writes the English labels", () => {
    const { container } = renderWithIntl(<TryMealStep today={TODAY} />, { locale: "en" });
    const add = screen.getByRole("button", { name: "Add oatmeal" });
    expect(container.querySelector(".onb-map__title")!.textContent).toBe("Breakfast · Not logged");
    fireEvent.click(add);
    // The meals screen's own label, reused (its meal names are capitalised).
    expect(add.textContent).toBe("＋ Add to Lunch");
    expect(container.querySelector(".onb-map__title")!.textContent).toBe("Breakfast · 1 food logged");
    expect(caption().textContent).toBe("Today 1 meal");
    expect(rows(container).map((row) => row.textContent)).toEqual(["Oatmeal 40 g152 kcal"]);
  });
});
