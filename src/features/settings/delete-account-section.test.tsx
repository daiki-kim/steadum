// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GoogleIdentityServices } from "@/client/google-identity";
import { MutationQueue, memoryStorage } from "@/client/mutation-queue";
import { AppDataProvider } from "@/client/provider";

import { renderWithIntl } from "../../../tests/support/render";
import { DeleteAccountSection } from "./delete-account-section";

/**
 * Google's script: each rendered button signs in with the nonce it was set up
 * with, as the real one does (the credential is `google-credential:<nonce>`).
 */
function fakeGis(credential = "google-credential") {
  const gis: GoogleIdentityServices & { callback?: (response: { credential: string }) => void; nonce?: string } = {
    initialize: vi.fn((options) => {
      gis.callback = options.callback;
      gis.nonce = options.nonce;
    }),
    renderButton: vi.fn((host: HTMLElement) => {
      const button = document.createElement("button");
      button.textContent = "Fake Google";
      const { callback, nonce } = gis;
      button.addEventListener("click", () => callback?.({ credential: `${credential}:${nonce}` }));
      host.replaceChildren(button);
    }),
  };
  return gis;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const reauthOk = () => json(200, { reauthToken: "token-1", expiresAt: new Date(Date.now() + 300_000).toISOString() });
const error = (status: number, code: string) => json(status, { error: { code, message: "x" } });

type Call = { path: string; body: unknown };

let nonceCount = 0;
/** `serverNow`: the server's clock, which the device's may differ from. */
const nonceOk = (validMs = 600_000, serverNow = Date.now()) =>
  json(200, { nonce: `nonce-${++nonceCount}`, expiresAt: new Date(serverNow + validMs).toISOString(), expiresInSeconds: validMs / 1000 });

function setup(
  responses: Array<Response | Error>,
  props: Partial<Parameters<typeof DeleteAccountSection>[0]> = {},
  nonceResponse: () => Response | Error | Promise<Response> = () => nonceOk(),
) {
  const calls: Call[] = [];
  const nonceCalls: string[] = [];
  const gis = fakeGis();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit) => {
      // The nonce for Google's sign-in is fetched each time the button is set up; it is answered apart from the queue.
      if (path === "/api/v1/auth/reauth-nonce") {
        nonceCalls.push(init.method ?? "GET");
        const answer = await nonceResponse();
        if (answer instanceof Error) throw answer;
        return answer;
      }
      calls.push({ path, body: init.body ? JSON.parse(init.body as string) : undefined });
      const next = responses.shift();
      if (!next) throw new Error(`unexpected fetch ${path}`);
      if (next instanceof Error) throw next;
      return next;
    }),
  );
  const onDeleted = vi.fn();
  const queue = new MutationQueue({ send: () => new Promise(() => undefined), storage: memoryStorage() });
  renderWithIntl(
    <AppDataProvider queue={queue}>
      <DeleteAccountSection googleClientId="client-id" devLogin={false} loadGoogle={async () => gis} onDeleted={onDeleted} {...props} />
    </AppDataProvider>,
  );
  return { calls, nonceCalls, gis, onDeleted, queue, user: userEvent.setup() };
}

