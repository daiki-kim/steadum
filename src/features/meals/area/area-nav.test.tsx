// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { renderWithIntl } from "../../../../tests/support/render";

const navigation = vi.hoisted(() => ({ pathname: "/meals" }));
vi.mock("next/navigation", () => ({ usePathname: () => navigation.pathname }));

const { MealAreaNav } = await import("./area-nav");
const { FOODS_HREF } = await import("../../foods");
const { MENUS_HREF } = await import("../../menus");
const { MEALS_HREF, TARGETS_HREF } = await import("../model");

const HREFS = [MEALS_HREF, FOODS_HREF, MENUS_HREF, TARGETS_HREF];

function renderAt(pathname: string, locale: "ja" | "en" = "ja") {
  navigation.pathname = pathname;
  renderWithIntl(<MealAreaNav />, { locale });
  return within(screen.getByRole("navigation"));
}

describe("MealAreaNav (UX-10)", () => {
  it.each([
    ["ja", "食事のセクション", ["記録", "食品", "メニュー", "目標"]],
    ["en", "Meal sections", ["Log", "Foods", "Menus", "Targets"]],
  ] as const)("lists the four Meals sections in %s", (locale, label, items) => {
    navigation.pathname = "/meals";
    renderWithIntl(<MealAreaNav />, { locale });
    const nav = screen.getByRole("navigation", { name: label });
    const links = within(nav).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual(items);
    expect(links.map((l) => l.getAttribute("href"))).toEqual(HREFS);
  });

  it("links to the routes the features own", () => {
    expect(HREFS).toEqual(["/meals", "/meals/foods", "/meals/menus", "/meals/targets"]);
  });

  it.each([
    ["/meals", 0, "page"],
    ["/meals/2026-01-05", 0, "true"],
    ["/meals/foods", 1, "page"],
    ["/meals/foods/new", 1, "true"],
    ["/meals/foods/0b6f0a44-6d2b-4b8e-9d3a-2f4c1e5a7b90", 1, "true"],
    ["/meals/menus", 2, "page"],
    ["/meals/menus/new", 2, "true"],
    ["/meals/targets", 3, "page"],
  ])("on %s marks section %i (aria-current=%s)", (pathname, current, kind) => {
    const links = renderAt(pathname).getAllByRole("link");
    links.forEach((link, index) => {
      if (index === current) expect(link).toHaveAttribute("aria-current", kind);
      else expect(link).not.toHaveAttribute("aria-current");
    });
  });
});
