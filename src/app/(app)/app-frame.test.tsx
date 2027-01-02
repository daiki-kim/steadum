import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The app frame's news seed (NEWS-3, DESIGN-9 §3.1): the bell's count at first
 * paint comes from the server, and a failed read is no count (no dot, the bell
 * reads it itself), never an error page. Every server dependency is a stand-in
 * here, so the frame's own wiring is what is tested.
 */
const deps = vi.hoisted(() => ({
  unreadCount: vi.fn<() => Promise<number>>(),
  introPending: false,
}));

vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next-intl/server", () => ({ getTimeZone: async () => "Asia/Tokyo", getTranslations: async () => (key: string) => key }));
vi.mock("@/client/provider", () => ({ AppDataProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/client/unsent-changes-indicator", () => ({ UnsentChangesIndicator: () => null }));
vi.mock("@/features/onboarding", () => ({ AreaHint: () => null, OnboardingGate: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/server/auth", () => ({
  getPageSession: async () => ({ state: "active", userId: "00000000-0000-4000-8000-000000000001", email: "member@steadum.invalid" }),
  isAdminEmail: () => false,
}));
vi.mock("@/server/auth/page-session", () => ({ loginPathFor: () => "/login" }));
vi.mock("@/server/db/client", () => ({ getDb: () => ({ transaction: async (run: (tx: unknown) => Promise<unknown>) => run({}) }) }));
vi.mock("@/server/http", () => ({ safeError: (error: unknown) => ({ name: (error as Error).name }) }));
vi.mock("@/server/news", () => ({ unreadCount: deps.unreadCount }));
vi.mock("@/server/onboarding", () => ({
  readOnboarding: async () => ({ introPending: deps.introPending, hints: [], round: "none", focus: null, firstRecords: null }),
}));
vi.mock("@/shared/profile", () => ({ timeZoneChoices: () => [] }));
vi.mock("@/ui", () => ({ FrameNoticeProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/ui/toast", () => ({ ToastProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/ui/shell/app-shell", () => ({ AppShell: function AppShell() { return null; } }));
vi.mock("./session-unavailable", () => ({ SessionUnavailable: function SessionUnavailable() { return null; } }));

const { AppFrame } = await import("./app-frame");

/** The element of the given component name in the frame's tree (depth first through children). */
function find(node: ReactNode, name: string): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, name);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const element = node as ReactElement<Record<string, unknown>>;
  if (typeof element.type === "function" && element.type.name === name) return element;
  return find(element.props.children as ReactNode, name);
}

describe("AppFrame news seed (NEWS-3)", () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
  beforeEach(() => {
    deps.unreadCount.mockReset();
    deps.introPending = false;
    errors.mockClear();
  });
  afterEach(() => vi.clearAllMocks());

  it("passes the server's count to the shell for the first paint", async () => {
    deps.unreadCount.mockResolvedValue(3);
    const frame = await AppFrame({ children: <p>body</p> });
    expect(find(frame, "AppShell")?.props.newsUnread).toBe(3);
    expect(deps.unreadCount).toHaveBeenCalledWith({}, "00000000-0000-4000-8000-000000000001", expect.any(Date));
  });

  it("renders the frame with no count (no dot) and no error page when the read fails, and logs it without the raw message", async () => {
    deps.unreadCount.mockRejectedValue(Object.assign(new Error("connect ECONNREFUSED secret-host"), { name: "DrizzleQueryError" }));
    const frame = await AppFrame({ children: <p>body</p> });
    expect(find(frame, "SessionUnavailable")).toBeNull();
    const shell = find(frame, "AppShell");
    expect(shell).not.toBeNull();
    expect(shell!.props.newsUnread).toBeNull();
    expect(errors).toHaveBeenCalledWith("[news] unread count lookup failed", { name: "DrizzleQueryError" });
  });

  it("gives no count while the intro is shown (it has no chrome)", async () => {
    deps.introPending = true;
    deps.unreadCount.mockResolvedValue(5);
    const frame = await AppFrame({ children: <p>body</p> });
    expect(find(frame, "AppShell")?.props.newsUnread).toBeNull();
  });
});
