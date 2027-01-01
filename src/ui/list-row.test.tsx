// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { renderWithIntl } from "../../tests/support/render";
import { Badge, Button, List, ListItem, ListRow } from "./index";

/** UI-5 (audit P2): one row anatomy for every list — name line, meta, badges, body, nested list, actions. */
describe("List", () => {
  it("is a bare list (ul, or ol when ordered), two columns from 1024px on request", () => {
    renderWithIntl(
      <>
        <List aria-label="種目">
          <ListRow title="A" />
        </List>
        <List ordered columns={2} aria-label="セッション">
          <ListRow title="B" />
        </List>
      </>,
    );
    const plain = screen.getByRole("list", { name: "種目" });
    expect(plain.tagName).toBe("UL");
    expect(plain.className).toBe("ui-list");
    const ordered = screen.getByRole("list", { name: "セッション" });
    expect(ordered.tagName).toBe("OL");
    expect(ordered).toHaveClass("ui-list", "ui-list--columns");
  });
});

describe("ListRow", () => {
  it("renders its slots in one order: main (name line, meta, badges), body, nested list, actions, status, editor", () => {
    renderWithIntl(
      <List>
        <ListRow
          data-testid="row"
          title="ベンチプレス"
          aside="320 kcal"
          meta={["胸 · バーベル", "3 セット"]}
          badges={<Badge>共通</Badge>}
          body={<p>本文</p>}
          nested={<ul aria-label="入れ子" />}
          actions={<Button variant="secondary">修正</Button>}
          status={<p>状態</p>}
          editor={<form aria-label="修正フォーム" />}
        >
          <dialog />
        </ListRow>
      </List>,
    );
    const row = screen.getByTestId("row");
    expect(row.tagName).toBe("LI");
    expect(row.className).toBe("ui-list-row");
    expect([...row.children].map((child) => child.className.split(" ")[0] || child.tagName.toLowerCase())).toEqual([
      "ui-list-row__main",
      "ui-list-row__body",
      "ui-list-row__nested",
      "ui-list-row__actions",
      "ui-list-row__status",
      "ui-list-row__editor",
      "dialog",
    ]);
    const main = row.querySelector(".ui-list-row__main")!;
    expect([...main.children].map((child) => child.className)).toEqual(["ui-list-row__head", "ui-list-row__meta", "ui-list-row__meta", "ui-list-row__badges"]);
    const head = main.querySelector(".ui-list-row__head")!;
    expect([...head.children].map((child) => [child.className, child.textContent])).toEqual([
      ["ui-list-row__title", "ベンチプレス"],
      ["ui-list-row__aside", "320 kcal"],
    ]);
  });

  it("leaves out the slots it is not given", () => {
    renderWithIntl(
      <List>
        <ListRow data-testid="row" title="胸の日" />
      </List>,
    );
    const row = screen.getByTestId("row");
    expect(row.children).toHaveLength(1);
    expect(row.querySelector(".ui-list-row__main")!.children).toHaveLength(1);
    expect(row.querySelector(".ui-list-row__aside")).toBeNull();
  });

  it("is a link on its main part when it opens something, and the whole row is that link when nothing follows", () => {
    renderWithIntl(
      <List>
        <ListRow data-testid="alone" title="胸の日" meta="ベンチプレス" href="/workouts/templates/1" />
        <ListRow data-testid="more" title="朝定食" href="/meals/menus/1" actions={<Button variant="secondary">食事に追加</Button>} />
      </List>,
    );
    const link = screen.getByRole("link", { name: /胸の日/ });
    expect(link).toHaveAttribute("href", "/workouts/templates/1");
    expect(link).toHaveClass("ui-list-row__main", "ui-list-row__target", "ui-list-row__target--alone");
    expect(screen.getByTestId("alone").firstElementChild).toBe(link);
    const other = screen.getByRole("link", { name: /朝定食/ });
    expect(other).toHaveClass("ui-list-row__target");
    expect(other).not.toHaveClass("ui-list-row__target--alone");
    // The actions sit outside the link (no button inside an anchor).
    expect(other.querySelector("button")).toBeNull();
  });

  it("is a button when it hands the item to the caller", async () => {
    const onSelect = vi.fn();
    renderWithIntl(
      <List>
        <ListRow title="鶏むね肉" meta="100 g あたり" targetLabel="鶏むね肉 を選ぶ" onSelect={onSelect} />
      </List>,
    );
    await userEvent.click(screen.getByRole("button", { name: "鶏むね肉 を選ぶ" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "鶏むね肉 を選ぶ" })).toHaveAttribute("type", "button");
  });

  it("can be named by its title alone, with meta and badges as the description (WCAG 2.5.3)", () => {
    renderWithIntl(
      <List>
        <ListRow title="ベンチプレス" meta="胸 · バーベル" badges={<Badge>共通</Badge>} href="/x" nameByTitle />
      </List>,
    );
    const link = screen.getByRole("link", { name: "ベンチプレス" });
    expect(link).toHaveAccessibleDescription("胸 · バーベル 共通");
  });

  it("titles a row that names a record with a heading when it is not itself a link", () => {
    renderWithIntl(
      <List>
        <ListRow title="2026/06/15(月)" titleAs="h3" meta="70 kg" />
      </List>,
    );
    expect(screen.getByRole("heading", { level: 3, name: "2026/06/15(月)" })).toHaveClass("ui-list-row__title");
  });

  it("marks a row that is not sent yet", () => {
    renderWithIntl(
      <List>
        <ListRow data-testid="row" title="送信待ち" tone="pending" />
      </List>,
    );
    expect(screen.getByTestId("row")).toHaveClass("ui-list-row", "ui-list-row--pending");
  });

  it("draws an action aside (the word for what the row opens) with a decorative chevron, a figure without (UI-9)", () => {
    renderWithIntl(
      <List>
        <ListRow data-testid="action" title="胸トレ" aside="開く" asideAction href="/workouts/sessions/1" />
        <ListRow data-testid="figure" title="昼食" aside="320 kcal" />
      </List>,
    );
    const action = screen.getByTestId("action").querySelector(".ui-list-row__aside")!;
    expect(action).toHaveClass("ui-list-row__aside", "ui-list-row__aside--action");
    expect(action).toHaveTextContent(/^開く$/);
    const chevron = action.querySelector("svg.ui-list-row__chevron")!;
    expect(chevron.getAttribute("aria-hidden")).toBe("true");
    const figure = screen.getByTestId("figure").querySelector(".ui-list-row__aside")!;
    expect(figure.className).toBe("ui-list-row__aside");
    expect(figure.querySelector("svg")).toBeNull();
  });
});

