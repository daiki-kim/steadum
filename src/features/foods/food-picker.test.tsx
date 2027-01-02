// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NUTRIENT_KEYS, type Food, type NutrientSource, type NutrientSources, type Nutrients } from "@/shared/foods";

import { renderWithIntl } from "../../../tests/support/render";
import { FoodPicker } from "./food-browser";

/**
 * `FoodPicker` is what the meals screen (B-022) opens for "Add food"; no
 * screen uses it yet, so it is checked here: search through the API, choose a
 * food, pick a conversion candidate or type g/ml, see the seven nutrients
 * scaled to the amount (missing ones as "No data"), and hand it over.
 */

const base = { kind: "product", origin: "typical", baseUnit: "g", common: true, archived: false, version: 1 } as const;
/** Every value from one source, none beside a missing value (as the API returns them). */
const sourced = (values: Nutrients, source: NutrientSource): NutrientSources =>
  Object.fromEntries(NUTRIENT_KEYS.map((key) => [key, values[key] === null ? null : source])) as NutrientSources;
const chicken: Food = {
  ...base,
  id: "chicken",
  name: "サラダチキン(プレーン)",
  nameEn: "Ready-to-eat chicken breast, plain",
  calories: 105,
  proteinG: 23.8,
  fatG: 1.2,
  carbG: 0.3,
  sugarG: null,
  fiberG: null,
  saltG: 1.2,
  sources: { calories: "typical", proteinG: "typical", fatG: "typical", carbG: "typical", sugarG: null, fiberG: null, saltG: "typical" },
  servings: [{ id: "pack", kind: "package", label: "1袋", labelEn: "1 pack", quantity: 110, provenance: "estimate" }],
};
const milk: Food = {
  ...base,
  id: "milk",
  kind: "ingredient",
  baseUnit: "ml",
  name: "牛乳(普通牛乳)",
  nameEn: "Whole milk",
  calories: 63,
  proteinG: 3.4,
  fatG: 3.9,
  carbG: 4.9,
  sugarG: 4.9,
  fiberG: 0,
  saltG: 0.1,
  sources: { calories: "typical", proteinG: "typical", fatG: "typical", carbG: "typical", sugarG: "typical", fiberG: "typical", saltG: "typical" },
  servings: [],
};

const respond = (body: unknown, status = 200) => vi.fn<(input: RequestInfo | URL) => Promise<Response>>(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

function renderPicker(onPick = vi.fn(), locale: "ja" | "en" = "ja") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithIntl(
    <QueryClientProvider client={client}>
      <FoodPicker onPick={onPick} />
    </QueryClientProvider>,
    { locale },
  );
  return onPick;
}

/** The value shown for nutrient `name` in the nutrient list labelled `label`. */
const valueIn = (container: HTMLElement, label: string, name: string) => {
  const list = within(container).getByLabelText(label);
  return within(list)
    .getAllByRole("term")
    .find((node) => node.textContent === name)!.nextElementSibling!.textContent;
};

let fetchMock: ReturnType<typeof respond>;

