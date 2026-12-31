// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { dropPendingStartAway, requestPendingStart, takePendingStart, useDropPendingStartAway } from "./pending-start";

const navigation = vi.hoisted(() => ({ pathname: "/progress" }));
vi.mock("next/navigation", () => ({ usePathname: () => navigation.pathname }));

describe("pending start (ONB-4)", () => {
  afterEach(() => {
    takePendingStart();
    vi.restoreAllMocks();
  });

  it("is not asked for by default: a direct visit starts nothing (GAP-13)", () => {
    expect(takePendingStart()).toBe(false);
  });

  it("is taken once: a second read, a later render or a revisit starts nothing", () => {
    requestPendingStart();
    expect(takePendingStart()).toBe(true);
    expect(takePendingStart()).toBe(false);
  });

  it("asked twice before it is read is still one start", () => {
    requestPendingStart();
    requestPendingStart();
    expect(takePendingStart()).toBe(true);
    expect(takePendingStart()).toBe(false);
  });

  it("never writes storage or the address", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const pushState = vi.spyOn(history, "pushState");
    const replaceState = vi.spyOn(history, "replaceState");
    const before = location.href;
    requestPendingStart();
    takePendingStart();
    expect(setItem).not.toHaveBeenCalled();
    expect(pushState).not.toHaveBeenCalled();
    expect(replaceState).not.toHaveBeenCalled();
    expect(location.href).toBe(before);
  });

  it("is dropped once the app shows another screen than Today, and kept on Today", () => {
    requestPendingStart();
    dropPendingStartAway("/today");
    expect(takePendingStart()).toBe(true);
    requestPendingStart();
    dropPendingStartAway("/meals");
    expect(takePendingStart()).toBe(false);
  });

  describe("bound to the navigation the press started (the app shell's hook)", () => {
    /** The shell, rendered on every screen, with Today inside it when the address is Today. */
    function Shell({ children }: { children?: ReactNode }) {
      useDropPendingStartAway();
      return <>{children}</>;
    }
    const taken: boolean[] = [];
    function Today() {
      useEffect(() => {
        taken.push(takePendingStart());
      }, []);
      return null;
    }
    const at = (pathname: string) => {
      navigation.pathname = pathname;
      return <Shell>{pathname === "/today" ? <Today /> : null}</Shell>;
    };

    afterEach(() => {
      taken.length = 0;
    });

    it("waits while the navigation to Today is on its way, and Today takes it when it lands", () => {
      const view = render(at("/progress"));
      requestPendingStart();
      view.rerender(at("/progress"));
      view.rerender(at("/today"));
      expect(taken).toEqual([true]);
    });

    it("a navigation that lands elsewhere drops it: a later visit to Today starts nothing", () => {
      const view = render(at("/progress"));
      requestPendingStart();
      view.rerender(at("/meals"));
      view.rerender(at("/today"));
      expect(taken).toEqual([false]);
    });

    it("on Today with no Today screen to take it, leaving Today drops it", () => {
      const view = render(<Shell />);
      navigation.pathname = "/today";
      view.rerender(<Shell />);
      requestPendingStart();
      view.rerender(at("/workouts"));
      view.rerender(at("/today"));
      expect(taken).toEqual([false]);
    });
  });
});
