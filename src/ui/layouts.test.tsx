// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { renderWithIntl } from "../../tests/support/render";
import { DashboardLayout, LogLayout, Page } from "./index";

/** UI-7 (audit P4): the named page layouts. Geometry is pinned in tests/e2e/ui-layouts.spec.ts. */
describe("LogLayout", () => {
  it("puts the side part first and the records second, each in its own column", () => {
    const { container } = renderWithIntl(
      <LogLayout side={<p>入力</p>}>
        <p>記録</p>
      </LogLayout>,
    );
    const layout = container.querySelector(".ui-layout--log")!;
    expect(layout).toHaveClass("ui-layout");
    expect([...layout.children].map((child) => [child.className, child.textContent])).toEqual([
      ["ui-layout__side", "入力"],
      ["ui-layout__main", "記録"],
    ]);
  });

  it("leaves the side column out when there is nothing for it", () => {
    const { container } = renderWithIntl(
      <LogLayout side={null}>
        <p>記録</p>
      </LogLayout>,
    );
    expect([...container.querySelector(".ui-layout--log")!.children].map((child) => child.className)).toEqual(["ui-layout__main"]);
  });
});

describe("DashboardLayout", () => {
  it("stacks its groups in one element, keeping the screen's own class and ref", () => {
    let element: HTMLDivElement | null = null;
    const { container } = renderWithIntl(
      <DashboardLayout className="td-grid" ref={(el) => void (element = el)}>
        <section>A</section>
        <section>B</section>
      </DashboardLayout>,
    );
    const layout = container.querySelector(".ui-layout--dashboard")!;
    expect(layout).toHaveClass("ui-layout", "td-grid");
    expect(layout.children).toHaveLength(2);
    expect(element).toBe(layout);
  });
});

describe("Page layout", () => {
  it("marks a form page (one column, capped width) and leaves other pages as they are", () => {
    const { container, rerender } = renderWithIntl(
      <Page title="新しい種目" layout="form">
        <p>本文</p>
      </Page>,
    );
    expect(container.querySelector(".ui-page")).toHaveClass("ui-page--form");
    rerender(
      <Page title="種目">
        <p>本文</p>
      </Page>,
    );
    expect(container.querySelector(".ui-page")!.className).toBe("ui-page");
  });
});
