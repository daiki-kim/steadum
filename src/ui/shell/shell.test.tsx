// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithIntl } from "../../../tests/support/render";

const navigation = vi.hoisted(() => ({ pathname: "/today" }));
vi.mock("next/navigation", () => ({ usePathname: () => navigation.pathname }));

const { AppShell } = await import("./app-shell");
const { areaFromPathname, areaHref, navAreas } = await import("./nav");

describe("navigation model", () => {
  it("lists the five areas of spec 3.3 in order, each with one URL", () => {
    expect(navAreas).toEqual(["today", "workouts", "meals", "progress", "settings"]);
    expect(navAreas.map(areaHref)).toEqual(["/today", "/workouts", "/meals", "/progress", "/settings"]);
  });

  it.each([
    ["/today", "today"],
    ["/workouts", "workouts"],
    ["/workouts/2026-09-12", "workouts"],
    ["/meals/2026-09-12/", "meals"],
    ["/progress", "progress"],
    ["/settings", "settings"],
    ["/", null],
    ["/login", null],
    ["/todays", null],
  ])("derives the area of %s from the URL", (pathname, area) => {
    expect(areaFromPathname(pathname)).toBe(area);
  });
});

function renderShell(pathname: string, locale: "ja" | "en" = "ja") {
  navigation.pathname = pathname;
  return renderWithIntl(
    <AppShell>
      <h1>本文</h1>
    </AppShell>,
    { locale },
  );
}

