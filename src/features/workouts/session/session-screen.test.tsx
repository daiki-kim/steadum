// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/client/api";
import { MutationQueue, memoryStorage, type QueueJob, type QueueSender } from "@/client/mutation-queue";
import { MutationQueueProvider } from "@/client/provider";
import { ToastProvider } from "@/ui";

import { renderWithIntl } from "../../../../tests/support/render";
import type { ExerciseTarget, WorkoutSession } from "./model";
import { SessionScreen } from "./session-screen";

/**
 * The session screen's rules that do not depend on the browser: what a
 * change invalidates (the contribution maps, B-040), and the completion
 * gates of spec 6.6. Browser behaviour (dialogs, offline, layout) is in
 * tests/e2e/workouts/session-screen.spec.ts.
 */

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: push }), usePathname: () => "/workouts/sessions/s1" }));

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

/** The host's zone when this file loaded: every test that changes it must hand it back unchanged. */
const HOST_TZ_SET = "TZ" in process.env;
const HOST_TZ = process.env.TZ;
const PROBE = "2026-07-01T00:00:00Z";
const HOST_OFFSET = new Date(PROBE).getTimezoneOffset();

function sessionOf(overrides: Partial<WorkoutSession> = {}, sets: Partial<WorkoutSession["exercises"][number]["sets"][number]>[] = [{}]): WorkoutSession {
  return {
    id: SESSION_ID,
    templateId: null,
    name: "胸の日",
    note: "",
    status: "active",
    startedAt: "2026-11-28T01:00:00.000Z",
    endedAt: null,
    durationSeconds: null,
    durationSource: null,
    version: 3,
    exercises: [
      {
        id: "e1",
        exerciseId: "x1",
        name: "ベンチプレス",
        recordMode: "weighted",
        sideMultiplier: 1,
        version: 1,
        sets: sets.map((set, index) => ({ id: `set${index}`, kind: "working", weightKg: 60, reps: 8, addedWeightKg: null, assistanceWeightKg: null, durationSeconds: null, distanceM: null, version: 2, ...set })),
      },
    ],
    ...overrides,
  };
}

type Sent = { job: QueueJob };

function setup(
  session: WorkoutSession,
  answer: (job: QueueJob) => unknown = () => session,
  { locale = "ja", timeZone, targets = [] }: { locale?: "ja" | "en"; timeZone?: string; targets?: ExerciseTarget[] } = {},
) {
  const sent: Sent[] = [];
  const send: QueueSender = async (job) => {
    sent.push({ job: structuredClone(job) });
    const data = answer(job);
    if (data instanceof ApiError) throw data;
    return { status: 200, data, replayed: false };
  };
  const queue = new MutationQueue({ send, storage: memoryStorage() });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // Reads other screens keep in the cache: the contribution maps (B-040), the history and the exercise progress (B-015).
  client.setQueryData(["contributions"], { workouts: [] });
  client.setQueryData(["workout-history"], { pages: [], pageParams: [] });
  client.setQueryData(["workout-progress", "x1", "90d"], { points: [] });
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (input: RequestInfo | URL) =>
        new Response(JSON.stringify(String(input).endsWith("/targets") ? { items: targets } : session), { status: 200, headers: { "content-type": "application/json" } }),
    ),
  );
  const rendered = renderWithIntl(
    <QueryClientProvider client={client}>
      <MutationQueueProvider queue={queue}>
        <ToastProvider>
          <SessionScreen id={SESSION_ID} />
        </ToastProvider>
      </MutationQueueProvider>
    </QueryClientProvider>,
    { locale, timeZone },
  );
  const invalidated = (key: unknown[]) => client.getQueryState(key)?.isInvalidated === true;
  /** Every recount a change of a session must trigger, by name (so a failure says which one was left stale). */
  const recounted = () => ({
    contributions: invalidated(["contributions"]),
    history: invalidated(["workout-history"]),
    progress: invalidated(["workout-progress", "x1", "90d"]),
  });
  return { sent, queue, recounted, client, unmount: rendered.unmount };
}

const ALL_RECOUNTED = { contributions: true, history: true, progress: true };

