// @vitest-environment jsdom
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithIntl } from "../../tests/support/render";
import { queueStorageKey } from "./mutation-queue";
import { useMutationQueue } from "./provider";

const auth = vi.hoisted(() => ({ session: { state: "active", userId: "user-a", sessionId: "s-a" } as Record<string, string> }));

vi.mock("next/navigation", () => ({
  usePathname: () => "/today",
  useRouter: () => ({ replace: () => undefined, refresh: () => undefined }),
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));
vi.mock("@/server/auth", () => ({ getPageSession: async () => auth.session, isAdminEmail: () => false }));
vi.mock("@/server/auth/page-session", () => ({ loginPathFor: () => "/login" }));
// An account with nothing of the first-run onboarding (ONB-2) left to show.
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/server/onboarding", () => ({ readOnboarding: async () => ({ introPending: false, hints: [], round: "none" }) }));

const { default: AppLayout } = await import("@/app/(app)/layout");

/** Saves something that cannot reach the server (fetch rejects), so it stays unsent. */
function Enqueuer() {
  const queue = useMutationQueue();
  return (
    <button type="button" onClick={() => queue.enqueue("menu.name", { method: "PATCH", path: "/api/v1/menus/1", body: { name: "A", version: 1 } }, { draft: "A", label: "メニュー名" })}>
      保存
    </button>
  );
}

/** The layout as the signed-in user `userId` renders it. */
async function layoutFor(userId: string, children: ReactNode = <Enqueuer />): Promise<ReactElement> {
  auth.session = { state: "active", userId, sessionId: `s-${userId}` };
  return (await AppLayout({ children })) as ReactElement;
}

const unsent = () => screen.queryByRole("region", { name: /未送信の変更が \d+ 件あります/ });

beforeEach(() => {
  sessionStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the (app) layout's queue", () => {
  it("is mounted around every screen and stored under the signed-in user", async () => {
    renderWithIntl(await layoutFor("user-a"));
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(unsent()).toBeInTheDocument());
    expect(sessionStorage.getItem(queueStorageKey("user-a"))).toContain('"draft":"A"');
    expect(sessionStorage.getItem(queueStorageKey("anonymous"))).toBeNull();
  });

  it("never shows one user's unsent input to another, and gives it back to its owner", async () => {
    const view = renderWithIntl(await layoutFor("user-a"));
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(unsent()).toHaveTextContent("メニュー名"));

    // Another account signs in in the same tab.
    view.rerender(await layoutFor("user-b"));
    await act(async () => {});
    expect(unsent()).toBeNull();
    expect(sessionStorage.getItem(queueStorageKey("user-b"))).toBeNull();
    expect(sessionStorage.getItem(queueStorageKey("user-a"))).toContain('"draft":"A"');

    // The first account comes back: its input is restored (and resent with its key).
    const sent = vi.mocked(fetch).mock.calls.length;
    view.rerender(await layoutFor("user-a"));
    await waitFor(() => expect(unsent()).toHaveTextContent("メニュー名"));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(sent));
  });
});

describe("leaving the page", () => {
  const leave = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event;
  };

  it("warns while a change is unsent", async () => {
    renderWithIntl(await layoutFor("user-a"));
    expect(leave().defaultPrevented).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(unsent()).toBeInTheDocument());
    expect(leave().defaultPrevented).toBe(true);
  });

  it("does not warn once everything is acknowledged", async () => {
    vi.mocked(fetch).mockImplementation(async () => new Response(JSON.stringify({ version: 2 }), { status: 200, headers: { "content-type": "application/json" } }));
    renderWithIntl(await layoutFor("user-a"));
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(sessionStorage.getItem(queueStorageKey("user-a"))).toBeNull());
    expect(leave().defaultPrevented).toBe(false);
  });
});
