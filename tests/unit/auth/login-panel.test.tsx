// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LoginPanel, type GoogleIdentityServices } from "@/app/login/login-panel";

import { renderWithIntl } from "../../support/render";

/** A stand-in for Google Identity Services: renders a plain button that hands back `credential`. */
function fakeGis(credential = "google-credential") {
  const gis: GoogleIdentityServices & { callback?: (response: { credential: string }) => void } = {
    initialize: vi.fn((options) => {
      gis.callback = options.callback;
    }),
    renderButton: vi.fn((host: HTMLElement) => {
      const button = document.createElement("button");
      button.textContent = "Fake Google";
      button.addEventListener("click", () => gis.callback?.({ credential }));
      host.replaceChildren(button);
    }),
  };
  return gis;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let nonceCount = 0;
const nonceOk = () => json(200, { nonce: `nonce-${++nonceCount}`, expiresInSeconds: 600 });

/**
 * `responses` answer the sign-in requests in order; the login nonce
 * (`POST /api/v1/auth/login-nonce`, fetched each time the Google button is
 * set up) is answered apart by `nonceResponse` and counted in `nonceCalls`.
 */
function setup(
  props: Partial<Parameters<typeof LoginPanel>[0]> = {},
  responses: Array<Response | Error> = [],
  nonceResponse: () => Response | Error = nonceOk,
) {
  const nonceCalls: string[] = [];
  const fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/v1/auth/login-nonce") {
      nonceCalls.push(init?.method ?? "GET");
      const answer = nonceResponse();
      if (answer instanceof Error) throw answer;
      return answer;
    }
    const next = responses.shift();
    if (!next) throw new Error(`unexpected fetch ${path}`);
    if (next instanceof Error) throw next;
    return next;
  });
  vi.stubGlobal("fetch", fetchMock);
  const onSignedIn = vi.fn();
  const gis = fakeGis();
  const loadGoogle = vi.fn(async () => gis);
  renderWithIntl(<LoginPanel googleClientId="client-id" devLogin={false} reason={null} loadGoogle={loadGoogle} onSignedIn={onSignedIn} {...props} />);
  const signInCalls = () => (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>).filter(([path]) => path !== "/api/v1/auth/login-nonce");
  return { fetchMock, signInCalls, nonceCalls, onSignedIn, gis, loadGoogle, user: userEvent.setup() };
}

afterEach(() => vi.unstubAllGlobals());

