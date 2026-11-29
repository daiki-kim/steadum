// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const navigation = vi.hoisted(() => ({ pathname: "/area" }));
vi.mock("next/navigation", () => ({ usePathname: () => navigation.pathname }));

const { AreaNav, areaSectionOf } = await import("./area-nav");

const SECTIONS = [
  { href: "/area", label: "Log" },
  { href: "/area/things", label: "Things" },
  { href: "/area/more", label: "More" },
] as const;

describe("areaSectionOf (UX-10)", () => {
  it.each([
    ["/area", 0],
    ["/area/2026-01-05", 0],
    ["/area/things", 1],
    ["/area/things/new", 1],
    ["/area/thingsx", 0],
    ["/area/more", 2],
    ["/area/more/a/b", 2],
  ])("puts %s in section %i: the later sections by prefix, anything else in the first", (pathname, index) => {
    expect(areaSectionOf(pathname, SECTIONS.map((s) => s.href))).toBe(index);
  });
});

describe("AreaNav (UX-10)", () => {
  function renderAt(pathname: string) {
    navigation.pathname = pathname;
    return render(<AreaNav label="Area sections" sections={SECTIONS} />);
  }

  it("is a labelled navigation of button-shaped links in order", () => {
    renderAt("/area");
    const nav = screen.getByRole("navigation", { name: "Area sections" });
    expect(nav).toHaveClass("ui-area-nav");
    const links = within(nav).getAllByRole("link");
    expect(links.map((l) => [l.textContent, l.getAttribute("href")])).toEqual(SECTIONS.map((s) => [s.label, s.href]));
    for (const link of links) expect(link).toHaveClass("ui-area-nav__link");
  });

  it.each([
    ["/area", 0, "page"],
    ["/area/2026-01-05", 0, "true"],
    ["/area/things", 1, "page"],
    ["/area/things/abc", 1, "true"],
    ["/area/more", 2, "page"],
  ])("on %s marks section %i with aria-current=%s and only that one", (pathname, current, kind) => {
    renderAt(pathname);
    const links = within(screen.getByRole("navigation")).getAllByRole("link");
    links.forEach((link, index) => {
      if (index === current) {
        expect(link).toHaveAttribute("aria-current", kind);
        expect(link).toHaveClass("ui-area-nav__link--current");
      } else {
        expect(link).not.toHaveAttribute("aria-current");
        expect(link).not.toHaveClass("ui-area-nav__link--current");
      }
    });
  });
});
