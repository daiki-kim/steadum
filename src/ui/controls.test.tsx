// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { renderWithIntl } from "../../tests/support/render";
import { Button, NumberField, SegmentedControl, SelectField, TextField } from "./index";

describe("Button", () => {
  it("is a non-submitting button by default with the tap-target class", () => {
    renderWithIntl(<Button>保存</Button>);
    const button = screen.getByRole("button", { name: "保存" });
    expect(button).toHaveAttribute("type", "button");
    expect(button).toHaveClass("ui-button", "ui-button--primary");
  });

  it("applies the variant and forwards clicks", async () => {
    const onClick = vi.fn();
    renderWithIntl(
      <Button variant="secondary" onClick={onClick}>
        キャンセル
      </Button>,
    );
    const button = screen.getByRole("button", { name: "キャンセル" });
    expect(button).toHaveClass("ui-button--secondary");
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("is reachable and activatable with the keyboard", async () => {
    const onClick = vi.fn();
    renderWithIntl(<Button onClick={onClick}>追加</Button>);
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "追加" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard(" ");
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it("marks a busy button and blocks a second activation", async () => {
    const onClick = vi.fn();
    renderWithIntl(
      <Button busy onClick={onClick}>
        保存
      </Button>,
    );
    const button = screen.getByRole("button", { name: "保存" });
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button).toBeDisabled();
    await userEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe("TextField", () => {
  it("shows its label as visible text tied to the input", () => {
    renderWithIntl(<TextField label="表示名" defaultValue="" />);
    const input = screen.getByLabelText("表示名");
    expect(input.tagName).toBe("INPUT");
    const label = screen.getByText("表示名");
    expect(label.tagName).toBe("LABEL");
    expect(label).not.toHaveClass("sr-only");
    expect(input).toHaveClass("ui-field__input");
  });

  it("describes the input with its hint and error, and marks it invalid", () => {
    renderWithIntl(<TextField label="表示名" hint="20 文字まで" error="入力してください" defaultValue="" />);
    const input = screen.getByLabelText("表示名");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription("20 文字まで 入力してください");
  });

  it("is not marked invalid without an error", () => {
    renderWithIntl(<TextField label="表示名" defaultValue="" />);
    expect(screen.getByLabelText("表示名")).not.toHaveAttribute("aria-invalid");
  });

  it("accepts typed text", async () => {
    renderWithIntl(<TextField label="メモ" defaultValue="" />);
    const input = screen.getByLabelText("メモ");
    await userEvent.type(input, "脚の日");
    expect(input).toHaveValue("脚の日");
  });
});

describe("NumberField", () => {
  it("opens the decimal keypad and keeps the label visible", () => {
    renderWithIntl(<NumberField label="重量" unit="kg" defaultValue="" />);
    const input = screen.getByLabelText("重量");
    expect(input).toHaveAttribute("type", "text");
    expect(input).toHaveAttribute("inputmode", "decimal");
    expect(screen.getByText("重量").tagName).toBe("LABEL");
  });

  it("announces the unit as part of the description and shows it", () => {
    renderWithIntl(<NumberField label="重量" unit="kg" error="0 より大きい値を入力してください" defaultValue="" />);
    const input = screen.getByLabelText("重量");
    expect(screen.getByText("kg")).toBeVisible();
    expect(input).toHaveAccessibleDescription("kg 0 より大きい値を入力してください");
    expect(input).toHaveAttribute("aria-invalid", "true");
  });

  it("can ask for the integer keypad", () => {
    renderWithIntl(<NumberField label="回数" inputMode="numeric" defaultValue="" />);
    expect(screen.getByLabelText("回数")).toHaveAttribute("inputmode", "numeric");
  });
});

function Segments({ onChange = () => {} }: { onChange?: (value: string) => void }) {
  const [value, setValue] = useState("week");
  return (
    <SegmentedControl
      label="期間"
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange(next);
      }}
      options={[
        { value: "week", label: "週" },
        { value: "month", label: "月" },
        { value: "year", label: "年" },
      ]}
    />
  );
}

describe("SegmentedControl", () => {
  it("is a labelled radio group whose selection is not shown by color alone", () => {
    renderWithIntl(<Segments />);
    const group = screen.getByRole("radiogroup", { name: "期間" });
    expect(group).toBeInTheDocument();
    expect(screen.getByText("期間")).toBeVisible();
    const selected = screen.getByRole("radio", { name: "週" });
    expect(selected).toHaveAttribute("aria-checked", "true");
    expect(selected).toHaveClass("ui-segment__option", "is-selected");
    expect(screen.getByRole("radio", { name: "月" })).toHaveAttribute("aria-checked", "false");
  });

  it("selects on click", async () => {
    const onChange = vi.fn();
    renderWithIntl(<Segments onChange={onChange} />);
    await userEvent.click(screen.getByRole("radio", { name: "年" }));
    expect(onChange).toHaveBeenCalledWith("year");
    expect(screen.getByRole("radio", { name: "年" })).toHaveAttribute("aria-checked", "true");
  });

  it("has one tab stop and moves the selection with the arrow, Home and End keys", async () => {
    renderWithIntl(<Segments />);
    await userEvent.tab();
    expect(screen.getByRole("radio", { name: "週" })).toHaveFocus();

    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "月" })).toHaveFocus();
    expect(screen.getByRole("radio", { name: "月" })).toHaveAttribute("aria-checked", "true");

    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("radio", { name: "年" })).toHaveAttribute("aria-checked", "true");

    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "週" })).toHaveAttribute("aria-checked", "true");

    await userEvent.keyboard("{ArrowLeft}");
    expect(screen.getByRole("radio", { name: "年" })).toHaveAttribute("aria-checked", "true");

    await userEvent.keyboard("{Home}");
    expect(screen.getByRole("radio", { name: "週" })).toHaveFocus();
    await userEvent.keyboard("{End}");
    expect(screen.getByRole("radio", { name: "年" })).toHaveFocus();

    const tabStops = screen.getAllByRole("radio").filter((radio) => radio.tabIndex === 0);
    expect(tabStops).toHaveLength(1);
  });
});

