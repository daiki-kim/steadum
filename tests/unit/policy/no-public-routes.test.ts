import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Spec 15-1 (GAP-3): health data is never used for public profiles, ads or
 * rankings. Checked on the route list itself (src/app, the App Router's file
 * system): there is no share/public/ranking address, every screen that shows
 * records sits under the signed-in `(app)` layout, and every API route is
 * either signed-in (`sessionAuth`) or one of the few listed routes that carry
 * no health data. A new public page or share endpoint fails here until it is
 * deliberately listed (and the spec allows it).
 */

const APP = join(process.cwd(), "src", "app");

type Route = { file: string; url: string; kind: "page" | "route" };

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

/** `(app)/meals/[date]/page.tsx` → `/meals/[date]` (route groups are not part of the URL). */
function routes(): Route[] {
  return walk(APP)
    .filter((file) => /(^|[\\/])(page|route)\.(tsx?|jsx?)$/.test(file))
    .map((file) => {
      const parts = relative(APP, file).split(sep);
      const name = parts.pop()!;
      const url = "/" + parts.filter((p) => !/^\(.*\)$/.test(p)).join("/");
      return { file: relative(APP, file).split(sep).join("/"), url, kind: name.startsWith("page") ? "page" : "route" };
    });
}

/**
 * Address segments a public profile, a share link, a feed, a ranking or an ad
 * would use. Words that are also ordinary private resources (user, member,
 * tracking…) are left out: a signed-in `/api/v1/users/me` is not public, and
 * the handler check below catches any route that answers without a session.
 */
const PUBLIC_SEGMENT = /^(share|shares|shared|sharing|public|publish|published|embed|feed|feeds|explore|discover|community|social|leaderboards?|rankings?|ranks?|ads?|advert|advertising|sponsor(ed)?|pixel|beacon)$/i;

/** A profile page of someone by id (`/profile/[id]`), where the signed-in user's own `/profile` is not. */
const PROFILE_OF_SOMEONE = /^profiles?\/\[/i;

/** Pages outside the signed-in `(app)` layout. None of them shows a record. */
const PAGES_OUTSIDE_APP = new Set([
  "page.tsx", // `/` redirects to /today
  "login/page.tsx",
  "invite/page.tsx", // INV-2: hands the invite link's token over and goes to /login; shows nothing
  // INV-3: its layout lets only the admin in (anyone else gets the unknown-address 404) and wraps it in AppFrame, the (app) layout's session guard and frame.
  "admin/page.tsx",
  // DESIGN-9: the console's sections, under the same layout.
  "admin/invites/page.tsx",
  "admin/allowlist/page.tsx",
  // NEWS-2: the console's news section, behind the same layout.
  "admin/news/page.tsx",
  "admin/news/new/page.tsx",
  "admin/news/[id]/page.tsx",
  "ui-fixtures/page.tsx", // 404 unless the E2E server sets UI_FIXTURES=1; shows no user data
  // Spec 15 (INV-4): readable without signing in; static policy text, no user data.
  "(public)/privacy/page.tsx",
  "(public)/terms/page.tsx",
]);

/**
 * API route methods whose handlers do not refuse up front without a session. Each
 * carries no health data: liveness/readiness/version, and signing in or out.
 * Listed per method, and the methods must be exactly the ones the file exports:
 * a new method added to a listed file (a `GET` beside the withdrawal's `POST`)
 * fails here instead of being skipped with the rest of the file.
 */
const API_WITHOUT_SESSION: readonly { file: string; methods: readonly string[] }[] = [
  { file: "api/v1/health/live/route.ts", methods: ["GET"] },
  { file: "api/v1/health/ready/route.ts", methods: ["GET"] },
  { file: "api/v1/version/route.ts", methods: ["GET"] },
  { file: "api/v1/auth/login/route.ts", methods: ["POST"] },
  { file: "api/v1/auth/login-nonce/route.ts", methods: ["POST"] }, // the Google nonce for signing in (SEC-6)
  { file: "api/v1/auth/dev-login/route.ts", methods: ["POST"] }, // 404 in production
  { file: "api/v1/auth/dev-reauth/route.ts", methods: ["POST"] }, // 404 in production
  { file: "api/v1/auth/logout/route.ts", methods: ["POST"] },
  { file: "api/v1/auth/session/route.ts", methods: ["GET"] }, // says only that the caller has no session
  // The invite page hands the link's token over (INV-2): sets the invite cookie; reads nothing.
  { file: "api/v1/auth/invite/route.ts", methods: ["POST"] },
  // Every address no route serves: the plain JSON 404 (INV-2, spec 4.4).
  { file: "api/v1/[...rest]/route.ts", methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] },
  // Public so a re-sent withdrawal still answers 200 after the account is gone; it checks the
  // session inside its transaction (401 without one: tests/integration/account).
  { file: "api/v1/account/deletion/route.ts", methods: ["POST"] },
];

