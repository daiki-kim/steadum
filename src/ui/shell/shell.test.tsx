// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithIntl as renderIntl } from "../../../tests/support/render";

const navigation = vi.hoisted(() => ({ pathname: "/today" }));
vi.mock("next/navigation", () => ({ usePathname: () => navigation.pathname }));

const { AppShell } = await import("./app-shell");

/** The shell's news bell reads a query (the signed-in app's client): each render gets a fresh client. */
function renderWithIntl(ui: ReactNode, options: Parameters<typeof renderIntl>[1] = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = (node: ReactNode) => <QueryClientProvider client={client}>{node}</QueryClientProvider>;
  const view = renderIntl(wrap(ui), options);
  return { ...view, rerender: (next: ReactNode) => view.rerender(wrap(next)) };
}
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

  it("puts only the news bell in the top bar's right group and only the news row in the sidebar foot for anyone but the admin", () => {
    const { container } = renderShell("/today");
    const end = container.querySelector(".ui-mobile-header > .ui-mobile-header__end")!;
    expect([...end.children].map((child) => [child.getAttribute("href"), child.className])).toEqual([["/news", "ui-chrome-nav__link"]]);
    const foot = container.querySelector(".ui-sidebar > .ui-sidebar__foot:last-child")!;
    expect(within(foot as HTMLElement).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/news"]);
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
    const end = header.querySelector(".ui-mobile-header__end") as HTMLElement;
    // The console link, then the bell at the right end.
    expect(within(end).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/admin", "/news"]);
    const icon = within(end).getAllByRole("link")[0]!;
    expect(icon).toHaveAttribute("href", "/admin");
    expect(icon).toHaveAccessibleName(label);
    expect(icon).toHaveClass("ui-chrome-nav__link");
    expect(icon.textContent).toBe("");
    expect(icon.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    // Sidebar: a foot block after the five areas, one row with the visible word.
    const sidebar = container.querySelector(".ui-sidebar")!;
    expect(sidebar.lastElementChild).toHaveClass("ui-sidebar__foot");
    const rows = within(sidebar.querySelector(".ui-sidebar__foot") as HTMLElement).getAllByRole("link");
    // お知らせ first, then 管理.
    expect(rows.map((link) => link.getAttribute("href"))).toEqual(["/news", "/admin"]);
    const row = rows[1]!;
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
    expect(document.querySelectorAll(".ui-news-dot")).toHaveLength(0);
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

describe("the news bell (DESIGN-9 §3.1, NEWS-3)", () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    navigation.pathname = "/today";
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ unread: 0 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const shellWith = (newsUnread: number | null, locale: "ja" | "en" = "ja", pathname = "/today") => {
    navigation.pathname = pathname;
    return renderWithIntl(
      <AppShell newsUnread={newsUnread}>
        <h1>本文</h1>
      </AppShell>,
      { locale },
    );
  };
  const bells = (container: HTMLElement) => [
    container.querySelector<HTMLElement>(".ui-mobile-header__end a[href='/news']")!,
    container.querySelector<HTMLElement>(".ui-sidebar__foot a[href='/news']")!,
  ];

  it.each([
    ["ja", 0, "お知らせ"],
    ["ja", 1, "お知らせ(未読 1 件)"],
    ["ja", 99, "お知らせ(未読 99 件)"],
    ["ja", 100, "お知らせ(未読 99+ 件)"],
    ["en", 0, "News"],
    ["en", 3, "News, 3 unread"],
    ["en", 100, "News, 99+ unread"],
  ] as const)("names the bell with the unread count in words (%s, %i unread) and draws the dot iff something is unread", (locale, unread, name) => {
    const { container } = shellWith(unread, locale);
    const [bar, row] = bells(container);
    expect(bar).toHaveAccessibleName(name);
    expect(row).toHaveAccessibleName(name);
    // The sidebar row's visible word starts its name (WCAG 2.5.3); the top bar's icon has no text.
    expect(row).toHaveTextContent(locale === "ja" ? "お知らせ" : "News");
    expect(bar!.textContent).toBe("");
    for (const link of [bar!, row!]) {
      const dots = link.querySelectorAll(".ui-news-dot");
      expect(dots, name).toHaveLength(unread > 0 ? 1 : 0);
      for (const dot of dots) expect(dot).toHaveAttribute("aria-hidden", "true");
    }
    // The seed is the first paint: no read of its own while it is fresh.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("marks the bell current (page) on /news, in both places, and no area", () => {
    const { container } = shellWith(0, "ja", "/news");
    for (const bell of bells(container)) expect(bell).toHaveAttribute("aria-current", "page");
    const marked = screen.getAllByRole("link").filter((link) => link.hasAttribute("aria-current"));
    expect(marked.map((link) => link.getAttribute("href"))).toEqual(["/news", "/news"]);
  });

  it("is not current anywhere else", () => {
    const { container } = shellWith(2, "ja", "/newsletter");
    for (const bell of bells(container)) expect(bell).not.toHaveAttribute("aria-current");
  });

  it("reads the count itself when the server could not (no seed), and draws the dot once it knows", async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ unread: 4 }), { status: 200 }));
    const { container } = shellWith(null);
    expect(container.querySelectorAll(".ui-news-dot")).toHaveLength(0);
    await waitFor(() => expect(container.querySelectorAll(".ui-news-dot")).toHaveLength(2));
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(["/api/v1/news/status"]);
    expect(bells(container)[0]).toHaveAccessibleName("お知らせ(未読 4 件)");
  });

  it("shows no dot and no error when the read fails", async () => {
    fetchMock.mockImplementation(async () => new Response("{}", { status: 500 }));
    const { container } = shellWith(null);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await act(async () => undefined);
    expect(container.querySelectorAll(".ui-news-dot")).toHaveLength(0);
    expect(bells(container)[0]).toHaveAccessibleName("お知らせ");
    expect(container.querySelector("[role=alert]")).toBeNull();
  });

  it("re-reads on a navigation only once the count is a minute old, once for both links", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-05T09:00:00Z"));
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ unread: 0 }), { status: 200 }));
    const view = shellWith(2);
    const again = (pathname: string) => {
      navigation.pathname = pathname;
      view.rerender(
        <AppShell newsUnread={2}>
          <h1>本文</h1>
        </AppShell>,
      );
    };
    vi.setSystemTime(new Date("2027-01-05T09:00:59Z"));
    again("/workouts");
    await act(async () => undefined);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.setSystemTime(new Date("2027-01-05T09:01:01Z"));
    again("/meals");
    await waitFor(() => expect(view.container.querySelectorAll(".ui-news-dot")).toHaveLength(0));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("re-reads on every window focus, fresh or not", async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ unread: 0 }), { status: 200 }));
    const { container } = shellWith(5);
    expect(container.querySelectorAll(".ui-news-dot")).toHaveLength(2);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    });
    await waitFor(() => expect(container.querySelectorAll(".ui-news-dot")).toHaveLength(0));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
