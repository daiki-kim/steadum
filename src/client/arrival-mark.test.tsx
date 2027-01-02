// @vitest-environment jsdom
import { act, render } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  dropSessionArrival,
  firstOfKindOf,
  handSessionArrival,
  peekSessionArrival,
  SESSION_ARRIVAL_HOLD_MS,
  useArrivalMark,
  useSessionArrival,
  withoutFirstOfKind,
} from "./arrival-mark";
import type { QueueJob } from "./mutation-queue";

/** The queue's success listeners, as the provider hands them to `useQueueSuccess`. */
const listeners = vi.hoisted(() => new Set<(job: QueueJob, data: unknown) => void>());
/** The jobs in the queue (what `queue.jobs()` answers): those made before a part mounted. */
const queued = vi.hoisted(() => [] as QueueJob[]);
vi.mock("./provider", () => ({
  useMutationQueue: () => ({
    jobs: () => queued,
    onSuccess: (listener: (job: QueueJob, data: unknown) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  }),
}));

let nextId = 0;
const job = (slot: string, id = `j${(nextId += 1)}`) => ({ id, slot }) as QueueJob;
const land = (slot: string, data: unknown, id?: string) => act(() => listeners.forEach((listener) => listener(job(slot, id), data)));

afterEach(() => {
  const left = peekSessionArrival();
  if (left !== null) dropSessionArrival(left);
  listeners.clear();
  queued.length = 0;
  vi.restoreAllMocks();
});

describe("withoutFirstOfKind", () => {
  it("drops the flag from an answer and keeps the record as it was", () => {
    expect(withoutFirstOfKind({ id: "a", version: 2, firstOfKind: true })).toEqual({ id: "a", version: 2 });
    expect(withoutFirstOfKind({ id: "a" })).toEqual({ id: "a" });
  });
});

describe("firstOfKindOf", () => {
  it("is true only for an answer that says firstOfKind: true", () => {
    expect(firstOfKindOf({ id: "a", firstOfKind: true })).toBe(true);
    for (const data of [{ id: "a", firstOfKind: false }, { id: "a" }, { firstOfKind: "true" }, null, undefined, "firstOfKind"]) {
      expect(firstOfKindOf(data)).toBe(false);
    }
  });
});

describe("the session mark across the navigation (MOTION-3)", () => {
  function Day({ seen }: { seen: (string | null)[] }) {
    seen.push(useSessionArrival());
    return null;
  }

  it("is handed by the completion and taken by the next day screen, once", () => {
    handSessionArrival("s1");
    const first: (string | null)[] = [];
    const view = render(<Day seen={first} />);
    expect(first.at(-1)).toBe("s1");
    view.rerender(<Day seen={first} />);
    expect(first.at(-1)).toBe("s1");
    view.unmount();
    // A remount (Back, a revisit) shows nothing.
    const again: (string | null)[] = [];
    render(<Day seen={again} />);
    expect(again).toEqual([null]);
  });

  it("is taken under StrictMode's double render and effects, and still shown", () => {
    handSessionArrival("s2");
    const seen: (string | null)[] = [];
    render(
      <StrictMode>
        <Day seen={seen} />
      </StrictMode>,
    );
    expect(seen.at(-1)).toBe("s2");
    expect(peekSessionArrival()).toBeNull();
  });

  it("is not there without a completion: a direct visit or a reload shows nothing", () => {
    const seen: (string | null)[] = [];
    render(<Day seen={seen} />);
    expect(seen).toEqual([null]);
  });

  it("is let go of when no day screen takes it within the hold", () => {
    handSessionArrival("s3", 1_000);
    expect(peekSessionArrival(1_000 + SESSION_ARRIVAL_HOLD_MS)).toBe("s3");
    expect(peekSessionArrival(1_001 + SESSION_ARRIVAL_HOLD_MS)).toBeNull();
    expect(peekSessionArrival(1_000)).toBeNull();
  });

  it("lives in memory only: never in storage or the address", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const pushState = vi.spyOn(history, "pushState");
    const replaceState = vi.spyOn(history, "replaceState");
    const before = location.href;
    handSessionArrival("s4");
    render(<Day seen={[]} />);
    expect(setItem).not.toHaveBeenCalled();
    expect(pushState).not.toHaveBeenCalled();
    expect(replaceState).not.toHaveBeenCalled();
    expect(location.href).toBe(before);
  });
});

describe("useArrivalMark: the mark where the save was made", () => {
  const keyOf = (job: QueueJob, data: unknown) => (job.slot.startsWith("add:") ? (data as { id: string }).id : null);
  function Screen({ seen }: { seen: (string | null)[] }) {
    seen.push(useArrivalMark(keyOf));
    return null;
  }

  it("marks the record a save of the screen answered as first, and nothing for one that is not first", () => {
    const seen: (string | null)[] = [];
    render(<Screen seen={seen} />);
    land("add:1", { id: "e1", firstOfKind: false });
    expect(seen.at(-1)).toBeNull();
    land("add:2", { id: "e2", firstOfKind: true });
    expect(seen.at(-1)).toBe("e2");
    // A later save that is not first keeps the mark on the first record.
    land("add:3", { id: "e3", firstOfKind: false });
    expect(seen.at(-1)).toBe("e2");
  });

  it("ignores another screen's saves (keyOf says null)", () => {
    const seen: (string | null)[] = [];
    render(<Screen seen={seen} />);
    land("edit:1", { id: "e1", firstOfKind: true });
    expect(seen.at(-1)).toBeNull();
  });

  it("a save queued before the screen mounted (made on another screen that shares its slot) marks nothing when it lands here", () => {
    queued.push(job("add:other", "early"));
    const seen: (string | null)[] = [];
    render(<Screen seen={seen} />);
    land("add:other", { id: "e1", firstOfKind: true }, "early");
    expect(seen.at(-1)).toBeNull();
    // A save made after the mount (this screen's own) still marks.
    land("add:mine", { id: "e2", firstOfKind: true });
    expect(seen.at(-1)).toBe("e2");
  });

  it("with clearOnLaterSave, a later save of the part that is not first takes the mark down", () => {
    const seen: (string | null)[] = [];
    function Form() {
      seen.push(useArrivalMark(keyOf, { clearOnLaterSave: true }));
      return null;
    }
    render(<Form />);
    land("add:1", { id: "e1", firstOfKind: true });
    expect(seen.at(-1)).toBe("e1");
    land("add:2", { id: "e2", firstOfKind: false });
    expect(seen.at(-1)).toBeNull();
  });

  it("a save that lands after the screen unmounted marks nothing, then or on the next mount", () => {
    const view = render(<Screen seen={[]} />);
    view.unmount();
    land("add:1", { id: "e1", firstOfKind: true });
    const seen: (string | null)[] = [];
    render(<Screen seen={seen} />);
    expect(seen).toEqual([null]);
  });
});