describe("a chevron alone (DESIGN-6)", () => {
  it("draws the chevron with no word, with the action aside's icon and class, hidden from the accessible name", () => {
    renderWithIntl(
      <List>
        <ListRow data-testid="row" title="言語とタイムゾーン" meta="日本語 · Asia/Tokyo" chevron href="/settings/locale" />
        <ListRow data-testid="plain" title="昼食" href="/meals" />
      </List>,
    );
    const aside = screen.getByTestId("row").querySelector(".ui-list-row__aside")!;
    expect(aside).toHaveClass("ui-list-row__aside", "ui-list-row__aside--action");
    expect(aside).toHaveTextContent(/^$/);
    const chevron = aside.querySelector("svg.ui-list-row__chevron")!;
    expect(chevron.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByRole("link", { name: /^言語とタイムゾーン\s*日本語 · Asia\/Tokyo$/ })).toHaveAttribute("href", "/settings/locale");
    // Without the option a row draws no chevron.
    expect(screen.getByTestId("plain").querySelector("svg")).toBeNull();
  });
});

describe("a leaving row (DESIGN-4)", () => {
  it("is inert while it fades out, so its controls leave the tab order and the accessibility tree", () => {
    renderWithIntl(
      <List>
        <ListRow title="鶏むね" actions={<Button variant="secondary">削除</Button>} leaving />
        <ListItem leaving>
          <button type="button">セットを削除</button>
        </ListItem>
        <ListRow title="ごはん" actions={<Button variant="secondary">訂正</Button>} />
      </List>,
    );
    const [chicken, set, rice] = screen.getAllByRole("listitem", { hidden: true });
    expect(chicken).toHaveAttribute("inert");
    expect(set).toHaveAttribute("inert");
    expect(rice).not.toHaveAttribute("inert");
    // jsdom does not apply inert; the browser does (tests/e2e/motion.spec.ts checks the tab order).
    expect(screen.getByRole("button", { name: "削除" }).closest("[inert]")).toBe(chicken);
    expect(screen.getByRole("button", { name: "セットを削除" }).closest("[inert]")).toBe(set);
    expect(screen.getByRole("button", { name: "訂正" }).closest("[inert]")).toBeNull();
  });
});

describe("ListRow inlineActions (FIX-32)", () => {
  it("marks a row whose actions sit at the end of its lines once it has room, only when it has actions", () => {
    renderWithIntl(
      <List aria-label="記録">
        <ListRow title="2026/06/15" meta="71.2 kg" inlineActions actions={<Button variant="secondary">訂正</Button>} />
        <ListRow title="2026/06/08" meta="71.6 kg" inlineActions />
        <ListRow title="2026/06/01" meta="72.1 kg" actions={<Button variant="secondary">訂正</Button>} />
      </List>,
    );
    const rows = screen.getAllByRole("listitem");
    expect(rows[0]).toHaveClass("ui-list-row--inline-actions");
    expect(rows[1]).not.toHaveClass("ui-list-row--inline-actions");
    expect(rows[2]).not.toHaveClass("ui-list-row--inline-actions");
    // The order of the parts stays the row's own (name line, meta, then actions) for assistive tech.
    const parts = Array.from(rows[0]!.children, (child) => child.className);
    expect(parts).toEqual(["ui-list-row__main", "ui-list-row__actions"]);
  });
});