async function reachConfirmation(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "退会の手続きを始める" }));
  await user.click(await screen.findByRole("button", { name: "Fake Google" }));
  await screen.findByRole("heading", { name: "削除されるもの" });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DeleteAccountSection (spec 12.3)", () => {
  it("re-authenticates with Google, shows what is deleted and that it is irreversible, and deletes only after the typed confirmation", async () => {
    const { calls, nonceCalls, gis, onDeleted, user } = setup([reauthOk(), json(200, { deleted: true })]);
    await reachConfirmation(user);
    expect(calls[0]).toEqual({ path: "/api/v1/auth/reauth", body: { credential: expect.stringMatching(/^google-credential:nonce-\d+$/) } });
    // Google's sign-in carries the server's nonce (GAP-6), so the token is from this sign-in.
    expect(nonceCalls).toEqual(["POST"]);
    expect(gis.initialize).toHaveBeenCalledWith(expect.objectContaining({ nonce: expect.stringMatching(/^nonce-\d+$/) }));

    for (const text of ["プロフィール", "ワークアウト:", "食事:", "体組成の記録と身体目標", "すべての端末のログイン"]) {
      expect(screen.getByText(text, { exact: false })).toBeTruthy();
    }
    expect(screen.getByText("この操作は取り消せません。")).toBeTruthy();
    // Backups are not rewritten: how long deleted data stays in them is told up front (SEC-7).
    expect(screen.getByText("バックアップには削除後も最長 5 週間ほど残ります。")).toBeTruthy();
    expect(screen.getByRole("link", { name: "先にデータをエクスポート" }).getAttribute("href")).toBe("/settings/export");

    const remove = screen.getByRole("button", { name: "アカウントを削除する" });
    expect((remove as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText("確認のため「退会する」と入力してください"), "退会す");
    expect((remove as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText("確認のため「退会する」と入力してください"), "る");
    expect((remove as HTMLButtonElement).disabled).toBe(false);

    await user.click(remove);
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(calls[1]).toEqual({ path: "/api/v1/account/deletion", body: { reauthToken: "token-1" } });
  });

  it("keeps the confirmation on a server failure (no completion) and retries with the same token", async () => {
    const { calls, onDeleted, user } = setup([reauthOk(), error(500, "internal_error"), json(200, { deleted: true })]);
    await reachConfirmation(user);
    await user.type(screen.getByLabelText("確認のため「退会する」と入力してください"), "退会する");
    await user.click(screen.getByRole("button", { name: "アカウントを削除する" }));

    await screen.findByText("退会できませんでした(データは削除されていません)。");
    expect(onDeleted).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "再試行" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(calls[2]).toEqual({ path: "/api/v1/account/deletion", body: { reauthToken: "token-1" } });
  });

  it("says the outcome is unknown when no reply arrives, and the retry resends", async () => {
    const { onDeleted, user } = setup([reauthOk(), new TypeError("Failed to fetch"), json(200, { deleted: true })]);
    await reachConfirmation(user);
    await user.type(screen.getByLabelText("確認のため「退会する」と入力してください"), "退会する");
    await user.click(screen.getByRole("button", { name: "アカウントを削除する" }));
    await screen.findByText("退会できたか確認できませんでした(通信を確認して再試行してください)。");
    await user.click(screen.getByRole("button", { name: "再試行" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
  });

  it("treats a gateway error (502/503/504) as an unknown outcome, not as nothing deleted", async () => {
    for (const status of [502, 503, 504]) {
      const { user } = setup([reauthOk(), error(status, "unknown")]);
      await reachConfirmation(user);
      await user.type(screen.getByLabelText("確認のため「退会する」と入力してください"), "退会する");
      await user.click(screen.getByRole("button", { name: "アカウントを削除する" }));
      await screen.findByText("退会できたか確認できませんでした(通信を確認して再試行してください)。");
      expect(screen.queryByText("退会できませんでした(データは削除されていません)。")).toBeNull();
      document.body.replaceChildren();
    }
  });

  it("disables the retry too once the confirmation no longer matches", async () => {
    const { calls, user } = setup([reauthOk(), error(500, "internal_error")]);
    await reachConfirmation(user);
    const input = screen.getByLabelText("確認のため「退会する」と入力してください");
    await user.type(input, "退会する");
    await user.click(screen.getByRole("button", { name: "アカウントを削除する" }));
    const retry = await screen.findByRole("button", { name: "再試行" });
    await user.type(input, "x");
    expect((retry as HTMLButtonElement).disabled).toBe(true);
    await user.click(retry);
    expect(calls).toHaveLength(2);
  });

  it("goes back to the re-authentication when the token has expired", async () => {
    const { onDeleted, user } = setup([reauthOk(), error(403, "reauth_required")]);
    await reachConfirmation(user);
    await user.type(screen.getByLabelText("確認のため「退会する」と入力してください"), "退会する");
    await user.click(screen.getByRole("button", { name: "アカウントを削除する" }));
    await screen.findByText("本人確認の有効期限が切れました(もう一度確認してください)。");
    expect(await screen.findByRole("button", { name: "Fake Google" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "削除されるもの" })).toBeNull();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it("offers signing in again on 401 instead of a retry", async () => {
    const { user } = setup([reauthOk(), error(401, "unauthenticated")]);
    await reachConfirmation(user);
    await user.type(screen.getByLabelText("確認のため「退会する」と入力してください"), "退会する");
    await user.click(screen.getByRole("button", { name: "アカウントを削除する" }));
    const link = await screen.findByRole("link", { name: "ログインし直す" });
    expect(link.getAttribute("href")).toBe("/login?reason=expired");
    expect(screen.queryByRole("button", { name: "再試行" })).toBeNull();
  });

  it("refuses a different Google account with the common rejection and lets the user pick again", async () => {
    const { user } = setup([error(403, "access_denied")]);
    await user.click(screen.getByRole("button", { name: "退会の手続きを始める" }));
    await user.click(await screen.findByRole("button", { name: "Fake Google" }));
    await screen.findByText("本人確認できませんでした(ログイン中と同じアカウントを選んでください)。");
    expect(screen.queryByRole("heading", { name: "削除されるもの" })).toBeNull();
    expect(screen.getByRole("button", { name: "Fake Google" })).toBeTruthy();
  });

  it("after a refusal, Google's button is set up again with a new nonce at once; the old one cannot be pressed meanwhile", async () => {
    let release: (() => void) | undefined;
    let first = true;
    const { calls, nonceCalls, user } = setup([error(403, "access_denied"), reauthOk()], {}, () => {
      if (first) {
        first = false;
        return nonceOk();
      }
      // The second nonce is held back to look at the screen while it is fetched.
      return new Promise<Response>((resolve) => (release = () => resolve(nonceOk())));
    });
    await user.click(screen.getByRole("button", { name: "退会の手続きを始める" }));
    await user.click(await screen.findByRole("button", { name: "Fake Google" }));
    await screen.findByText("本人確認できませんでした(ログイン中と同じアカウントを選んでください)。");
    await waitFor(() => expect(nonceCalls).toHaveLength(2));
    // No button with the refused attempt's nonce is left to press.
    expect(screen.queryByRole("button", { name: "Fake Google" })).toBeNull();
    release!();
    await user.click(await screen.findByRole("button", { name: "Fake Google" }));
    await screen.findByRole("heading", { name: "削除されるもの" });
    const [refused, accepted] = calls.map((call) => (call.body as { credential: string }).credential);
    expect(refused).toMatch(/:nonce-\d+$/);
    expect(accepted).toMatch(/:nonce-\d+$/);
    expect(accepted).not.toBe(refused);
  });

  it("on too many attempts (429) says so with 再試行, and Google's button comes back with a new nonce that signs in", async () => {
    const { calls, nonceCalls, gis, user } = setup([error(429, "rate_limited"), reauthOk()]);
    await user.click(screen.getByRole("button", { name: "退会の手続きを始める" }));
    const pressed = await screen.findByRole("button", { name: "Fake Google" });
    const firstNonce = gis.nonce;
    await user.click(pressed);
    await screen.findByText("試行回数が多すぎます(しばらく待って再試行してください)。");
    expect(screen.queryByText("本人確認できませんでした(ログイン中と同じアカウントを選んでください)。")).toBeNull();
    expect(screen.queryByRole("heading", { name: "削除されるもの" })).toBeNull();
    await waitFor(() => expect(nonceCalls).toHaveLength(2));
    await waitFor(() => expect(gis.nonce).not.toBe(firstNonce));

    // Retry clears the message and resends nothing: the way on is the new button.
    await user.click(screen.getByRole("button", { name: "再試行" }));
    expect(screen.queryByText("試行回数が多すぎます(しばらく待って再試行してください)。")).toBeNull();
    expect(calls).toHaveLength(1);
    await user.click(await screen.findByRole("button", { name: "Fake Google" }));
    await screen.findByRole("heading", { name: "削除されるもの" });
    expect(calls).toHaveLength(2);
    expect((calls[0]!.body as { credential: string }).credential).toBe(`google-credential:${firstNonce}`);
    expect((calls[1]!.body as { credential: string }).credential).toBe(`google-credential:${gis.nonce}`);
  });

  it("a Google attempt without a reply is not resent: the button comes back with a new nonce and a new sign-in goes through", async () => {
    const { calls, nonceCalls, user } = setup([new TypeError("Failed to fetch"), reauthOk()]);
    await user.click(screen.getByRole("button", { name: "退会の手続きを始める" }));
    await user.click(await screen.findByRole("button", { name: "Fake Google" }));
    await screen.findByText("通信できず、本人確認できたか確かめられませんでした(もう一度 Google でログインしてください)。");
    // Its nonce may already be used up on the server: no Retry that would resend it.
    expect(screen.queryByRole("button", { name: "再試行" })).toBeNull();
    await waitFor(() => expect(nonceCalls).toHaveLength(2));
    await user.click(await screen.findByRole("button", { name: "Fake Google" }));
    await screen.findByRole("heading", { name: "削除されるもの" });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.body).not.toEqual(calls[0]!.body);
  });

  it("replaces the nonce before it expires, so the button on screen never carries a stale one", async () => {
    // Valid for 61 seconds: the refresh comes 60 seconds before the expiry, after one second.
    const { calls, nonceCalls, gis, user } = setup([reauthOk()], {}, () => nonceOk(61_000));
    await user.click(screen.getByRole("button", { name: "退会の手続きを始める" }));
    await screen.findByRole("button", { name: "Fake Google" });
    const firstNonce = gis.nonce;
    await waitFor(() => expect(nonceCalls).toHaveLength(2), { timeout: 3000 });
    await waitFor(() => expect(gis.nonce).not.toBe(firstNonce));
    await user.click(await screen.findByRole("button", { name: "Fake Google" }));
    await screen.findByRole("heading", { name: "削除されるもの" });
    expect((calls[0]!.body as { credential: string }).credential).toBe(`google-credential:${gis.nonce}`);
  });

  /** Timers and the clock are faked; React's scheduler and setImmediate stay real, so renders happen between the steps. */
  const FAKED: ("setTimeout" | "clearTimeout" | "setInterval" | "clearInterval" | "Date")[] = ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"];

  /** Moves the faked time on in 1-second steps, letting every render and fetch in between finish. */
  async function elapse(ms: number) {
    for (let done = 0; done < ms; done += 1000) {
      await vi.advanceTimersByTimeAsync(Math.min(1000, ms - done));
      for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setImmediate(resolve));
    }
  }

  describe("when this device's clock is off, the nonce is still replaced once, shortly before it expires", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    for (const [name, offsetMs] of [
      ["15 minutes ahead", 15 * 60_000],
      ["15 minutes behind", -15 * 60_000],
    ] as const) {
      it(name, async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true, toFake: FAKED });
        const serverNow = Date.now();
        vi.setSystemTime(serverNow + offsetMs);
        // Valid 10 minutes by the server's clock; replaced 60 seconds before that, counted from its arrival.
        const { nonceCalls } = setup([], {}, () => nonceOk(600_000, serverNow));
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        await user.click(screen.getByRole("button", { name: "退会の手続きを始める" }));
        await screen.findByRole("button", { name: "Fake Google" });
        expect(nonceCalls).toHaveLength(1);

        await elapse(8 * 60_000);
        expect(nonceCalls).toHaveLength(1);
        await elapse(60_000 + 1000);
        expect(nonceCalls).toHaveLength(2);
        await elapse(60_000);
        expect(nonceCalls).toHaveLength(2);
      });
    }
  });

  /**
   * A sleeping PC or an iOS page in the background stops the timers and the
   * monotonic clock alike (GAP-7): on coming back, the time since the nonce
   * arrived is checked again, by the larger of the two clocks' differences.
   */
  describe("after the device sleeps, the nonce is checked again when the page comes back", () => {
    let visibility: DocumentVisibilityState = "visible";
    beforeEach(() => {
      visibility = "visible";
      vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: FAKED });
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    async function showButton(props: Partial<Parameters<typeof DeleteAccountSection>[0]> = {}) {
      const context = setup([reauthOk()], props);
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(screen.getByRole("button", { name: "退会の手続きを始める" }));
      await screen.findByRole("button", { name: "Fake Google" });
      expect(context.nonceCalls).toHaveLength(1);
      return { ...context, user };
    }

    /** Lets the events' renders and fetches finish without moving the faked timers. */
    async function settle() {
      for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
    }

    /** No timer fires: only the wall clock moves on, as after a sleep. */
    const sleep = (ms: number) => vi.setSystemTime(Date.now() + ms);

    it("the wall clock moved 20 minutes with no timer firing: becoming visible replaces the nonce, and the new button signs in with it", async () => {
      const { nonceCalls, gis, calls, user } = await showButton();
      const firstNonce = gis.nonce;
      sleep(20 * 60_000);
      visibility = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      await settle();
      // Neither the timer nor a hidden page replaces it.
      expect(nonceCalls).toHaveLength(1);

      visibility = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
      await waitFor(() => expect(nonceCalls).toHaveLength(2));
      await waitFor(() => expect(gis.nonce).not.toBe(firstNonce));
      await user.click(await screen.findByRole("button", { name: "Fake Google" }));
      await screen.findByRole("heading", { name: "削除されるもの" });
      expect((calls[0]!.body as { credential: string }).credential).toBe(`google-credential:${gis.nonce}`);
    });

    for (const [name, fire] of [
      ["pageshow", () => window.dispatchEvent(new Event("pageshow"))],
      ["focus", () => window.dispatchEvent(new Event("focus"))],
    ] as const) {
      it(`${name} after the sleep replaces the nonce too`, async () => {
        const { nonceCalls } = await showButton();
        sleep(20 * 60_000);
        fire();
        await waitFor(() => expect(nonceCalls).toHaveLength(2));
      });
    }

    it("counts by the monotonic clock when it moved more than the wall clock (the device's clock was set back)", async () => {
      const { nonceCalls } = await showButton();
      const start = performance.now();
      vi.spyOn(performance, "now").mockImplementation(() => start + 20 * 60_000);
      sleep(-60 * 60_000);
      window.dispatchEvent(new Event("focus"));
      await waitFor(() => expect(nonceCalls).toHaveLength(2));
    });

    it("leaves a nonce alone that is not yet within 60 seconds of its expiry", async () => {
      const { nonceCalls } = await showButton();
      sleep(8 * 60_000);
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pageshow"));
      window.dispatchEvent(new Event("focus"));
      await settle();
      expect(nonceCalls).toHaveLength(1);
      // Within the margin now: one refresh, however many events come.
      sleep(60_000 + 1000);
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pageshow"));
      window.dispatchEvent(new Event("focus"));
      await waitFor(() => expect(nonceCalls).toHaveLength(2));
      await settle();
      expect(nonceCalls).toHaveLength(2);
    });

    it("a nonce due while an attempt is in flight is replaced after the reply", async () => {
      let reply: ((response: Response) => void) | undefined;
      // A development attempt: unlike a refused Google one, its failure sets the button up again only when a refresh was due.
      const { nonceCalls, user } = await showButton({ devLogin: true });
      vi.mocked(fetch).mockImplementation(async (path) => {
        if (path === "/api/v1/auth/reauth-nonce") {
          nonceCalls.push("POST");
          return nonceOk();
        }
        return new Promise<Response>((resolve) => (reply = resolve));
      });
      await user.click(screen.getByRole("button", { name: "開発用の再認証" }));
      sleep(20 * 60_000);
      window.dispatchEvent(new Event("focus"));
      await settle();
      expect(nonceCalls).toHaveLength(1);
      reply!(error(500, "internal_error"));
      await waitFor(() => expect(nonceCalls).toHaveLength(2));
    });
  });

  describe("a nonce reply without a numeric expiresInSeconds is taken as valid for the default 600 seconds", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    for (const [name, expiresInSeconds] of [
      ["missing", undefined],
      ["a string", "600"],
      ["null", null],
    ] as const) {
      it(name, async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true, toFake: FAKED });
        const { nonceCalls } = setup([], {}, () => json(200, { nonce: `nonce-${++nonceCount}`, expiresInSeconds }));
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        await user.click(screen.getByRole("button", { name: "退会の手続きを始める" }));
        await screen.findByRole("button", { name: "Fake Google" });
        // Not replaced every second.
        await elapse(8 * 60_000);
        expect(nonceCalls).toHaveLength(1);
        // Replaced 60 seconds before the default expiry.
        await elapse(60_000 + 1000);
        expect(nonceCalls).toHaveLength(2);
      });
    }
  });

  it("does not set Google's button up again while an attempt is in flight; a refresh due then waits for the reply", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: FAKED });
    try {
      let reply: ((response: Response) => void) | undefined;
      const { nonceCalls, gis } = setup([], { googleClientId: "client-id", devLogin: true }, () => nonceOk(61_000));
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      // The development attempt is held without a reply.
      vi.mocked(fetch).mockImplementation(async (path) => {
        if (path === "/api/v1/auth/reauth-nonce") {
          nonceCalls.push("POST");
          return nonceOk(61_000);
        }
        return new Promise<Response>((resolve) => (reply = resolve));
      });
      await user.click(screen.getByRole("button", { name: "退会の手続きを始める" }));
      await screen.findByRole("button", { name: "Fake Google" });
      const calls = nonceCalls.length;
      await user.click(screen.getByRole("button", { name: "開発用の再認証" }));
      await elapse(5000);
      // The refresh (due after 1 second) waits: no new nonce, no new button while the reply is awaited.
      expect(nonceCalls).toHaveLength(calls);
      expect(vi.mocked(gis.renderButton)).toHaveBeenCalledTimes(calls);
      reply!(error(500, "internal_error"));
      await waitFor(() => expect(nonceCalls).toHaveLength(calls + 1));
    } finally {
      vi.useRealTimers();
    }
  });

  it("a nonce that cannot be fetched is the Google load failure (with 再試行), and an ended session says so", async () => {
    let answer: () => Response | Error = () => new TypeError("Failed to fetch");
    const { gis, user } = setup([], {}, () => answer());
    await user.click(screen.getByRole("button", { name: "退会の手続きを始める" }));
    await screen.findByText("Google ログインを読み込めませんでした(通信を確認して再試行してください)。");
    expect(gis.initialize).not.toHaveBeenCalled();
    answer = () => error(401, "unauthenticated");
    await user.click(screen.getByRole("button", { name: "再試行" }));
    expect(await screen.findByRole("link", { name: "ログインし直す" })).toBeTruthy();
  });

  it("uses the development re-authentication when development login is on", async () => {
    const { calls, user } = setup([reauthOk()], { googleClientId: null, devLogin: true });
    await user.click(screen.getByRole("button", { name: "退会の手続きを始める" }));
    await user.click(screen.getByRole("button", { name: "開発用の再認証" }));
    await screen.findByRole("heading", { name: "削除されるもの" });
    expect(calls[0]?.path).toBe("/api/v1/auth/dev-reauth");
  });

  it("cancel drops the confirmation and the token", async () => {
    const { user } = setup([reauthOk()]);
    await reachConfirmation(user);
    await user.click(screen.getByRole("button", { name: "やめる" }));
    expect(screen.queryByRole("heading", { name: "削除されるもの" })).toBeNull();
    expect(screen.getByRole("button", { name: "退会の手続きを始める" })).toBeTruthy();
  });

  it("names unsent changes in the confirmation and discards them after the deletion", async () => {
    const { queue, onDeleted, user } = setup([reauthOk(), json(200, { deleted: true })]);
    queue.enqueue("profile.heightCm", { method: "PATCH", path: "/api/v1/profile", body: { heightCm: 170 } }, { label: "身長" });
    await reachConfirmation(user);
    expect(screen.getByText("未送信の変更も破棄されます。")).toBeTruthy();
    await user.type(screen.getByLabelText("確認のため「退会する」と入力してください"), "退会する");
    await user.click(screen.getByRole("button", { name: "アカウントを削除する" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(queue.snapshot().jobs).toEqual([]);
  });
});