describe("AppShell", () => {
  beforeEach(() => {
    navigation.pathname = "/today";
  });

  it("renders a sidebar and a bottom navigation linking to the five routes", () => {
    renderShell("/today");
    const navs = screen.getAllByRole("navigation", { name: "メインナビゲーション" });
    expect(navs).toHaveLength(2);
    const [sidebar, bottom] = navs as [HTMLElement, HTMLElement];
    expect(sidebar.closest(".ui-sidebar")).not.toBeNull();
    expect(bottom).toHaveClass("ui-bottom-nav");
    for (const nav of navs) {
      const links = within(nav).getAllByRole("link");
      expect(links.map((link) => link.getAttribute("href"))).toEqual(["/today", "/workouts", "/meals", "/progress", "/settings"]);
      expect(links.map((link) => link.textContent)).toEqual(["今日", "ワークアウト", "食事", "進捗", "設定"]);
      for (const link of links) expect(link).toHaveClass("ui-nav__link");
    }
  });

  it("marks the item the URL names as the current page, in both navigations", () => {
    renderShell("/meals/2026-09-12");
    for (const nav of screen.getAllByRole("navigation")) {
      const current = within(nav).getAllByRole("link").filter((link) => link.getAttribute("aria-current") === "page");
      expect(current.map((link) => link.textContent)).toEqual(["食事"]);
    }
  });

  it("marks Settings as the page on the list and as current (true) on a category page inside it (DESIGN-6)", () => {
    for (const [pathname, state] of [
      ["/settings", "page"],
      ["/settings/locale", "true"],
      ["/settings/delete-account", "true"],
    ] as const) {
      const view = renderShell(pathname);
      for (const nav of screen.getAllByRole("navigation")) {
        const marked = within(nav).getAllByRole("link").filter((link) => link.hasAttribute("aria-current"));
        expect(marked.map((link) => [link.textContent, link.getAttribute("aria-current")]), pathname).toEqual([["設定", state]]);
      }
      view.unmount();
    }
  });

  it("keeps the top bar's right group as an empty slot and draws no sidebar foot when there is nothing to put there", () => {
    const { container } = renderShell("/today");
    const end = container.querySelector(".ui-mobile-header > .ui-mobile-header__end");
    expect(end).not.toBeNull();
    expect(end!.children).toHaveLength(0);
    expect(container.querySelector(".ui-sidebar__foot")).toBeNull();
    expect(container.innerHTML).not.toContain("/admin");
  });

  it.each([
    ["ja", "管理"],
    ["en", "Admin"],
  ] as const)("puts the admin console link at the right of the top bar and in the sidebar foot when it is given one (%s)", (locale, label) => {
    navigation.pathname = "/today";
    const { container } = renderWithIntl(
      <AppShell adminEntry={{ href: "/admin", label, current: false }}>
        <h1>本文</h1>
      </AppShell>,
      { locale },
    );
    // Top bar: after the logo, one 44px icon link whose name is the word (the icon is decorative).
    const header = container.querySelector(".ui-mobile-header")!;
    expect([...header.children].map((child) => child.className)).toEqual(["ui-brand", "ui-mobile-header__end"]);
    const icon = within(header.querySelector(".ui-mobile-header__end") as HTMLElement).getByRole("link");
    expect(icon).toHaveAttribute("href", "/admin");
    expect(icon).toHaveAccessibleName(label);
    expect(icon).toHaveClass("ui-chrome-nav__link");
    expect(icon.textContent).toBe("");
    expect(icon.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    // Sidebar: a foot block after the five areas, one row with the visible word.
    const sidebar = container.querySelector(".ui-sidebar")!;
    expect(sidebar.lastElementChild).toHaveClass("ui-sidebar__foot");
    const row = within(sidebar.querySelector(".ui-sidebar__foot") as HTMLElement).getByRole("link");
    expect(row).toHaveAttribute("href", "/admin");
    expect(row).toHaveTextContent(label);
    expect(row).toHaveAccessibleName(label);
    expect(row).toHaveClass("ui-nav__link", "ui-nav__link--quiet");
    for (const link of [icon, row]) expect(link).not.toHaveAttribute("aria-current");
  });

  it("marks the console link current (true: inside the console) in both places, and no area", () => {
    navigation.pathname = "/admin/invites";
    renderWithIntl(
      <AppShell adminEntry={{ href: "/admin", label: "管理", current: true }}>
        <h1>本文</h1>
      </AppShell>,
    );
    const marked = screen.getAllByRole("link").filter((link) => link.hasAttribute("aria-current"));
    expect(marked.map((link) => [link.getAttribute("href"), link.getAttribute("aria-current")])).toEqual([
      ["/admin", "true"],
      ["/admin", "true"],
    ]);
  });

  it("puts the meals item in the meal accent area, and no other item (UX-8)", () => {
    renderShell("/today");
    for (const nav of screen.getAllByRole("navigation")) {
      const meal = within(nav).getAllByRole("link").filter((link) => link.classList.contains("ui-area--meal"));
      expect(meal.map((link) => link.getAttribute("href"))).toEqual(["/meals"]);
    }
  });

  it("marks no item outside the five areas", () => {
    renderShell("/somewhere");
    expect(screen.queryAllByRole("link", { current: "page" })).toHaveLength(0);
  });

  it("makes the logo a link to /today whose name keeps the visible word", () => {
    renderShell("/progress");
    const logos = screen.getAllByRole("link", { name: /Steadum/ });
    expect(logos.length).toBeGreaterThan(0);
    for (const logo of logos) {
      expect(logo).toHaveAttribute("href", "/today");
      expect(logo).toHaveAccessibleName("Steadum 今日へ");
    }
  });

  it("shows the logo mark and the wordmark in the sidebar (with the tagline) and in the mobile header", () => {
    const { container } = renderShell("/today");
    const sidebar = container.querySelector(".ui-sidebar .ui-brand")!;
    const header = container.querySelector(".ui-mobile-header .ui-brand")!;
    for (const brand of [sidebar, header]) {
      expect(brand.querySelector("svg.ui-logo__mark")).toHaveAttribute("aria-hidden", "true");
      expect(brand.querySelector(".ui-logo__wordmark")).toHaveTextContent("Steadum");
    }
    expect(sidebar.querySelector(".ui-logo__caption")).toHaveTextContent("記録を、静かに積み上げる");
    expect(header.querySelector(".ui-logo__caption")).toBeNull();
  });

  it.each([
    ["ja", "ベータ"],
    ["en", "Beta"],
  ] as const)("labels the brand as a beta in words beside the wordmark, sidebar and mobile header (BETA-1, %s)", (locale, label) => {
    navigation.pathname = "/today";
    const { container } = renderWithIntl(
      <AppShell>
        <h1>本文</h1>
      </AppShell>,
      { locale },
    );
    for (const place of [".ui-sidebar", ".ui-mobile-header"]) {
      const name = container.querySelector(`${place} .ui-brand .ui-logo__name`)!;
      // The wordmark, a visually hidden space (FIX-18), then the label, in one row: a text badge, not a colored dot.
      expect([...name.children].map((child) => [child.className, child.textContent])).toEqual([
        ["ui-logo__wordmark", "Steadum"],
        ["sr-only", " "],
        ["ui-badge ui-beta", label],
      ]);
    }
    // The link still reads as the way home (WCAG 2.5.3: its name keeps the visible word Steadum).
    for (const link of container.querySelectorAll(".ui-brand")) {
      expect(link).toHaveAccessibleName(locale === "ja" ? "Steadum 今日へ" : "Steadum, go to Today");
    }
  });

  it("starts with a skip link to the main content", () => {
    renderShell("/today");
    const skip = screen.getAllByRole("link")[0];
    expect(skip).toHaveTextContent("本文へ移動");
    expect(skip).toHaveAttribute("href", "#main");
    expect(screen.getByRole("main")).toHaveAttribute("id", "main");
    expect(within(screen.getByRole("main")).getByRole("heading", { name: "本文" })).toBeInTheDocument();
  });

  it("follows the language", () => {
    renderShell("/workouts", "en");
    const nav = screen.getAllByRole("navigation", { name: "Main navigation" })[0]!;
    expect(within(nav).getByRole("link", { current: "page" })).toHaveTextContent("Workouts");
  });
});
