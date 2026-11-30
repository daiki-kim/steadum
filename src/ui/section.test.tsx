// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithIntl } from "../../tests/support/render";
import { Card, Section } from "./index";

/** UI-8: the group of cards Today and Progress share (a short h2, an optional control in its header row, then cards). */
describe("Section", () => {
  it("is a region named by its h2, with the cards after its header row", () => {
    renderWithIntl(
      <Section title="推移" className="pg-trends">
        <Card title="体組成" headingLevel={3} />
      </Section>,
    );
    const region = screen.getByRole("region", { name: "推移" });
    expect(region.tagName).toBe("SECTION");
    expect(region).toHaveClass("ui-section", "pg-trends");
    const heading = within(region).getByRole("heading", { level: 2, name: "推移" });
    expect(heading).toHaveClass("ui-section__title");
    expect(heading.parentElement).toHaveClass("ui-section__head");
    expect(heading.parentElement!.parentElement).toBe(region);
    expect(within(region).getByRole("heading", { level: 3, name: "体組成" })).toBeInTheDocument();
    // No actions: the header row holds only the title.
    expect(region.querySelector(".ui-section__actions")).toBeNull();
  });

  it("puts a group-wide control in its header row, after the title", () => {
    renderWithIntl(
      <Section title="推移" actions={<button type="button">30日</button>}>
        <p>cards</p>
      </Section>,
    );
    const head = screen.getByRole("heading", { level: 2, name: "推移" }).parentElement!;
    const actions = head.querySelector(".ui-section__actions")!;
    expect(actions).toContainElement(screen.getByRole("button", { name: "30日" }));
    expect(head.lastElementChild).toBe(actions);
  });

  it("names each instance by its own heading", () => {
    renderWithIntl(
      <>
        <Section title="目標">a</Section>
        <Section title="継続マップ">b</Section>
      </>,
    );
    expect(screen.getByRole("region", { name: "目標" })).toHaveTextContent("a");
    expect(screen.getByRole("region", { name: "継続マップ" })).toHaveTextContent("b");
  });
});