beforeEach(() => {
  push.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SessionScreen: the start and last time's day are the owner's days (UI-1)", () => {
  // 15:30 UTC on 11-28 is 00:30 on 11-29 in the owner's Asia/Tokyo, while it is still 11-28 in UTC and in the
  // host's zone (America/Los_Angeles, 07:30): a day taken from UTC or from the device would read 11-28.
  const STARTED = "2026-11-28T15:30:00.000Z";
  beforeEach(() => {
    vi.stubEnv("TZ", "America/Los_Angeles");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const late = sessionOf({ startedAt: STARTED, templateId: "22222222-2222-4222-8222-222222222222" });
  const targets: ExerciseTarget[] = [
    { sessionExerciseId: "e1", exerciseId: "x1", source: { sessionId: "33333333-3333-4333-8333-333333333333", startedAt: STARTED }, sets: [{ weightKg: 60, reps: 8, addedWeightKg: null, assistanceWeightKg: null, durationSeconds: null, distanceM: null }] },
  ];
  const parts = async () => Array.from((await screen.findByTestId("session-started")).querySelectorAll(".wk-summary__part"), (el) => el.textContent);
  const source = async () => (await screen.findByText(/2026\/11\/\d\d/, { selector: ".wk-targets__source" })).textContent;

  it("ja: 2026/11/29(日) 0:30, and last time 「2026/11/29 の記録」", async () => {
    expect(new Date(STARTED).getDate()).toBe(28); // the host zone really is behind the owner's
    setup(late, () => late, { timeZone: "Asia/Tokyo", targets });
    expect(await parts()).toEqual(["2026/11/29(日)", "0:30"]);
    expect(await source()).toBe("2026/11/29 の記録");
  });

  it("en: 2026/11/29 (Sun) 12:30 AM, and last time \"from 2026/11/29\"", async () => {
    setup(late, () => late, { locale: "en", timeZone: "Asia/Tokyo", targets });
    expect(await parts()).toEqual(["2026/11/29 (Sun)", "12:30 AM"]);
    expect(await source()).toBe("from 2026/11/29");
  });
});

describe("after the owner-zone tests above", () => {
  it("leaves the system time zone as it found it (unset stays unset, not the string \"undefined\")", () => {
    expect("TZ" in process.env).toBe(HOST_TZ_SET);
    expect(process.env.TZ).toBe(HOST_TZ);
    expect(new Date(PROBE).getTimezoneOffset()).toBe(HOST_OFFSET);
  });
});

describe("SessionScreen: the contribution maps, the history and the exercise progress are recounted (B-040, B-015, spec 6.6 / 17.1)", () => {
  it("after completing", async () => {
    const { sent, recounted } = setup(sessionOf(), () => ({ ...sessionOf(), status: "completed", version: 4 }));
    await userEvent.click(await screen.findByRole("button", { name: "完了する" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.job.request).toEqual({ method: "PATCH", path: `/api/v1/workout-sessions/${SESSION_ID}`, body: { version: 3, status: "completed" } });
    await waitFor(() => expect(recounted()).toEqual(ALL_RECOUNTED));
    expect(push).toHaveBeenCalledWith("/workouts/2026-11-28");
  });

  it("after correcting a set of a completed session", async () => {
    const completed = sessionOf({ status: "completed", endedAt: "2026-11-28T02:00:00.000Z", durationSeconds: 3600, durationSource: "entered" });
    const { sent, recounted } = setup(completed, () => ({ ...completed.exercises[0]!.sets[0]!, weightKg: 62.5, version: 3 }));
    const weight = await screen.findByLabelText("ベンチプレス セット1の重量");
    await userEvent.clear(weight);
    await userEvent.type(weight, "62.5");
    await userEvent.tab();
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.job.request.body).toEqual({ version: 2, weightKg: 62.5 });
    await waitFor(() => expect(recounted()).toEqual(ALL_RECOUNTED));
  });

  it("after deleting a session", async () => {
    const completed = sessionOf({ status: "completed", endedAt: "2026-11-28T02:00:00.000Z", durationSeconds: 3600, durationSource: "entered" });
    const { sent, recounted } = setup(completed, () => undefined);
    await userEvent.click(await screen.findByRole("button", { name: "セッションを削除" }));
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "削除する" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.job.request).toEqual({ method: "DELETE", path: `/api/v1/workout-sessions/${SESSION_ID}`, body: { version: 3 } });
    await waitFor(() => expect(recounted()).toEqual(ALL_RECOUNTED));
  });
});

describe("SessionScreen: deleting a session (QA-4)", () => {
  it("re-reads the session as soon as a delete is refused as changed elsewhere, before the choice is made", async () => {
    const completed = sessionOf({ status: "completed", endedAt: "2026-11-28T02:00:00.000Z", durationSeconds: 3600, durationSource: "entered" });
    const { sent } = setup(completed, () => new ApiError({ kind: "version_conflict", status: 409, code: "version_conflict", retryable: false, current: { ...completed, version: 4 } }));
    const reads = () => vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === `/api/v1/workout-sessions/${SESSION_ID}`).length;
    await userEvent.click(await screen.findByRole("button", { name: "セッションを削除" }));
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "削除する" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    const conflict = await screen.findByRole("button", { name: /最新の値を使う/ });
    // Read again without pressing anything, so "delete with this device's version" is chosen seeing the other change.
    await waitFor(() => expect(reads()).toBe(2));
    expect(conflict).toBeInTheDocument();
  });

  it("after a delete, does not read the deleted session again, and drops it from the cache once the screen is left", async () => {
    const completed = sessionOf({ status: "completed", endedAt: "2026-11-28T02:00:00.000Z", durationSeconds: 3600, durationSource: "entered" });
    const { sent, client, unmount } = setup(completed, () => undefined);
    const reads = () => vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === `/api/v1/workout-sessions/${SESSION_ID}`).length;
    await userEvent.click(await screen.findByRole("button", { name: "セッションを削除" }));
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "削除する" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/workouts/2026-11-28"));
    const after = reads();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reads()).toBe(after);
    // Still on screen until the navigation lands; gone from the cache once left (Back does not flash it).
    expect(client.getQueryData(["workout-sessions", "detail", SESSION_ID])).toBeDefined();
    unmount();
    expect(client.getQueryData(["workout-sessions", "detail", SESSION_ID])).toBeUndefined();
    expect(reads()).toBe(after);
  });
});