describe("LoginPanel", () => {
  // UX-12: no label above the headline in either locale; the brand row is followed by the headline itself.
  for (const [locale, headline, removed] of [
    ["ja", "日々の記録を、静かな前進へ。", "本人専用"],
    ["en", "Turn daily records into steady progress.", "Owner access"],
  ] as const) {
    it(`${locale}: shows no label above the headline (no "${removed}")`, () => {
      vi.stubGlobal("fetch", vi.fn(async () => nonceOk()));
      const { container } = renderWithIntl(
        <LoginPanel googleClientId="client-id" devLogin={false} reason={null} loadGoogle={vi.fn(async () => fakeGis())} onSignedIn={vi.fn()} />,
        { locale },
      );
      expect(screen.queryByText(removed)).toBeNull();
      expect(container.textContent).not.toContain(removed);
      const heading = screen.getByRole("heading", { level: 1, name: headline });
      expect(container.querySelector(".login-brand")!.nextElementSibling).toBe(heading);
    });
  }

  it("shows the brand as the logo mark (decorative) and the wordmark", () => {
    setup();
    const brand = document.querySelector(".login-brand")!;
    expect(brand.querySelector("svg.ui-logo__mark")).toHaveAttribute("aria-hidden", "true");
    expect(brand.querySelector(".ui-logo__wordmark")).toHaveTextContent("Steadum");
    // BETA-1: the beta label in words, in the wordmark's row and read with it (not inside a link here).
    const name = brand.querySelector(".ui-logo__name")!;
    // FIX-18: a visually hidden space between them, so the brand reads as two words.
    expect([...name.children].map((child) => [child.className, child.textContent])).toEqual([
      ["ui-logo__wordmark", "Steadum"],
      ["sr-only", " "],
      ["ui-badge ui-beta", "ベータ"],
    ]);
    expect(brand.textContent).toBe("Steadum ベータ");
  });

  it("renders the Google button with the configured client id and signs in with its credential", async () => {
    const { fetchMock, onSignedIn, gis, nonceCalls, user } = setup({}, [json(200, { user: { id: "u", email: "e" } })]);
    await user.click(await screen.findByRole("button", { name: "Fake Google" }));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
    // SEC-6: Google is initialized with the server's login nonce, which it copies into the token.
    expect(nonceCalls).toEqual(["POST"]);
    expect(gis.initialize).toHaveBeenCalledWith(expect.objectContaining({ client_id: "client-id", nonce: `nonce-${nonceCount}` }));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/login",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ credential: "google-credential" }) }),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  describe("a refused sign-in (INV-0)", () => {
    for (const status of [401, 403]) {
      it(`${status}: shows the coming-soon view, and its action goes back to the Google button`, async () => {
        const { onSignedIn, user } = setup({}, [json(status, { error: { code: "access_denied" } })]);
        await user.click(await screen.findByRole("button", { name: "Fake Google" }));
        const heading = await screen.findByRole("heading", { level: 1, name: "Steadum はまもなく公開です" });
        expect(onSignedIn).not.toHaveBeenCalled();
        expect(heading).toHaveFocus();
        // One paragraph, its second phrase in a span of its own (UI-10).
        expect(screen.getByText((_, node) => node?.tagName === "P" && node.textContent === "いまは招待制で、公開に向けて準備を進めています。")).toBeVisible();
        // Not an error: no alert, no retry, and the sign-in screen's own lines are gone.
        expect(screen.queryByRole("alert")).toBeNull();
        expect(screen.queryByRole("button", { name: "再試行" })).toBeNull();
        expect(screen.queryByText("記録は本人だけが閲覧できます。")).toBeNull();
        expect(screen.queryByRole("group", { name: "Google でログイン" })).toBeNull();
        expect(document.querySelector(".login-brand .ui-logo__wordmark")).toHaveTextContent("Steadum");
        expect(document.querySelector(".login-brand .ui-beta")).toHaveTextContent("ベータ");

        await user.click(screen.getByRole("button", { name: "別のアカウントでログイン" }));
        expect(screen.getByRole("heading", { level: 1, name: "日々の記録を、静かな前進へ。" })).toHaveFocus();
        expect(screen.queryByRole("button", { name: "別のアカウントでログイン" })).toBeNull();
        expect(await screen.findByRole("button", { name: "Fake Google" })).toBeVisible();
        expect(screen.getByRole("group", { name: "Google でログイン" })).toBeVisible();
        expect(screen.getByText("記録は本人だけが閲覧できます。")).toBeInTheDocument();
      });
    }

    it("a development sign-in refused the same way shows the same view and leads back to its button", async () => {
      const { user } = setup({ devLogin: true, googleClientId: null }, [json(403, { error: { code: "access_denied" } })]);
      await user.click(screen.getByRole("button", { name: "開発用ログイン" }));
      expect(await screen.findByRole("heading", { level: 1, name: "Steadum はまもなく公開です" })).toHaveFocus();
      expect(screen.queryByRole("button", { name: "開発用ログイン" })).toBeNull();
      await user.click(screen.getByRole("button", { name: "別のアカウントでログイン" }));
      expect(screen.getByRole("button", { name: "開発用ログイン" })).toBeVisible();
    });
  });

  it("tells a connection failure apart and retries the same credential", async () => {
    const { signInCalls, nonceCalls, onSignedIn, user } = setup({}, [new TypeError("Failed to fetch"), json(200, { user: {} })]);
    await user.click(await screen.findByRole("button", { name: "Fake Google" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("サーバーに接続できませんでした");
    await user.click(screen.getByRole("button", { name: "再試行" }));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
    expect(signInCalls()).toHaveLength(2);
    expect(signInCalls()[1]![1].body).toBe(JSON.stringify({ credential: "google-credential" }));
    // The credential's nonce is kept: no new one was fetched for the resend.
    expect(nonceCalls).toHaveLength(1);
  });

  it("treats 503 auth_unavailable as a connection failure", async () => {
    const { user } = setup({}, [json(503, { error: { code: "auth_unavailable" } })]);
    await user.click(await screen.findByRole("button", { name: "Fake Google" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("サーバーに接続できませんでした");
  });

  it("explains a rate limit", async () => {
    const { user } = setup({}, [json(429, { error: { code: "rate_limited" } })]);
    await user.click(await screen.findByRole("button", { name: "Fake Google" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("試行回数が多すぎます");
  });

  it("asks to sign in again after a session expired", async () => {
    setup({ reason: "expired" });
    expect(await screen.findByText("有効期限が切れたため、もう一度ログインしてください。")).toBeInTheDocument();
  });

  it("offers a retry when Google's script cannot be loaded", async () => {
    const gis = fakeGis();
    const loadGoogle = vi.fn().mockRejectedValueOnce(new Error("blocked")).mockResolvedValueOnce(gis);
    const { user } = setup({ loadGoogle });
    expect(await screen.findByRole("alert")).toHaveTextContent("Google ログインを読み込めませんでした");
    await user.click(screen.getByRole("button", { name: "再試行" }));
    expect(await screen.findByRole("button", { name: "Fake Google" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("without a Google client id and with development login: no Google button and no error", async () => {
    const { loadGoogle } = setup({ googleClientId: null, devLogin: true });
    expect(screen.getByRole("button", { name: "開発用ログイン" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Google でログイン" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(loadGoogle).not.toHaveBeenCalled();
  });

  it("without a Google client id and no other way in: says sign-in is not configured, with no retry", async () => {
    const { loadGoogle } = setup({ googleClientId: null, devLogin: false });
    expect(await screen.findByRole("alert")).toHaveTextContent("ログインが設定されていません");
    expect(screen.queryByRole("button", { name: "再試行" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Google でログイン" })).toBeNull();
    expect(loadGoogle).not.toHaveBeenCalled();
  });

  it("shows the development sign-in only when enabled, and it signs in", async () => {
    const off = setup();
    await screen.findByRole("button", { name: "Fake Google" });
    expect(screen.queryByRole("button", { name: "開発用ログイン" })).toBeNull();
    off.fetchMock.mockReset();

    document.body.replaceChildren();
    const { fetchMock, onSignedIn, user } = setup({ devLogin: true, googleClientId: null }, [json(200, { user: {} })]);
    await user.click(screen.getByRole("button", { name: "開発用ログイン" }));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/auth/dev-login", expect.objectContaining({ method: "POST" }));
  });

  describe("login nonce (SEC-6)", () => {
    it("sets the button up again with a new nonce after a refusal", async () => {
      const { gis, nonceCalls, user } = setup({}, [json(403, { error: { code: "access_denied" } })]);
      await user.click(await screen.findByRole("button", { name: "Fake Google" }));
      expect(await screen.findByRole("heading", { level: 1, name: "Steadum はまもなく公開です" })).toBeInTheDocument();
      await waitFor(() => expect(nonceCalls).toHaveLength(2));
      await waitFor(() => expect(gis.initialize).toHaveBeenCalledTimes(2));
      const nonces = (gis.initialize as ReturnType<typeof vi.fn>).mock.calls.map(([options]) => (options as { nonce: string }).nonce);
      expect(new Set(nonces).size).toBe(2);
      await user.click(screen.getByRole("button", { name: "別のアカウントでログイン" }));
      expect(await screen.findByRole("button", { name: "Fake Google" })).toBeInTheDocument();
    });

    it("without a nonce from the server: no Google button, a connection error and a retry that fetches it again", async () => {
      let fail = true;
      const { gis, nonceCalls, user } = setup({}, [], () => (fail ? new TypeError("Failed to fetch") : nonceOk()));
      expect(await screen.findByRole("alert")).toHaveTextContent("サーバーに接続できませんでした");
      expect(gis.initialize).not.toHaveBeenCalled();
      expect(screen.queryByRole("group", { name: "Google でログイン" })).toBeNull();
      fail = false;
      await user.click(screen.getByRole("button", { name: "再試行" }));
      expect(await screen.findByRole("button", { name: "Fake Google" })).toBeInTheDocument();
      expect(nonceCalls).toHaveLength(2);
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("a server error for the nonce is the same connection error", async () => {
      setup({}, [], () => json(500, { error: { code: "internal_error", message: "x" } }));
      expect(await screen.findByRole("alert")).toHaveTextContent("サーバーに接続できませんでした");
    });

    it("replaces the nonce shortly before it expires", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const { gis, nonceCalls } = setup();
        await screen.findByRole("button", { name: "Fake Google" });
        expect(nonceCalls).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(530_000);
        expect(nonceCalls).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(15_000);
        await waitFor(() => expect(nonceCalls).toHaveLength(2));
        await waitFor(() => expect(gis.initialize).toHaveBeenCalledTimes(2));
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
