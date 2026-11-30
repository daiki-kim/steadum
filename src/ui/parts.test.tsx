// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { renderWithIntl } from "../../tests/support/render";
import { BackLink, Badge, Button, Checkbox, FloatingAction, FormSubmitBar, Notice } from "./index";

/** UI-3: the parts every list, detail and edit screen shares (one look, one markup). */
describe("BackLink", () => {
  it("is a link with a hidden ← and its text in an underlined span", () => {
    renderWithIntl(<BackLink href="/meals/foods">食品カタログへ戻る</BackLink>);
    const link = screen.getByRole("link", { name: "食品カタログへ戻る" });
    expect(link).toHaveAttribute("href", "/meals/foods");
    expect(link).toHaveClass("ui-back-link");
    const arrow = link.querySelector("[aria-hidden='true']");
    expect(arrow).toHaveTextContent("←");
    expect(link.querySelector(".ui-back-link__text")).toHaveTextContent("食品カタログへ戻る");
  });
});

describe("Badge", () => {
  it("is a pill chip in words with an optional tone", () => {
    renderWithIntl(
      <>
        <Badge>共通</Badge>
        <Badge tone="archived">アーカイブ済み</Badge>
      </>,
    );
    expect(screen.getByText("共通")).toHaveClass("ui-badge");
    expect(screen.getByText("共通").className).toBe("ui-badge");
    expect(screen.getByText("アーカイブ済み")).toHaveClass("ui-badge", "ui-badge--archived");
  });
});

describe("Checkbox", () => {
  function Toggle() {
    const [checked, setChecked] = useState(false);
    return <Checkbox label="アーカイブ済みも表示" checked={checked} onChange={(event) => setChecked(event.target.checked)} />;
  }

  it("is a labelled checkbox the whole label toggles", async () => {
    renderWithIntl(<Toggle />);
    const box = screen.getByRole("checkbox", { name: "アーカイブ済みも表示" });
    expect(box.closest("label")).toHaveClass("ui-checkbox");
    await userEvent.click(screen.getByText("アーカイブ済みも表示"));
    expect(box).toBeChecked();
  });
});

describe("Notice", () => {
  it("is a ruled note with an optional title, forwarding attributes", () => {
    renderWithIntl(
      <Notice title="変更できない項目" id="note" role="note">
        記録に使われています
      </Notice>,
    );
    const note = screen.getByRole("note");
    expect(note).toHaveClass("ui-notice");
    expect(note).toHaveAttribute("id", "note");
    expect(note.querySelector(".ui-notice__title")).toHaveTextContent("変更できない項目");
    expect(note.querySelector(".ui-notice__body")).toHaveTextContent("記録に使われています");
  });

  it("has a plain (unruled) hint form", () => {
    renderWithIntl(<Notice plain>指標の説明</Notice>);
    expect(screen.getByText("指標の説明").closest(".ui-notice")).toHaveClass("ui-notice--plain");
  });
});

describe("FloatingAction", () => {
  it("is the screen's primary create link, marked to float on a phone", () => {
    renderWithIntl(<FloatingAction href="/meals/foods/new">食品を作成</FloatingAction>);
    const link = screen.getByRole("link", { name: "食品を作成" });
    expect(link).toHaveAttribute("href", "/meals/foods/new");
    expect(link).toHaveClass("ui-button", "ui-button--primary", "ui-floating-action");
  });
});

describe("FormSubmitBar", () => {
  it("holds the submit button and no state line while idle", () => {
    renderWithIntl(
      <FormSubmitBar state="idle">
        <Button type="submit">保存</Button>
      </FormSubmitBar>,
    );
    const button = screen.getByRole("button", { name: "保存" });
    expect(button.parentElement).toHaveClass("ui-submit-bar");
    expect(button.parentElement!.querySelector(".ui-submit-bar__state")).toBeNull();
  });

  it("adds the one-line state in the save words, hidden from assistive tech (the announced one is in the form)", () => {
    renderWithIntl(
      <FormSubmitBar state="networkError">
        <Button type="submit">保存</Button>
      </FormSubmitBar>,
    );
    const line = document.querySelector(".ui-submit-bar__state")!;
    expect(line).toHaveTextContent("通信できず保存できませんでした(入力は保持しています)");
    expect(line).toHaveAttribute("aria-hidden", "true");
    expect(line).toHaveAttribute("data-state", "networkError");
  });

  it("reads the state in English too", () => {
    renderWithIntl(
      <FormSubmitBar state="saving">
        <Button type="submit">Save</Button>
      </FormSubmitBar>,
      { locale: "en" },
    );
    expect(document.querySelector(".ui-submit-bar__state")!.textContent).toMatch(/Saving/);
  });
});