describe("SetRow: a failed value fills a live region that was already there (QA-4, lessons)", () => {
  it("keeps the weight's status mounted (empty) from typing on, and the network failure appears in that same element", async () => {
    const offline = new ApiError({ kind: "network", status: 0, code: "network_error", retryable: true });
    setup(sessionOf(), () => offline);
    const weight = await screen.findByLabelText("ベンチプレス セット1の重量");
    await userEvent.clear(weight);
    await userEvent.type(weight, "62.5");
    const row = screen.getByRole("listitem", { name: "ベンチプレス セット1" });
    const region = row.querySelector(".wk-set__field-status");
    expect(region).not.toBeNull();
    expect(region).toHaveAttribute("role", "status");
    expect(region).toHaveAttribute("data-state", "idle");
    expect(region).toHaveTextContent("");
    await userEvent.tab();
    await waitFor(() => expect(region).toHaveAttribute("data-state", "networkError"));
    expect(region!.isConnected).toBe(true);
    expect(row.querySelector(".wk-set__field-status")).toBe(region);
    expect(region).toHaveTextContent("再試行");
  });
});

describe("SessionScreen: completion gates (spec 6.6)", () => {
  it("with no recorded working set asks first, sends nothing, and offers deleting instead", async () => {
    const { sent } = setup(sessionOf({}, [{ weightKg: null }, { kind: "warmup" }]));
    await userEvent.click(await screen.findByRole("button", { name: "完了する" }));
    const dialog = await screen.findByRole("dialog", { name: "記録された本番セットがありません" });
    expect(within(dialog).getByRole("button", { name: "セッションを削除" })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "キャンセル" }));
    expect(sent).toHaveLength(0);
  });

  it("is refused while a change of the session is unsent, and offers resending it", async () => {
    const offline = new ApiError({ kind: "network", status: 0, code: "network_error", retryable: true });
    const { sent, queue } = setup(sessionOf(), (job) => (job.slot.endsWith(":note") ? offline : sessionOf()));
    await screen.findByRole("button", { name: "完了する" });
    queue.enqueue(`workout-session:${SESSION_ID}:note`, { method: "PATCH", path: `/api/v1/workout-sessions/${SESSION_ID}`, body: { version: 3, note: "x" } });
    await waitFor(() => expect(queue.jobs()[0]?.status).toBe("failed"));
    await userEvent.click(screen.getByRole("button", { name: "完了する" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("未送信の変更が 1 件あります");
    expect(sent.filter((entry) => entry.job.slot.endsWith(":complete"))).toHaveLength(0);
    await userEvent.click(within(alert).getByRole("button", { name: "未送信の変更を再試行" }));
    await waitFor(() => expect(sent.filter((entry) => entry.job.slot.endsWith(":note"))).toHaveLength(2));
  });

  it("on a completed session without a recorded working set, points to deleting it", async () => {
    setup(sessionOf({ status: "completed", endedAt: "2026-11-28T02:00:00.000Z", durationSeconds: 60, durationSource: "entered" }, [{ reps: null }]));
    const notice = await screen.findByText("記録された本番セットがありません");
    expect(notice.closest(".ui-notice")).not.toBeNull();
    expect(within(notice.closest(".ui-notice") as HTMLElement).getByRole("button", { name: "セッションを削除" })).toBeInTheDocument();
  });
});

describe("SessionScreen: the start's conflict (WK-6)", () => {
  it("shows both starts as the summary writes them (day with weekday and short time), not the raw inputs", async () => {
    // 10:00 on 2026-11-28 in Tokyo; another device moved it to 12:00 on 2026-11-27.
    const session = sessionOf({ startedAt: "2026-11-28T01:00:00.000Z" });
    const current = { ...session, startedAt: "2026-11-27T03:00:00.000Z", version: 4 };
    setup(session, () => new ApiError({ kind: "version_conflict", status: 409, code: "version_conflict", retryable: false, current }), { timeZone: "Asia/Tokyo" });
    const time = await screen.findByLabelText("開始時刻");
    await userEvent.clear(time);
    await userEvent.type(time, "11:00");
    await userEvent.tab();
    await userEvent.tab();
    await screen.findByRole("button", { name: /最新の値を使う/ });
    const text = document.body.textContent ?? "";
    expect(text).toContain("2026/11/27(金) 12:00");
    expect(text).toContain("2026/11/28(土) 11:00");
    expect(text).not.toContain("2026-11-28 11:00");
  });
});
