// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithIntl } from "../../tests/support/render";
import { DescribedOnly, Dialog, NumberField, SegmentedControl, TextField } from "./index";

/*
 * FIX-32: one "described only" mechanism for help that is read but not drawn (fields, dialogs, groups), the
 * whole accessible name of a radio group in one attribute, and the fill option of a segmented control.
 */
describe("described only (FIX-32)", () => {
  it("a field's hint stays its description but is not drawn, and takes no room", () => {
    renderWithIntl(
      <>
        <TextField label="タイムゾーンを検索" hint="都市名で探せます" describedOnly />
        <NumberField label="量" unit="g" hint="今回だけ" describedOnly />
      </>,
    );
    const search = screen.getByRole("textbox", { name: "タイムゾーンを検索" });
    expect(search).toHaveAccessibleDescription("都市名で探せます");
    const hint = document.getElementById(search.getAttribute("aria-describedby")!)!;
    expect(hint).toHaveAttribute("hidden");
    expect(hint).not.toHaveClass("ui-field__hint");
    expect(document.querySelector(".ui-field__hint")).toBeNull();
    expect(screen.getByRole("textbox", { name: "量" })).toHaveAccessibleDescription("今回だけ g");
  });

  it("a field without the option still draws its hint", () => {
    renderWithIntl(<TextField label="名前" hint="20 文字まで" />);
    const hint = document.querySelector(".ui-field__hint")!;
    expect(hint).toHaveTextContent("20 文字まで");
    expect(hint).not.toHaveAttribute("hidden");
  });

  it("a dialog's description is read but not drawn; without the option it is a drawn line", () => {
    const { unmount } = renderWithIntl(
      <Dialog open onClose={() => undefined} title="記録を訂正" description="食品は変えられません" describedOnly>
        <p>本文</p>
      </Dialog>,
    );
    const dialog = screen.getByRole("dialog", { name: "記録を訂正" });
    expect(dialog).toHaveAccessibleDescription("食品は変えられません");
    expect(document.getElementById(dialog.getAttribute("aria-describedby")!)).toHaveAttribute("hidden");
    expect(dialog.querySelector(".ui-dialog__description")).toBeNull();
    unmount();
    renderWithIntl(
      <Dialog open onClose={() => undefined} title="記録を訂正" description="食品は変えられません">
        <p>本文</p>
      </Dialog>,
    );
    expect(screen.getByRole("dialog").querySelector(".ui-dialog__description")).toHaveTextContent("食品は変えられません");
  });

  it("a group names its own help with DescribedOnly", () => {
    renderWithIntl(
      <fieldset aria-describedby="hint">
        <legend>今回の量</legend>
        <DescribedOnly id="hint">今回だけの量です</DescribedOnly>
      </fieldset>,
    );
    expect(screen.getByRole("group", { name: "今回の量" })).toHaveAccessibleDescription("今回だけの量です");
    expect(document.getElementById("hint")).toHaveAttribute("hidden");
  });
});

describe("SegmentedControl naming and fill (FIX-32)", () => {
  const options = [
    { value: "none", label: "なし" },
    { value: "added", label: "加重" },
  ] as const;

  it("takes a whole accessible name, with no space added between its parts", () => {
    renderWithIntl(<SegmentedControl label="負荷" aria-label="Pull-Up セット1の負荷" options={options} value="none" onChange={() => undefined} />);
    const group = screen.getByRole("radiogroup");
    expect(group).toHaveAccessibleName("Pull-Up セット1の負荷");
    expect(group).not.toHaveAttribute("aria-labelledby");
  });

  it("is named by its visible label otherwise, and marks fill on request", () => {
    const { container } = renderWithIntl(<SegmentedControl label="記録方法" fill options={options} value="none" onChange={() => undefined} />);
    expect(screen.getByRole("radiogroup")).toHaveAccessibleName("記録方法");
    expect(container.firstElementChild).toHaveClass("ui-segment", "ui-segment--fill");
  });
});
