// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { renderWithIntl } from "../../tests/support/render";
import { ActionBar, ActionBarState, BackLink, Badge, Button, Checkbox, Chip, ChipCheckbox, FloatingAction, FormSubmitBar, Notice } from "./index";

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
        <Badge tone="outline">見本</Badge>
      </>,
    );
    expect(screen.getByText("見本")).toHaveClass("ui-badge", "ui-badge--outline");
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

  it("stacks paragraphs and puts an action row under the text; the alert tone marks a refusal", () => {
    renderWithIntl(
      <Notice tone="alert" role="alert" title="完了できません" action={<Button>再送する</Button>}>
        <p>未送信の変更があります</p>
        <p>通信が戻ると送られます</p>
      </Notice>,
    );
    const note = screen.getByRole("alert");
    expect(note).toHaveClass("ui-notice", "ui-notice--alert");
    expect(note.querySelectorAll(".ui-notice__body > p")).toHaveLength(2);
    const action = screen.getByRole("button", { name: "再送する" });
    expect(action.parentElement).toHaveClass("ui-notice__action");
    expect(note.lastElementChild).toBe(action.parentElement);
  });

  it("has a help tone: a quiet rule, with its action at the end of the text's row", () => {
    renderWithIntl(
      <Notice tone="help" role="note" action={<Button>閉じる</Button>}>
        <p>ここに今日の記録がまとまります</p>
      </Notice>,
    );
    const note = screen.getByRole("note");
    expect(note).toHaveClass("ui-notice", "ui-notice--help");
    expect(note.lastElementChild).toBe(screen.getByRole("button", { name: "閉じる" }).parentElement);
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

describe("FloatingAction as a button", () => {
  it("is a primary button (busy, clickable) when it has no href", async () => {
    let clicks = 0;
    renderWithIntl(
      <>
        <FloatingAction onClick={() => (clicks += 1)}>空のセッションを開始</FloatingAction>
        <FloatingAction busy>開始中</FloatingAction>
      </>,
    );
    const start = screen.getByRole("button", { name: "空のセッションを開始" });
    expect(start).toHaveClass("ui-button", "ui-button--primary", "ui-floating-action");
    await userEvent.click(start);
    expect(clicks).toBe(1);
    expect(screen.getByRole("button", { name: "開始中" })).toHaveAttribute("aria-busy", "true");
  });
});

describe("FormSubmitBar", () => {
  it("holds the submit button and no state while idle; the form's live status sits right before the bar", () => {
    renderWithIntl(
      <FormSubmitBar status={{ state: "idle", label: "食品" }}>
        <Button type="submit">保存</Button>
      </FormSubmitBar>,
    );
    const button = screen.getByRole("button", { name: "保存" });
    const bar = button.parentElement!;
    expect(bar).toHaveClass("ui-submit-bar");
    expect(bar.querySelector(".ui-submit-bar__state")).toBeNull();
    const status = screen.getByRole("status");
    expect(status).toHaveClass("ui-submit-status");
    expect(status.nextElementSibling).toBe(bar);
    expect(status).toBeEmptyDOMElement();
  });

  it("announces the state once, in the live status with its reason and retry; the bar's mark and phrase are hidden from assistive tech (FIX-32)", () => {
    const onRetry = vi.fn();
    renderWithIntl(
      <FormSubmitBar status={{ state: "networkError", label: "食品", reason: "server", onRetry }}>
        <Button type="submit">保存</Button>
      </FormSubmitBar>,
    );
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("保存できませんでした");
    expect(status.querySelector(".ui-save-status__reason")).not.toBeNull();
    expect(screen.getByRole("button", { name: /食品/ })).toBeInTheDocument();
    const line = document.querySelector(".ui-submit-bar__state")!;
    expect(line).toHaveAttribute("aria-hidden", "true");
    expect(line).toHaveAttribute("data-state", "networkError");
    expect(line.querySelector(".ui-save-status__glyph")).toHaveTextContent("!");
    expect(line.querySelector(".ui-submit-bar__text")!.textContent).toBe(status.querySelector(".ui-save-status__text")!.textContent);
    // The bar never holds a live region or an action of its own.
    expect(line.closest(".ui-submit-bar")!.querySelectorAll('[role="status"], .ui-save-status__action')).toHaveLength(0);
  });

  it("draws the caller's own words in both places when given", () => {
    renderWithIntl(
      <FormSubmitBar status={{ state: "validationError", label: "Food", message: "Fix the name" }}>
        <Button type="submit">Save</Button>
      </FormSubmitBar>,
      { locale: "en" },
    );
    expect(document.querySelector(".ui-submit-bar__text")).toHaveTextContent("Fix the name");
    expect(screen.getByRole("status")).toHaveTextContent("Fix the name");
  });

  it("reads the state in English too", () => {
    renderWithIntl(
      <FormSubmitBar status={{ state: "saving", label: "Food" }}>
        <Button type="submit">Save</Button>
      </FormSubmitBar>,
      { locale: "en" },
    );
    expect(document.querySelector(".ui-submit-bar__state")!.textContent).toMatch(/Saving/);
  });
});

describe("Chip (DESIGN-4)", () => {
  it("is a toggle button: on carries aria-pressed and a ✓, off its own mark or none", async () => {
    function Toggle() {
      const [on, setOn] = useState(false);
      return (
        <Chip pressed={on} offMark="+" onClick={() => setOn(!on)}>
          1袋 (110 g)
        </Chip>
      );
    }
    renderWithIntl(
      <>
        <Toggle />
        <Chip pressed={false} tone="state" compact>
          ウォームアップ
        </Chip>
      </>,
    );
    const serving = screen.getByRole("button", { name: "1袋 (110 g)" });
    expect(serving).toHaveAttribute("type", "button");
    expect(serving).toHaveAttribute("aria-pressed", "false");
    expect(serving).toHaveClass("ui-chip");
    expect(serving.querySelector(".ui-chip__mark[aria-hidden='true']")).toHaveTextContent("+");
    await userEvent.click(serving);
    expect(serving).toHaveAttribute("aria-pressed", "true");
    expect(serving.querySelector(".ui-chip__mark")).toHaveTextContent("✓");

    const warmup = screen.getByRole("button", { name: "ウォームアップ" });
    expect(warmup).toHaveClass("ui-chip", "ui-chip--state", "ui-chip--compact");
    expect(warmup.querySelector(".ui-chip__mark")).toBeNull();
  });

  it("as a checkbox, the whole chip is the label: + while off, ✓ while on", async () => {
    function Tag() {
      const [on, setOn] = useState(false);
      return <ChipCheckbox label="胸" checked={on} onChange={(event) => setOn(event.target.checked)} />;
    }
    renderWithIntl(<Tag />);
    const box = screen.getByRole("checkbox", { name: "胸" });
    const chip = box.closest("label")!;
    expect(chip).toHaveClass("ui-chip");
    expect(chip.querySelector(".ui-chip__mark")).toHaveTextContent("+");
    await userEvent.click(chip);
    expect(box).toBeChecked();
    expect(chip.querySelector(".ui-chip__mark")).toHaveTextContent("✓");
  });
});

describe("ActionBar (DESIGN-4)", () => {
  it("holds the buttons and one state line that carries its save state", () => {
    renderWithIntl(
      <ActionBar data-testid="bar">
        <Button>追加</Button>
        <ActionBarState state="networkError">未送信</ActionBarState>
      </ActionBar>,
    );
    expect(screen.getByTestId("bar")).toHaveClass("ui-action-bar");
    const state = screen.getByText("未送信");
    expect(state).toHaveClass("ui-action-bar__state");
    expect(state).toHaveAttribute("data-state", "networkError");
  });
});