describe("SelectField (FIX-13)", () => {
  function Kind({ error }: { error?: string }) {
    const [value, setValue] = useState("count");
    return (
      <SelectField label="単位" value={value} error={error} onChange={(event) => setValue(event.target.value)}>
        <option value="count">個</option>
        <option value="grams">g</option>
      </SelectField>
    );
  }

  it("is a native select named by its visible label, in the shared field look", async () => {
    renderWithIntl(<Kind />);
    const select = screen.getByRole("combobox", { name: "単位" });
    expect(select.tagName).toBe("SELECT");
    expect(select).toHaveClass("ui-field__input", "ui-field__input--select");
    await userEvent.selectOptions(select, "grams");
    expect(select).toHaveValue("grams");
  });

  it("draws its arrow as one decorative icon beside the select, not a background", () => {
    renderWithIntl(<Kind />);
    const select = screen.getByRole("combobox", { name: "単位" });
    const arrows = select.parentElement!.querySelectorAll(".ui-field__arrow");
    expect(arrows).toHaveLength(1);
    expect(arrows[0]!.tagName.toLowerCase()).toBe("svg");
    expect(arrows[0]).toHaveAttribute("aria-hidden", "true");
    expect(select.nextElementSibling).toBe(arrows[0]);
  });

  it("marks an error and reads it as the description", () => {
    renderWithIntl(<Kind error="選んでください" />);
    const select = screen.getByRole("combobox", { name: "単位" });
    expect(select).toHaveAttribute("aria-invalid", "true");
    expect(select).toHaveAccessibleDescription("選んでください");
  });
});