/**
 * The admin API (spec 4.4, INV-2) refuses anyone but an admin with the plain
 * 404 an unknown address gets, a session or not: stricter than 401, which
 * would tell that the address exists.
 */
const ADMIN_PREFIX = "api/v1/admin/";

/** Whether `method` of `file` is a listed data-free exception. */
function isListed(file: string, method: string): boolean {
  return API_WITHOUT_SESSION.some((e) => e.file === file && e.methods.includes(method));
}

const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

/** Every exported HTTP method handler of a route file. */
async function handlersOf(file: string): Promise<[string, Handler][]> {
  const mod = (await import(join(APP, file))) as Record<string, unknown>;
  return METHODS.filter((m) => typeof mod[m] === "function").map((m) => [m, mod[m] as Handler]);
}

/** A request with no session cookie, from the app's own origin (so only the missing session can refuse it). */
function anonymous(method: string, url: string): Request {
  const body = method === "GET" || method === "HEAD" ? undefined : "{}";
  return new Request(`http://localhost${url}`, {
    method,
    headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
    body,
  });
}

/** `[id]` → a well-formed id, `[date]` → a date: auth is checked before the params, but give it valid ones anyway. */
function paramsOf(url: string): Record<string, string> {
  const params: Record<string, string> = {};
  for (const [, name] of url.matchAll(/\[([^\]]+)\]/g)) params[name!] = name === "date" ? "2026-06-01" : "00000000-0000-4000-8000-000000000000";
  return params;
}

const ROOT = process.cwd();

