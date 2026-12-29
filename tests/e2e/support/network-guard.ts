import type { Browser, BrowserContext } from "@playwright/test";

/**
 * Keeps E2E browsers on this machine (FIX-38), so `make verify` gives the
 * same result offline as online.
 *
 * Every guarded context routes each request whose host is not this machine:
 * Google's sign-in script (the one outside script the app loads) is answered
 * by an inert stand-in, anything else is aborted and recorded. A spec that
 * routes a URL itself (`page.route`, or `context.route` after the guard) is
 * served by its own handler first, so its fake Google still wins. A response
 * from a non-loopback server address is recorded too: it catches a spec route
 * that `continue()`s an outside request past the guard.
 *
 * tests/e2e/fixtures.ts guards the test's `context` and every
 * `browser.newContext()` of the test, and fails the test at teardown when
 * anything was recorded, after `settleNetworkChecks` has waited for every
 * server-address check still in flight (FIX-41).
 */

export const GIS_SCRIPT = "https://accounts.google.com/gsi/client";

/**
 * The stand-in for Google's script: `google.accounts.id` with a plain button
 * that hands the app's callback a credential the server refuses (not signed
 * by Google), so a click behaves like a refused sign-in, never a real one.
 */
export const GIS_STUB = `window.google = { accounts: { id: {
  initialize(options) { window.__e2eGisOptions = options; },
  renderButton(host, options) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Google (E2E stub)";
    button.setAttribute("data-testid", "e2e-gis-stub");
    Object.assign(button.style, { display: "block", width: ((options && options.width) || 240) + "px", height: "40px" });
    button.onclick = () => window.__e2eGisOptions && window.__e2eGisOptions.callback({ credential: "e2e.stub.credential" });
    host.append(button);
  },
} } };`;

const NETWORK_SCHEMES = new Set(["http:", "https:", "ws:", "wss:"]);

/** True for an IPv4 loopback (127/8) or IPv6 loopback (::1, or 127/8 mapped into IPv6). */
export function isLoopbackAddress(address: string): boolean {
  const bare = address.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  if (bare === "::1") return true;
  const v4 = bare.replace(/^::ffff:/, "");
  return /^127(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(v4);
}

/** True when loading `url` cannot leave this machine: a loopback host, `localhost` (RFC 6761), or no network scheme at all. */
export function isLocalUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!NETWORK_SCHEMES.has(parsed.protocol)) return true;
  const host = parsed.hostname.toLowerCase();
  return host === "localhost" || host.endsWith(".localhost") || isLoopbackAddress(host);
}

const guarded = new WeakSet<BrowserContext>();

/** The server-address checks still running, per violations list they record into. */
const inFlight = new WeakMap<string[], Set<Promise<void>>>();

function track(violations: string[], check: Promise<void>): void {
  let checks = inFlight.get(violations);
  if (!checks) inFlight.set(violations, (checks = new Set()));
  checks.add(check);
  void check.finally(() => checks.delete(check));
}

/** Resolves once every response check recording into `violations` has settled, including ones started meanwhile. */
export async function settleNetworkChecks(violations: string[]): Promise<void> {
  for (let checks = inFlight.get(violations); checks && checks.size > 0; checks = inFlight.get(violations)) {
    await Promise.allSettled([...checks]);
  }
}

/** Routes `context`'s outside requests as described above; recording into `violations`. Idempotent per context. */
export async function guardContext(context: BrowserContext, violations: string[]): Promise<void> {
  if (guarded.has(context)) return;
  guarded.add(context);
  await context.route(
    (url) => !isLocalUrl(url.href),
    async (route) => {
      const request = route.request();
      if (request.url() === GIS_SCRIPT) {
        await route.fulfill({ contentType: "text/javascript", body: GIS_STUB });
        return;
      }
      violations.push(`${request.method()} ${request.url()}`);
      await route.abort("blockedbyclient");
    },
  );
  await context.routeWebSocket(
    (url) => !isLocalUrl(url.href),
    (ws) => {
      violations.push(`WebSocket ${ws.url()}`);
      void ws.close();
    },
  );
  context.on("response", (response) => {
    track(
      violations,
      response.serverAddr().then(
        (address) => {
          if (address && !isLoopbackAddress(address.ipAddress)) violations.push(`${response.request().method()} ${response.url()} answered by ${address.ipAddress}`);
        },
        () => undefined,
      ),
    );
  });
}

/**
 * Makes every `browser.newContext()` of one test a guarded context until the
 * returned function restores the original method.
 */
export function guardNewContexts(browser: Browser, violations: string[]): () => void {
  const original = browser.newContext;
  browser.newContext = async function (this: Browser, ...args: Parameters<Browser["newContext"]>) {
    const context = await original.apply(this, args);
    await guardContext(context, violations);
    return context;
  };
  return () => {
    browser.newContext = original;
  };
}

/** The text between the parenthesis at `open` and its match, or null when it is never closed. */
function argumentsAt(source: string, open: number): string | null {
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "(") depth += 1;
    else if (source[i] === ")" && --depth === 0) return source.slice(open + 1, i);
  }
  return null;
}

/**
 * Ways a spec or helper could get a browser page or a request past the
 * guarded fixtures, found in its source: Playwright's own `test` (unguarded
 * `page`/`context`), `browser.newPage()` (a context the fixture never sees),
 * launching a browser of its own, or a `playwright.request.newContext()`
 * (an API context no route reaches) given a URL off this machine (FIX-41).
 */
export function unguardedBrowserUse(source: string): string[] {
  const findings: string[] = [];
  const imports = [...source.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s*from\s*["']@playwright\/test["']/g)];
  // Any other mention (a namespace or default import, a require) could bring Playwright's `test` in unseen.
  // Inline type references (`import("@playwright/test").Page`) are types only.
  const typeReferences = (source.match(/import\(\s*["']@playwright\/test["']\s*\)\.[A-Z]/g) ?? []).length;
  if (imports.length + typeReferences !== (source.match(/["']@playwright\/test["']/g) ?? []).length) findings.push("unparsed @playwright/test import");
  for (const match of imports) {
    if (match[1]) continue;
    const names = match[2]!.split(",").map((part) => part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]);
    if (names.includes("test")) findings.push("imports test from @playwright/test");
  }
  if (/\bbrowser\s*\.\s*newPage\s*\(/.test(source)) findings.push("browser.newPage()");
  if (/\.launch(PersistentContext|Server)?\s*\(/.test(source)) findings.push("launches a browser");
  const requestContexts = [...source.matchAll(/\brequest\s*\.\s*newContext\s*\(/g)];
  // Every mention is a call whose arguments can be read; one passed around by reference could get any URL.
  if (requestContexts.length !== (source.match(/\brequest\s*\.\s*newContext\b/g) ?? []).length) findings.push("unparsed request.newContext");
  for (const call of requestContexts) {
    const args = argumentsAt(source, call.index + call[0].length - 1);
    if (args === null) {
      findings.push("unparsed request.newContext");
      continue;
    }
    for (const [, url] of args.matchAll(/["'`]([a-z][a-z0-9+.-]*:\/\/[^"'`]*)["'`]/gi)) {
      if (!isLocalUrl(url!)) findings.push(`request.newContext() to ${url}`);
    }
  }
  return findings;
}
