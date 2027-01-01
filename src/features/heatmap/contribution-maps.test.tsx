// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MutationQueueProvider } from "@/client/provider";

import { renderWithIntl } from "../../../tests/support/render";
import { ContributionMaps } from "./contribution-maps";
import { CONTRIBUTIONS_QUERY_KEY } from "./queries";

/** A refetch that fails after the maps were shown keeps them and offers a retry (DESIGN.md States). */

const body = { today: "2026-11-29", from: "2025-11-30", workouts: [{ date: "2026-11-29", count: 5, level: 2 }], meals: [] };
const okResponse = () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const failure = () => new Response('{"error":{"code":"internal_error","message":"x"}}', { status: 500, headers: { "content-type": "application/json" } });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ContributionMaps", () => {
  it("keeps the maps when a refetch fails, shows Unavailable, and the retry clears it", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => okResponse());
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderWithIntl(
      <QueryClientProvider client={client}>
        {/* The maps live in the signed-in app, under its save queue (their own-change marker listens to it, GAP-19). */}
        <MutationQueueProvider>
          <ContributionMaps />
        </MutationQueueProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByTestId("heatmap-workouts")).toBeInTheDocument();
    expect(screen.getByTestId("heatmap-meals")).toBeInTheDocument();

    fetchMock.mockImplementation(async () => failure());
    await act(() => client.refetchQueries({ queryKey: CONTRIBUTIONS_QUERY_KEY }));
    expect(await screen.findByRole("alert")).toHaveTextContent("表示できません");
    expect(screen.getByTestId("heatmap-workouts")).toBeInTheDocument();

    fetchMock.mockImplementation(async () => okResponse());
    await userEvent.setup().click(screen.getByRole("button", { name: "再試行" }));
    await vi.waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("shows only the kinds it is given", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => okResponse());
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderWithIntl(
      <QueryClientProvider client={client}>
        <MutationQueueProvider>
          <ContributionMaps kinds={["meals"]} />
        </MutationQueueProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByTestId("heatmap-meals")).toBeInTheDocument();
    expect(screen.queryByTestId("heatmap-workouts")).toBeNull();
  });
});