beforeEach(() => {
  fetchMock = respond({ items: [chicken, milk], hasMore: false });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("FoodBrowser rows (FOOD-12)", () => {
  const riceValues = { calories: 156, proteinG: 2.5, fatG: 0.3, carbG: 37.1, sugarG: 35.6, fiberG: 1.5, saltG: 0 };
  const table: Food = {
    ...chicken,
    ...riceValues,
    id: "rice",
    origin: "table",
    kind: "ingredient",
    name: "ごはん(精白米)",
    sources: { ...sourced(riceValues, "table"), sugarG: "derived" },
    servings: [{ id: "bowl", kind: "serving", label: "茶碗1杯", labelEn: "1 bowl", quantity: 150, provenance: "estimate" }],
  };
  const dish: Food = { ...chicken, id: "dish", origin: "recipe", name: "鮭おにぎり", calories: 168, sources: sourced({ ...chicken, calories: 168 }, "recipe"), servings: [] };
  const own: Food = {
    ...chicken,
    id: "own",
    origin: "user",
    kind: null,
    common: false,
    name: "パックごはん 200g",
    calories: null,
    sources: sourced({ ...chicken, calories: null }, "user"),
    servings: [{ id: "pack", kind: "package", label: "1パック", labelEn: null, quantity: 200, provenance: "user" }],
  };
  const rowOf = (list: HTMLElement, name: string) => within(list).getByRole("button", { name: `${name}を選ぶ` });
  const badges = (row: HTMLElement) => [...row.querySelectorAll(".ui-badge")].map((node) => node.textContent);

  it("names the origin in badges: 成分表, 料理 with 目安 in the outline tone, 自作; typical values carry none", async () => {
    vi.stubGlobal("fetch", respond({ items: [own, table, dish, chicken], hasMore: false }));
    renderPicker();
    const list = await screen.findByRole("list", { name: "食品一覧" });
    expect(badges(rowOf(list, "ごはん(精白米)"))).toEqual(["成分表"]);
    expect(badges(rowOf(list, "鮭おにぎり"))).toEqual(["料理", "目安"]);
    expect(rowOf(list, "鮭おにぎり").querySelector(".ui-badge--outline")).toHaveTextContent("目安");
    expect(badges(rowOf(list, "パックごはん 200g"))).toEqual(["自作"]);
    expect(badges(rowOf(list, "サラダチキン(プレーン)"))).toEqual([]);
    // The old kind badges are gone.
    expect(within(list).queryByText("市販品")).toBeNull();
    expect(within(list).queryByText("一般食材")).toBeNull();
  });

  it("shows the first portion with its kcal above the per-100 line, and only the portion when kcal is missing", async () => {
    vi.stubGlobal("fetch", respond({ items: [own, table, dish], hasMore: false }));
    renderPicker();
    const list = await screen.findByRole("list", { name: "食品一覧" });
    const meta = (name: string) => [...rowOf(list, name).querySelectorAll(".ui-list-row__meta")].map((node) => node.textContent);
    // A common food's portion is an estimate (FOOD-14): 約 before its grams; the user's own candidate is as typed.
    expect(meta("ごはん(精白米)")).toEqual(["茶碗1杯 約 150 g 234 kcal", "100g あたり 156 kcal"]);
    expect(meta("鮭おにぎり")).toEqual(["100g あたり 168 kcal"]);
    expect(meta("パックごはん 200g")).toEqual(["1パック 200 g", "100g あたり カロリー データなし"]);
  });

  it("cites the tables under the list iff a shown row uses table values", async () => {
    vi.stubGlobal("fetch", respond({ items: [own, chicken], hasMore: false }));
    renderPicker();
    await screen.findByRole("list", { name: "食品一覧" });
    expect(screen.queryByText("出典: 日本食品標準成分表(八訂)増補2023年")).toBeNull();
  });

  it.each([
    ["a table food", table],
    ["a recipe dish", dish],
  ] as const)("cites the tables for %s", async (_, food) => {
    vi.stubGlobal("fetch", respond({ items: [own, food], hasMore: false }));
    renderPicker();
    await screen.findByRole("list", { name: "食品一覧" });
    expect(screen.getByText("出典: 日本食品標準成分表(八訂)増補2023年")).toHaveClass("fd-source");
  });

  it.each([
    ["a table food", table, true],
    ["a recipe dish", dish, true],
    ["an own food", own, false],
    ["a typical food", chicken, false],
  ] as const)("cites the tables in the amount step iff the chosen food uses them: %s", async (_, food, cited) => {
    vi.stubGlobal("fetch", respond({ items: [food], hasMore: false }));
    renderPicker();
    const list = await screen.findByRole("list", { name: "食品一覧" });
    await userEvent.click(rowOf(list, food.name));
    const panel = screen.getByRole("group", { name: "選んだ食品" });
    const source = within(panel).queryByText("出典: 日本食品標準成分表(八訂)増補2023年");
    if (cited) expect(source).toHaveClass("fd-source");
    else expect(source).toBeNull();
  });

  it("does not cite the tables under the list when the only table value a row would show (its kcal) is missing (FOOD-15)", async () => {
    // A table food without kcal shows 「データなし」 in its row: no table value is on screen.
    vi.stubGlobal("fetch", respond({ items: [{ ...table, calories: null, sources: { ...table.sources, calories: null } }], hasMore: false }));
    renderPicker();
    await screen.findByRole("list", { name: "食品一覧" });
    expect(screen.queryByText("出典: 日本食品標準成分表(八訂)増補2023年")).toBeNull();
  });

  it("tags only the derived value 「算出」 in the amount step's preview (FOOD-15)", async () => {
    vi.stubGlobal("fetch", respond({ items: [table], hasMore: false }));
    renderPicker();
    const list = await screen.findByRole("list", { name: "食品一覧" });
    await userEvent.click(rowOf(list, table.name));
    const panel = screen.getByRole("group", { name: "選んだ食品" });
    await userEvent.type(within(panel).getByLabelText("摂取量"), "150");
    const preview = within(panel).getByLabelText("150 g あたりの栄養値");
    const tagged = [...preview.querySelectorAll(".fd-nutrients__item")].filter((item) => item.querySelector(".fd-derived")).map((item) => item.getAttribute("data-nutrient"));
    expect(tagged).toEqual(["sugarG"]);
    expect(preview.querySelector('[data-nutrient="sugarG"] .fd-derived')).toHaveTextContent(/^算出$/);
  });
});

describe("FoodPicker", () => {
  it("chooses a food, fills the amount from a candidate, scales all seven nutrients, and hands the choice over", async () => {
    const onPick = renderPicker();
    const list = await screen.findByRole("list", { name: "食品一覧" });
    // Rows show the per-100 calories; live foods only (no archived switch in a picker).
    expect(within(list).getByRole("button", { name: /サラダチキン/ })).toHaveTextContent("100g あたり 105 kcal");
    expect(screen.queryByLabelText("アーカイブ済みも表示")).toBeNull();
    expect(String(fetchMock.mock.calls[0]![0])).not.toContain("includeArchived");

    await userEvent.click(within(list).getByRole("button", { name: "サラダチキン(プレーン)を選ぶ" }));
    const panel = screen.getByRole("group", { name: "選んだ食品" });
    expect(within(panel).getByText("サラダチキン(プレーン)")).toBeInTheDocument();
    // No help text before an amount: the preview appears once there is one (UX-3).
    expect(within(panel).queryByRole("definition")).toBeNull();

    await userEvent.click(within(panel).getByRole("button", { name: "1袋 約 110 g" }));
    expect(within(panel).getByLabelText("摂取量")).toHaveValue("110");
    expect(within(panel).getByRole("button", { name: "1袋 約 110 g" })).toHaveAttribute("aria-pressed", "true");
    const value = (name: string) => valueIn(panel, "110 g あたりの栄養値", name);
    expect(value("カロリー")).toBe("116 kcal");
    expect(value("たんぱく質")).toBe("26.2 g");
    expect(value("糖質")).toBe("データなし");
    expect(value("食物繊維")).toBe("データなし");
    expect(value("塩分")).toBe("1.3 g");

    // Adjusting the amount rescales every value and leaves the candidate.
    const quantity = within(panel).getByLabelText("摂取量");
    await userEvent.clear(quantity);
    await userEvent.type(quantity, "200");
    const value200 = (name: string) => valueIn(panel, "200 g あたりの栄養値", name);
    expect(value200("カロリー")).toBe("210 kcal");
    expect(value200("脂質")).toBe("2.4 g");
    expect(value200("炭水化物")).toBe("0.6 g");
    expect(value200("糖質")).toBe("データなし");
    expect(within(panel).getByRole("button", { name: "1袋 約 110 g" })).toHaveAttribute("aria-pressed", "false");

    await userEvent.click(within(panel).getByRole("button", { name: "追加する" }));
    expect(onPick).toHaveBeenCalledWith({ food: chicken, quantity: 200 });
    expect(onPick.mock.calls[0]![0]).not.toHaveProperty("servingId", expect.anything());

    await userEvent.click(within(panel).getByRole("button", { name: "1袋 約 110 g" }));
    await userEvent.click(within(panel).getByRole("button", { name: "追加する" }));
    // The candidate the amount came from goes with it, so an estimated portion's grams are marked (FOOD-14).
    expect(onPick).toHaveBeenLastCalledWith({ food: chicken, quantity: 110, servingId: "pack" });
  });

  it("refuses an amount that is not above 0, next to the input, and can go back to the list", async () => {
    const onPick = renderPicker();
    await userEvent.click(await screen.findByRole("button", { name: "牛乳(普通牛乳)を選ぶ" }));
    const panel = screen.getByRole("group", { name: "選んだ食品" });
    await userEvent.type(within(panel).getByLabelText("摂取量"), "0");
    await userEvent.click(within(panel).getByRole("button", { name: "追加する" }));
    expect(onPick).not.toHaveBeenCalled();
    expect(within(panel).getByText("0 より大きい値を入力してください。")).toBeInTheDocument();
    expect(within(panel).getByLabelText("摂取量")).toHaveAttribute("aria-invalid", "true");
    // ml foods are measured in ml.
    expect(within(panel).getByText("ml", { selector: ".ui-field__unit" })).toBeInTheDocument();

    await userEvent.click(within(panel).getByRole("button", { name: "別の食品を選ぶ" }));
    expect(await screen.findByRole("list", { name: "食品一覧" })).toBeInTheDocument();
  });

  it("searches through the API by name, says when more foods matched, and offers to clear a search with no match", async () => {
    renderPicker();
    await screen.findByRole("list", { name: "食品一覧" });
    fetchMock = respond({ items: [chicken], hasMore: true });
    vi.stubGlobal("fetch", fetchMock);
    await userEvent.type(screen.getByLabelText("食品を検索"), "チキン");
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(String(fetchMock.mock.calls.at(-1)![0])).toBe(`/api/v1/foods?q=${encodeURIComponent("チキン")}`);
    expect(await screen.findByText("先頭 1 件のみ表示(検索語で絞り込めます)")).toBeInTheDocument();

    vi.stubGlobal("fetch", respond({ items: [], hasMore: false }));
    await userEvent.type(screen.getByLabelText("食品を検索"), "xyz");
    expect(await screen.findByRole("heading", { name: "条件に合う食品はありません" })).toBeInTheDocument();
    vi.stubGlobal("fetch", respond({ items: [chicken, milk], hasMore: false }));
    await userEvent.click(screen.getByRole("button", { name: "検索を解除" }));
    expect(screen.getByLabelText("食品を検索")).toHaveValue("");
    expect(await screen.findByRole("list", { name: "食品一覧" })).toBeInTheDocument();
  });

  it("names foods and candidates in English when the UI is English", async () => {
    renderPicker(vi.fn(), "en");
    await userEvent.click(await screen.findByRole("button", { name: "Choose Ready-to-eat chicken breast, plain" }));
    const panel = screen.getByRole("group", { name: "Chosen food" });
    await userEvent.click(within(panel).getByRole("button", { name: "1 pack about 110 g" }));
    const preview = within(panel).getByLabelText("Nutrients for 110 g");
    expect(within(preview).getAllByText("No data")).toHaveLength(2);
  });

  it("shows loading, then unavailable with a retry", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))),
    );
    renderPicker();
    expect(screen.getByRole("status")).toHaveTextContent("読み込み中");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("通信できなかったため、内容を表示できませんでした。");
    vi.stubGlobal("fetch", respond({ items: [chicken], hasMore: false }));
    await userEvent.click(within(alert).getByRole("button", { name: "再試行" }));
    await waitFor(() => expect(screen.getByRole("list", { name: "食品一覧" })).toBeInTheDocument());
  });

  it("renders no form of its own, confirms with Enter, and holds while the caller is busy", async () => {
    const onPick = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = renderWithIntl(
      <QueryClientProvider client={client}>
        <form aria-label="外側">
          <FoodPicker onPick={onPick} />
        </form>
      </QueryClientProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "牛乳(普通牛乳)を選ぶ" }));
    expect(document.querySelectorAll("form")).toHaveLength(1);
    const panel = screen.getByRole("group", { name: "選んだ食品" });
    await userEvent.type(within(panel).getByLabelText("摂取量"), "250{Enter}");
    expect(onPick).toHaveBeenCalledWith({ food: milk, quantity: 250 });

    rerender(
      <QueryClientProvider client={client}>
        <form aria-label="外側">
          <FoodPicker onPick={onPick} busy />
        </form>
      </QueryClientProvider>,
    );
    expect(within(screen.getByRole("group", { name: "選んだ食品" })).getByRole("button", { name: "追加する" })).toBeDisabled();
    await userEvent.type(within(screen.getByRole("group", { name: "選んだ食品" })).getByLabelText("摂取量"), "{Enter}");
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it("starts on the amount step for a record being corrected, with the candidate it matches, and can lock the food", async () => {
    const onPick = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderWithIntl(
      <QueryClientProvider client={client}>
        <FoodPicker onPick={onPick} initial={{ food: chicken, quantity: 110, portionEstimate: true }} lockFood pickLabel="量を保存" />
      </QueryClientProvider>,
    );
    const panel = screen.getByRole("group", { name: "選んだ食品" });
    expect(within(panel).getByLabelText("摂取量")).toHaveValue("110");
    expect(within(panel).getByRole("button", { name: "1袋 約 110 g" })).toHaveAttribute("aria-pressed", "true");
    expect(valueIn(panel, "110 g あたりの栄養値", "カロリー")).toBe("116 kcal");
    expect(within(panel).queryByRole("button", { name: "別の食品を選ぶ" })).toBeNull();
    await userEvent.click(within(panel).getByRole("button", { name: "量を保存" }));
    expect(onPick).toHaveBeenCalledWith({ food: chicken, quantity: 110, servingId: "pack" });
  });

  it("does not press an estimated portion for a record whose equal amount was typed, until it is taken (FOOD-14)", async () => {
    const onPick = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderWithIntl(
      <QueryClientProvider client={client}>
        <FoodPicker onPick={onPick} initial={{ food: chicken, quantity: 110, portionEstimate: false }} lockFood pickLabel="量を保存" />
      </QueryClientProvider>,
    );
    const panel = screen.getByRole("group", { name: "選んだ食品" });
    const chip = within(panel).getByRole("button", { name: "1袋 約 110 g" });
    // Pressed would read 約 while the saved record stays without it.
    expect(chip).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(within(panel).getByRole("button", { name: "量を保存" }));
    expect(onPick).toHaveBeenLastCalledWith({ food: chicken, quantity: 110 });
    await userEvent.click(chip);
    expect(chip).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(within(panel).getByRole("button", { name: "量を保存" }));
    expect(onPick).toHaveBeenLastCalledWith({ food: chicken, quantity: 110, servingId: "pack" });
  });
});