describe("no public, shared or ranking addresses (spec 15-1)", () => {
  const all = routes();
  const api = all.filter((r) => r.kind === "route" && r.file.startsWith("api/"));

  beforeAll(() => {
    // An address that refuses connections: a handler that reached the database without a session would fail, not pass.
    vi.stubEnv("DATABASE_URL", "postgres://nobody:nothing@127.0.0.1:1/none");
    vi.stubEnv("UI_FIXTURES", undefined);
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("finds the app's routes (the walk is not empty)", () => {
    expect(all.length).toBeGreaterThan(40);
    expect(all.map((r) => r.url)).toEqual(expect.arrayContaining(["/today", "/progress/goals", "/api/v1/body-records", "/api/v1/profile"]));
  });

  it("no route address has a share, public-profile, feed, ranking or advertising segment", () => {
    const offending = all.filter((r) => r.url.split("/").some((segment, i, segments) => PUBLIC_SEGMENT.test(segment) || PROFILE_OF_SOMEONE.test(`${segment}/${segments[i + 1] ?? ""}`)));
    expect(offending.map((r) => r.url)).toEqual([]);
  });

  it("there is no other router: no Pages Router directory beside src/app", () => {
    for (const dir of ["pages", "src/pages"]) expect(existsSync(join(ROOT, dir)), dir).toBe(false);
  });

  it("nothing re-routes addresses: no rewrites/redirects in next.config, no rewrite in the proxy", () => {
    const config = readFileSync(join(ROOT, "next.config.ts"), "utf8");
    // `headers` stays allowed: it only sets response headers (CSP and other security headers) and adds no address.
    expect(config).not.toMatch(/\b(rewrites|redirects)\s*[:(]/);
    const proxy = readFileSync(join(ROOT, "src/proxy.ts"), "utf8");
    expect(proxy).not.toMatch(/\.rewrite\s*\(/);
    // The proxy's only redirect is to the login screen.
    expect([...proxy.matchAll(/NextResponse\.redirect\(([^)]*\))/g)].map((m) => m[1])).toEqual(['new URL("/login", request.url)']);
  });

  it("every page outside the listed ones is under the signed-in (app) layout", () => {
    const outside = all.filter((r) => r.kind === "page" && !r.file.startsWith("(app)/") && !PAGES_OUTSIDE_APP.has(r.file));
    expect(outside.map((r) => r.file)).toEqual([]);
  });

  it("every handler of the admin API answers the not-found 404 without a session (INV-2)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const admin = api.filter((r) => r.file.startsWith(ADMIN_PREFIX));
    const answered: string[] = [];
    let checked = 0;
    for (const r of admin) {
      for (const [method, handler] of await handlersOf(r.file)) {
        const response = await handler(anonymous(method, r.url), { params: Promise.resolve(paramsOf(r.url)) });
        checked++;
        const body = await response.text();
        if (response.status !== 404 || body !== JSON.stringify({ error: { code: "not_found", message: "Resource not found." } })) answered.push(`${method} ${r.url} → ${response.status}`);
      }
    }
    expect(answered).toEqual([]);
    // Five route files (invites, invites/[id], allowlist, news, news/[id]), each exporting every method, so this is not vacuous.
    expect(checked).toBe(5 * METHODS.length);
  });

  it("every handler of every API route answers 401 without a session, but for the listed data-free routes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const answered: string[] = [];
    let checked = 0;
    for (const r of api) {
      if (r.file.startsWith(ADMIN_PREFIX)) continue;
      const handlers = await handlersOf(r.file);
      expect(handlers.length, r.file).toBeGreaterThan(0);
      for (const [method, handler] of handlers) {
        if (isListed(r.file, method)) continue;
        const response = await handler(anonymous(method, r.url), { params: Promise.resolve(paramsOf(r.url)) });
        checked++;
        if (response.status !== 401) answered.push(`${method} ${r.url} → ${response.status}`);
      }
    }
    expect(answered).toEqual([]);
    expect(checked).toBeGreaterThan(40);
    // The list is kept exact: a listed route that is gone is removed from it.
    expect(API_WITHOUT_SESSION.filter((e) => !api.some((r) => r.file === e.file)).map((e) => e.file)).toEqual([]);
  });

  it("each listed data-free route exports exactly its listed methods (a new method on it is not skipped)", async () => {
    expect(new Set(API_WITHOUT_SESSION.map((e) => e.file)).size).toBe(API_WITHOUT_SESSION.length);
    for (const { file, methods } of API_WITHOUT_SESSION) {
      const exported = (await handlersOf(file)).map(([method]) => method);
      expect([...exported].sort(), file).toEqual([...methods].sort());
    }
  });

  it("the E2E-only fixture APIs stay under /ui-fixtures and are not found unless the E2E server enables them", async () => {
    const fixtures = all.filter((r) => r.kind === "route" && !r.file.startsWith("api/"));
    expect(fixtures.length).toBeGreaterThan(0);
    for (const r of fixtures) {
      expect(r.file.startsWith("ui-fixtures/api/"), r.file).toBe(true);
      for (const [method, handler] of await handlersOf(r.file)) {
        const response = await handler(anonymous(method, r.url), { params: Promise.resolve(paramsOf(r.url)) });
        expect(response.status, `${method} ${r.url}`).toBe(404);
      }
    }
  });
});

describe("no Service Worker or web manifest in the source (spec 3.1-4)", () => {
  it("no source file mentions serviceWorker, and public/ holds no manifest or worker script", () => {
    const sources = walk(join(ROOT, "src")).filter((f) => /\.(tsx?|jsx?|mjs|cjs)$/.test(f));
    expect(sources.length).toBeGreaterThan(50);
    expect(sources.filter((f) => /serviceWorker|service-worker|workbox/i.test(readFileSync(f, "utf8"))).map((f) => relative(ROOT, f))).toEqual([]);
    expect(walk(join(ROOT, "src", "app")).filter((f) => /(^|[\\/])manifest\.(json|webmanifest|ts|js)$/.test(f))).toEqual([]);
    const pub = join(ROOT, "public");
    const files = existsSync(pub) ? walk(pub).map((f) => relative(pub, f)) : [];
    expect(files.filter((f) => /\.webmanifest$|manifest\.json$|(^|\/)(sw|service-?worker|workbox[^/]*)\.js$/i.test(f))).toEqual([]);
  });
});
