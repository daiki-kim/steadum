// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { memoryStorage, MutationQueue } from "@/client/mutation-queue";
import { MutationQueueProvider } from "@/client/provider";
import { CONTRIBUTIONS_QUERY_KEY } from "@/features/heatmap";

import { renderWithIntl } from "../../../../tests/support/render";
import { OwnMaps } from "./maps";

/**
 * GAP-19: the intro's own maps read the server like the real maps, so today's square fades only on the first read
 * after the user's own save (useOwnChange), never on a re-fetch (M6). Guards the wiring in OwnMaps.
 */

const TODAY = "2026-11-29";
let sets = 0;
const respond = () =>
  new Response(JSON.stringify({ today: TODAY, from: "2025-11-30", workouts: sets > 0 ? [{ date: TODAY, count: sets, level: 0 }] : [], meals: [] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const today = () => screen.getByText("ワークアウトの継続").closest(".onb-map")!.querySelector<HTMLElement>(".ui-grid__mark[data-today]")!;

beforeEach(() => {
  sets = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => respond());
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })),
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        this.callback([{ target, contentRect: { width: 326 } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      disconnect() {}
      unobserve() {}
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("OwnMaps (GAP-19)", () => {
  it("a re-fetch changes today's shade with no marker; the user's own save that recounts the maps fades it", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const queue = new MutationQueue({ send: async () => ({ status: 200, data: { id: "x", version: 1 }, replayed: false }), storage: memoryStorage() });
    renderWithIntl(
      <QueryClientProvider client={client}>
        <MutationQueueProvider queue={queue}>
          <OwnMaps kinds={["workouts"]} today={TODAY} caption="today" />
        </MutationQueueProvider>
      </QueryClientProvider>,
    );
    await vi.waitFor(() => expect(today().dataset.level).toBe("0"));

    // Another device: a read with no save of the user's behind it.
    sets = 1;
    await act(() => client.refetchQueries({ queryKey: CONTRIBUTIONS_QUERY_KEY }));
    await vi.waitFor(() => expect(today().dataset.level).toBe("1"));
    expect(today().hasAttribute("data-changed")).toBe(false);

    // The user's own save, invalidating the maps as a session or food entry does.
    sets = 5;
    await act(async () => {
      queue.enqueue("slot", { method: "POST", path: "/api/v1/x", body: {} }, { invalidates: [[...CONTRIBUTIONS_QUERY_KEY]] });
    });
    await vi.waitFor(() => expect(today().dataset.level).toBe("2"));
    expect(today().hasAttribute("data-changed")).toBe(true);
  });
});
