// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithIntl } from "../../tests/support/render";
import { Unavailable } from "./index";

/** UI-8: a failed read inside a card or group titles itself one level below it, not as a page-level h2. */
describe("Unavailable headingLevel", () => {
  it("is an h2 by default (a page-level read)", () => {
    renderWithIntl(<Unavailable />);
    expect(screen.getByRole("alert").querySelector(".ui-unavailable__title")!.tagName).toBe("H2");
  });

  it.each([3, 4, 5] as const)("takes level %i inside a group, a card or under a card's subtitle (UI-9)", (level) => {
    renderWithIntl(<Unavailable headingLevel={level} />);
    const title = screen.getByRole("heading", { level });
    expect(title).toHaveClass("ui-unavailable__title");
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
  });
});