describe("estimated portions (FOOD-14)", () => {
  const own: Food = {
    ...chicken,
    id: "own",
    origin: "user",
    kind: null,
    common: false,
    name: "自作グラノーラ",
    nameEn: null,
    servings: [{ id: "bag", kind: "package", label: "1袋", labelEn: null, quantity: 40, provenance: "user" }],
  };

  it("read 約 / about before the grams in the row and the chip; the user's own candidate does not", async () => {
    vi.stubGlobal("fetch", respond({ items: [chicken, own], hasMore: false }));
    renderPicker(vi.fn(), "en");
    const list = await screen.findByRole("list", { name: "Foods" });
    const meta = (name: string) => [...within(list).getByRole("button", { name: `Choose ${name}` }).querySelectorAll(".ui-list-row__meta")].map((node) => node.textContent);
    expect(meta("Ready-to-eat chicken breast, plain")[0]).toBe("1 pack about 110 g 116 kcal");
    expect(meta("自作グラノーラ")[0]).toBe("1袋 40 g 42 kcal");
    await userEvent.click(within(list).getByRole("button", { name: "Choose 自作グラノーラ" }));
    const panel = screen.getByRole("group", { name: "Chosen food" });
    expect(within(panel).getByRole("button", { name: "1袋 (40 g)" })).toBeInTheDocument();
  });

  it("hands over only an estimated portion: the user's own candidate fills the amount but names no candidate", async () => {
    vi.stubGlobal("fetch", respond({ items: [own], hasMore: false }));
    const onPick = renderPicker();
    await userEvent.click(await screen.findByRole("button", { name: "自作グラノーラを選ぶ" }));
    const panel = screen.getByRole("group", { name: "選んだ食品" });
    await userEvent.click(within(panel).getByRole("button", { name: "1袋(40 g)" }));
    await userEvent.click(within(panel).getByRole("button", { name: "追加する" }));
    expect(onPick).toHaveBeenCalledWith({ food: own, quantity: 40 });
  });
});
