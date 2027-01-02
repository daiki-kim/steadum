// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithIntl } from "../../../tests/support/render";
import { NEWS_STATUS_KEY } from "@/ui/shell/news-status";

import { NewsScreen } from "./news-screen";
import { NEWS_LIST_KEY, type NewsList } from "./queries";

const NEWEST = "2027-01-05T00:00:00.000Z";
const list = (seenAt: string | null, items: Partial<NewsList["items"][number]>[]): NewsList => ({
  seenAt,
  items: items.map((item, i) => ({ id: `00000000-0000-4000-8000-00000000000${i}`, title: `T${i}`, body: `B${i}`, lang: "ja", publishedAt: NEWEST, ...item })),
});
const THREE = [
  { title: "食品の検索が広がりました", publishedAt: NEWEST },
  { title: "メンテナンスのお知らせ", publishedAt: "2027-01-03T00:00:00.000Z" },
  { title: "ベータ版を公開しました", publishedAt: "2026-12-30T00:00:00.000Z" },
];

type Reply = { status: number; body?: unknown };
const fetchMock = vi.fn<typeof fetch>();
let replies: { list: NewsList; seen: Reply };

beforeEach(() => {
  replies = { list: list("2027-01-01T00:00:00.000Z", THREE), seen: { status: 204 } };
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input, init) => {
    const path = String(input);
    if (path === "/api/v1/news") return new Response(JSON.stringify(replies.list), { status: 200 });
    if (path === "/api/v1/news/seen" && init?.method === "PUT") return new Response(null, { status: replies.seen.status });
    return new Response("{}", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const puts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT");

function visit(client: QueryClient, locale: "ja" | "en" = "ja", timeZone = "Asia/Tokyo") {
  return renderWithIntl(
    <QueryClientProvider client={client}>
      <NewsScreen />
    </QueryClientProvider>,
    { locale, timeZone },
  );
}
const newClient = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(NEWS_STATUS_KEY, { unread: 2 });
  return client;
};
const badges = () => screen.queryAllByRole("article").map((article) => [within(article).getByRole("heading").textContent, within(article).queryByText("新着") !== null]);

describe("NewsScreen (DESIGN-9 §3.2)", () => {
  it("marks 新着 on the items published after the arrival read state, newest first, each an article with its anchor", async () => {
    const view = visit(newClient());
    await screen.findByRole("heading", { level: 2, name: "食品の検索が広がりました" });
    expect(badges()).toEqual([
      ["食品の検索が広がりました", true],
      ["メンテナンスのお知らせ", true],
      ["ベータ版を公開しました", false],
    ]);
    expect(view.container.querySelector("article")).toHaveAttribute("id", "news-00000000-0000-4000-8000-000000000000");
    expect(view.container.querySelector("article time")).toHaveTextContent("2027/01/05");
  });

  it("marks read up to the newest item shown (not now), with an Idempotency-Key, then zeroes the bell and keeps 新着 for this visit", async () => {
    const client = newClient();
    visit(client);
    await waitFor(() => expect(puts()).toHaveLength(1));
    const [, init] = puts()[0]!;
    expect(JSON.parse(String(init!.body))).toEqual({ through: NEWEST });
    expect(new Headers(init!.headers).get("idempotency-key")).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => expect(client.getQueryData(NEWS_STATUS_KEY)).toEqual({ unread: 0 }));
    expect(badges().map(([, isNew]) => isNew)).toEqual([true, true, false]);
  });

  it("shows no 新着 on the next visit, once the page has marked them read", async () => {
    const client = newClient();
    const first = visit(client);
    await waitFor(() => expect(client.getQueryData(NEWS_STATUS_KEY)).toEqual({ unread: 0 }));
    expect((client.getQueryData(NEWS_LIST_KEY) as NewsList).seenAt).toBe(NEWEST);
    first.unmount();
    replies.list = list(NEWEST, THREE);
    visit(client);
    await screen.findByRole("heading", { level: 2, name: "食品の検索が広がりました" });
    expect(badges().map(([, isNew]) => isNew)).toEqual([false, false, false]);
  });

  it("stays silent when the mark fails: the bell keeps its count, and the next visit shows 新着 and marks again", async () => {
    replies.seen = { status: 500 };
    const client = newClient();
    const first = visit(client);
    await waitFor(() => expect(puts()).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(client.getQueryData(NEWS_STATUS_KEY)).toEqual({ unread: 2 });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(badges().map(([, isNew]) => isNew)).toEqual([true, true, false]);
    first.unmount();
    replies.seen = { status: 204 };
    visit(client);
    await screen.findByRole("heading", { level: 2, name: "食品の検索が広がりました" });
    expect(badges().map(([, isNew]) => isNew)).toEqual([true, true, false]);
    await waitFor(() => expect(puts()).toHaveLength(2));
  });

  it("dates each item in the owner's time zone, not the host's or UTC (a publish just after midnight in Tokyo)", async () => {
    // 2027-01-04 15:30 UTC is 2027-01-05 00:30 in Tokyo and 2027-01-04 07:30 in Los Angeles.
    replies.list = list("2027-01-01T00:00:00.000Z", [{ title: "境目", publishedAt: "2027-01-04T15:30:00.000Z" }]);
    const tokyo = visit(newClient(), "ja", "Asia/Tokyo");
    expect(await tokyo.findByText("2027/01/05")).toBeInTheDocument();
    tokyo.unmount();
    const angeles = visit(newClient(), "ja", "America/Los_Angeles");
    expect(await angeles.findByText("2027/01/04")).toBeInTheDocument();
    expect(angeles.container.querySelector("time")).toHaveAttribute("dateTime", "2027-01-04T15:30:00.000Z");
  });

  it("keeps the bell at 0 when a count read that started before the mark answers after it", async () => {
    const client = newClient();
    let answer: (response: Response) => void = () => undefined;
    fetchMock.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path === "/api/v1/news") return new Response(JSON.stringify(replies.list), { status: 200 });
      if (path === "/api/v1/news/status") return new Promise<Response>((resolve) => (answer = resolve));
      if (init?.method === "PUT") return new Response(null, { status: 204 });
      return new Response("{}", { status: 404 });
    });
    // A re-read of the count on its way when the page marks the news read; it answers with the old count afterwards.
    void client.fetchQuery({ queryKey: NEWS_STATUS_KEY, queryFn: async () => (await fetch("/api/v1/news/status")).json(), staleTime: 0 }).catch(() => undefined);
    visit(client);
    await waitFor(() => expect(client.getQueryData(NEWS_STATUS_KEY)).toEqual({ unread: 0 }));
    answer(new Response(JSON.stringify({ unread: 2 }), { status: 200 }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(client.getQueryData(NEWS_STATUS_KEY)).toEqual({ unread: 0 });
  });

  it("shows the empty heading inside the card and marks nothing when there is no news", async () => {
    replies.list = list("2027-01-01T00:00:00.000Z", []);
    const view = visit(newClient());
    const empty = await screen.findByRole("heading", { level: 2, name: "お知らせはありません" });
    expect(empty.closest(".ui-card")).not.toBeNull();
    expect(view.container.querySelectorAll("article")).toHaveLength(0);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(puts()).toHaveLength(0);
  });

  it("in English, names the page and the badge in English and marks a Japanese fallback item lang=ja", async () => {
    replies.list = list("2027-01-04T00:00:00.000Z", [
      { title: "Food search", body: "Now by reading.", lang: "en", publishedAt: NEWEST },
      { title: "メンテナンス", body: "保存できません。", lang: "ja", publishedAt: "2027-01-03T00:00:00.000Z" },
    ]);
    visit(newClient(), "en");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("News");
    const fallback = await screen.findByRole("heading", { level: 2, name: "メンテナンス" });
    expect(fallback).toHaveAttribute("lang", "ja");
    expect(fallback.closest("article")!.querySelector(".ui-text-blocks")).toHaveAttribute("lang", "ja");
    const english = screen.getByRole("heading", { level: 2, name: "Food search" });
    expect(english).not.toHaveAttribute("lang");
    expect(within(english.closest("article")!).getByText("New")).toBeInTheDocument();
    expect(english.closest("article")!.querySelector("time")).toHaveTextContent("Jan 5, 2027");
  });
});
