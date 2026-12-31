// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { memoryStorage, MutationQueue } from "@/client/mutation-queue";
import { MutationQueueProvider } from "@/client/provider";

import { renderWithIntl } from "../../../tests/support/render";
import { ContributionMaps } from "./contribution-maps";
import { CONTRIBUTIONS_QUERY_KEY } from "./queries";

/**
 * GAP-19 (spec 11.1-5, M6): today's square fades to its new level only when the user's own save in this tab
 * changed it, never on a re-fetch. Guards against marking every level change since mount (MOTION-2's rule), and
 * against losing the user's change when the maps were not on screen while it was saved.
 */

const TODAY = "2026-11-29";
let sets = 0;
const respond = () =>
  new Response(JSON.stringify({ today: TODAY, from: "2025-11-30", workouts: sets > 0 ? [{ date: TODAY, count: sets, level: 0 }] : [], meals: [] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const today = () => screen.getByTestId("heatmap-workouts").querySelector<HTMLElement>(`a[data-date="${TODAY}"] .ui-grid__mark`)!;

beforeEach(() => {
  sets = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => respond());
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const queue = new MutationQueue({ send: async () => ({ status: 200, data: { id: "x", version: 1 }, replayed: false }), storage: memoryStorage() });
  const tree = (maps: boolean) => (
    <QueryClientProvider client={client}>
      <MutationQueueProvider queue={queue}>{maps ? <ContributionMaps kinds={["workouts"]} /> : <p>elsewhere</p>}</MutationQueueProvider>
    </QueryClientProvider>
  );
  const view = renderWithIntl(tree(true));
  /** A save of the user's own through the queue, as the session and meals screens send it. */
  const save = async (invalidates: unknown[][], next: number) => {
    sets = next;
    await act(async () => {
      queue.enqueue(`slot-${next}`, { method: "POST", path: "/api/v1/x", body: {} }, { invalidates });
    });
  };
  /** A read with no save of the user's behind it (another device's change), shown once its level is in. */
  const refetch = async (next: number, level: string) => {
    sets = next;
    await act(() => client.refetchQueries({ queryKey: CONTRIBUTIONS_QUERY_KEY }));
    await vi.waitFor(() => expect(today().dataset.level).toBe(level));
  };
  return { view, tree, save, refetch };
}

describe("today's square follows the user's own save (GAP-19)", () => {
  it("a re-fetch changes the shade with no marker; the user's own save marks it; a re-fetch after it clears it", async () => {
    const { save, refetch } = setup();
    await vi.waitFor(() => expect(today().dataset.level).toBe("0"));

    await refetch(1, "1");
    expect(today().hasAttribute("data-changed")).toBe(false);

    await save([["sessions"], [...CONTRIBUTIONS_QUERY_KEY]], 5);
    await vi.waitFor(() => expect(today().dataset.level).toBe("2"));
    expect(today().hasAttribute("data-changed")).toBe(true);

    await refetch(9, "3");
    expect(today().hasAttribute("data-changed")).toBe(false);
  });

  it("a save that does not touch the maps arms nothing: the next re-fetch switches at once", async () => {
    const { save, refetch } = setup();
    await vi.waitFor(() => expect(today().dataset.level).toBe("0"));
    await save([["body-records"]], 0);
    await refetch(5, "2");
    expect(today().hasAttribute("data-changed")).toBe(false);
  });

  it("an own save made while the maps were away fades in when they come back", async () => {
    const { view, tree, save } = setup();
    await vi.waitFor(() => expect(today().dataset.level).toBe("0"));
    view.rerender(tree(false));
    await save([[...CONTRIBUTIONS_QUERY_KEY]], 5);
    view.rerender(tree(true));
    // The kept read (level 0) first, then the read after the save.
    await vi.waitFor(() => expect(today().dataset.level).toBe("2"));
    expect(today().hasAttribute("data-changed")).toBe(true);
  });
});
