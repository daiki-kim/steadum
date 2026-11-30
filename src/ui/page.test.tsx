// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { renderWithIntl } from "../../tests/support/render";
import { Badge, FloatingAction, Page, ResourceView, type ResourceQuery } from "./index";

/**
 * UI-4: one page frame for every list, detail and edit screen (BackLink →
 * title row with meta and actions → notices → body → optional bar), and one
 * read-state wrapper (loading, unavailable, not found, keep data on a failed
 * re-fetch).
 */
describe("Page", () => {
  it("renders its slots in one order: back link, title row (title, meta, secondary, primary), notices, body, bar", () => {
    const { container } = renderWithIntl(
      <Page
        back={{ href: "/meals/foods", label: "食品カタログへ戻る" }}
        title="ごはん"
        meta={<Badge>共通</Badge>}
        secondary={<a href="/x">推移を見る</a>}
        primary={<FloatingAction href="/new">作成</FloatingAction>}
        notices={<p>拒否された変更</p>}
        bar={<button type="button">保存</button>}
      >
        <p>本文</p>
      </Page>,
    );
    const page = container.querySelector(".ui-page")!;
    expect(page).not.toBeNull();
    const slots = [...page.children].map((child) => child.className.split(" ")[0]);
    expect(slots).toEqual(["ui-back-link", "ui-page__header", "ui-page__notices", "ui-page__body", "ui-page__bar"]);
    const header = page.querySelector(".ui-page__header")!;
    const title = within(header as HTMLElement).getByRole("heading", { level: 1, name: "ごはん" });
    expect(title).toHaveClass("ui-page-title", "ui-page__title");
    expect(header.querySelector(".ui-page__meta")).toHaveTextContent("共通");
    // The secondary action comes before the primary one on the right of the title row.
    const actions = [...header.querySelector(".ui-page__actions")!.children].map((el) => el.textContent);
    expect(actions).toEqual(["推移を見る", "作成"]);
    expect(page.querySelector(".ui-page__notices")).toHaveTextContent("拒否された変更");
    expect(page.querySelector(".ui-page__body")).toHaveTextContent("本文");
    expect(page.querySelector(".ui-page__bar")).toHaveTextContent("保存");
    expect(screen.getByRole("link", { name: "食品カタログへ戻る" })).toHaveAttribute("href", "/meals/foods");
  });

  it("leaves out the slots it is not given (no empty action row, meta or bar)", () => {
    const { container } = renderWithIntl(
      <Page title="ワークアウト履歴">
        <p>本文</p>
      </Page>,
    );
    const page = container.querySelector(".ui-page")!;
    expect(page.querySelector(".ui-back-link")).toBeNull();
    expect(page.querySelector(".ui-page__meta")).toBeNull();
    expect(page.querySelector(".ui-page__actions")).toBeNull();
    expect(page.querySelector(".ui-page__bar")).toBeNull();
    // The notices slot stays (a live list of refusals fills it later) and takes no room while empty (CSS :empty).
    expect(page.querySelector(".ui-page__notices")).toBeEmptyDOMElement();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });
});

function query<T>(overrides: Partial<ResourceQuery<T>>): ResourceQuery<T> {
  return { data: undefined, isPending: false, isError: false, refetch: vi.fn(), ...overrides };
}

const notFound = { title: "食品が見つかりません", backHref: "/meals/foods", backLabel: "食品カタログへ戻る" };

describe("ResourceView", () => {
  it("shows a busy status while the first read is pending, with an optional label", () => {
    renderWithIntl(<ResourceView query={query<string>({ isPending: true })} loadingLabel="推移を読み込み中">{(data) => <p>{data}</p>}</ResourceView>);
    expect(screen.getByRole("status")).toHaveTextContent("推移を読み込み中");
  });

  it("shows the shared Unavailable with a retry when the first read failed", async () => {
    const refetch = vi.fn();
    renderWithIntl(<ResourceView query={query<string>({ isError: true, refetch })} notFound={notFound}>{(data) => <p>{data}</p>}</ResourceView>);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("通信できなかったため、内容を表示できませんでした。");
    await userEvent.click(within(alert).getByRole("button", { name: "再試行" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("shows the standard not-found (title, fixed body, back to the list) when the read answered null", () => {
    renderWithIntl(<ResourceView query={query<string>({ data: null })} notFound={notFound}>{(data) => <p>{data}</p>}</ResourceView>);
    expect(screen.getByRole("heading", { name: "食品が見つかりません" })).toBeVisible();
    expect(screen.getByText("削除されたか、URL が正しくありません。")).toBeVisible();
    expect(screen.getByRole("link", { name: "食品カタログへ戻る" })).toHaveAttribute("href", "/meals/foods");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("renders the data, and keeps it with an Unavailable below when a re-fetch fails (B-040)", async () => {
    const refetch = vi.fn();
    const { container, rerender } = renderWithIntl(<ResourceView query={query({ data: "ごはん", refetch })}>{(data) => <p>{data}</p>}</ResourceView>);
    expect(screen.getByText("ごはん")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();

    rerender(<ResourceView query={query({ data: "ごはん", isError: true, refetch })}>{(data) => <p>{data}</p>}</ResourceView>);
    expect(screen.getByText("ごはん")).toBeVisible();
    const alert = screen.getByRole("alert");
    // Below the shown data, not instead of it.
    expect([...container.children].map((el) => el.tagName)).toEqual(["P", "DIV"]);
    expect(container.lastElementChild).toBe(alert);
    await userEvent.click(within(alert).getByRole("button", { name: "再試行" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
