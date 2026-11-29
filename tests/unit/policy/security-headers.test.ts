import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { MAX_JSON_BODY_BYTES } from "@/server/http/route";

import nextConfig, { SECURITY_HEADERS } from "../../../next.config";

/**
 * SEC-6: Caddy (production's TLS front) and the app (next.config.ts) send the
 * same security headers, and Caddy caps request bodies. Checked against a
 * real Caddy 2.10 by hand when this was written (see the PR); this test keeps
 * the two lists from drifting apart.
 */

const caddyfile = readFileSync(path.resolve(import.meta.dirname, "../../../deploy/caddy/Caddyfile"), "utf8");

/** The site's `header { … }` block: its `Name value` lines (quotes removed), `-Name` deletions and other subdirectives. */
function caddyHeaders() {
  const block = caddyfile.match(/\n\s*header \{\n([\s\S]*?)\n\s*\}/)![1]!;
  const set = new Map<string, string>();
  const removed: string[] = [];
  const subdirectives: string[] = [];
  for (const raw of block.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    if (line === "defer") {
      subdirectives.push(line);
      continue;
    }
    if (line.startsWith("-")) {
      removed.push(line.slice(1));
      continue;
    }
    const [, name, value] = line.match(/^(\S+)\s+"?(.*?)"?$/)!;
    set.set(name!, value!);
  }
  return { set, removed, subdirectives };
}

describe("security headers", () => {
  it("are the same in the app and in Caddy, except HSTS, which only Caddy (TLS) sends", () => {
    const { set } = caddyHeaders();
    const app = new Map(SECURITY_HEADERS.map(({ key, value }) => [key, value]));
    expect(set.get("Strict-Transport-Security")).toMatch(/^max-age=\d+/);
    set.delete("Strict-Transport-Security");
    expect(app).toEqual(set);
    expect(app.has("Strict-Transport-Security")).toBe(false);
    expect(app.has("Content-Security-Policy")).toBe(false); // per request, src/proxy.ts
  });

  it("include COOP that still lets Google's sign-in popup report back", () => {
    expect(SECURITY_HEADERS).toContainEqual({ key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" });
  });

  it("Caddy defers its header block, so each header the app also sends ends up with Caddy's single value", () => {
    // Without `defer` (and without the `-Server` deletion, which implies it),
    // Caddy sets these before reverse_proxy copies the app's response headers
    // in, and X-Frame-Options / COOP go out twice, which browsers may treat
    // as invalid. Deferred, Caddy replaces the app's values as the response
    // is written. Checked against a real Caddy 2.10 by hand (see the SEC-8 PR).
    const { set, subdirectives } = caddyHeaders();
    expect(subdirectives).toEqual(["defer"]);
    for (const name of ["X-Frame-Options", "Cross-Origin-Opener-Policy"]) {
      expect(set.has(name)).toBe(true);
      expect(SECURITY_HEADERS.map(({ key }) => key)).toContain(name);
    }
  });

  it("the app buffers at most about 256 KB of a request body for src/proxy.ts, more than any body it accepts", () => {
    // Next copies the body of each request src/proxy.ts sees into memory, up
    // to this size (10 MB by default), and passes on the first part only when
    // it is exceeded. Above MAX_JSON_BODY_BYTES, a cut-off body is still too
    // large for the route, so it is refused (413) and never read as JSON.
    const limit = nextConfig.experimental?.proxyClientMaxBodySize;
    expect(limit).toBe(256 * 1024);
    expect(limit as number).toBeGreaterThan(MAX_JSON_BODY_BYTES);
  });

  it("Caddy removes Server and Via, and refuses bodies over 256 KB", () => {
    expect(caddyHeaders().removed.sort()).toEqual(["Server", "Via"]);
    expect(caddyfile).toMatch(/\n\s*request_body \{\n\s*max_size 256KB\n\s*\}/);
  });
});
