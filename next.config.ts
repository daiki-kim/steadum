import { fileURLToPath } from "node:url";

import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

// Pin the project root: worktrees live under .worktrees/<ID> inside the main
// checkout, and without this Next infers the outer checkout (its lockfile) as
// the root, which moves .next/standalone/server.js.
const root = fileURLToPath(new URL(".", import.meta.url));

/**
 * Security headers on every response, mirroring deploy/caddy/Caddyfile
 * (SEC-6). Caddy sets them in production; the app sets them too so the
 * standalone server is never without them (defence in depth) and the E2E
 * suite, which runs that server without Caddy, catches a regression.
 * Strict-Transport-Security stays with Caddy, which terminates TLS: sent by
 * the app it would also reach http://localhost (`make up`), where browsers
 * ignore it, and https://localhost (`make prod-local`), where it would pin
 * every localhost port to https. The CSP is set per request by src/proxy.ts.
 */
export const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  // Keeps the window from other origins' pages it opens, but lets Google's sign-in popup report back.
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
];

const nextConfig: NextConfig = {
  // The production image (deploy/) ships the standalone server.
  output: "standalone",
  outputFileTracingRoot: root,
  turbopack: { root },
  // `next dev` otherwise injects a managed block into AGENTS.md (the agent
  // rules file this repo owns) whenever it detects an AI agent.
  agentRules: false,
  poweredByHeader: false,
  reactStrictMode: true,
  headers: async () => [{ source: "/:path*", headers: SECURITY_HEADERS }],
  experimental: {
    // Next buffers the body of every request src/proxy.ts runs for, up to
    // this size (10 MB by default), and hands on only the first part of a
    // larger one. Caddy refuses bodies over 256 KB in production; this keeps
    // the standalone server's buffer as small without Caddy. A cut-off body
    // is still over the 64 KB the API routes read (MAX_JSON_BODY_BYTES in
    // src/server/http/route.ts), so it is refused (413), never parsed.
    proxyClientMaxBodySize: 256 * 1024,
  },
};

// i18n without locale routing: src/i18n/request.ts reads the locale cookie.
const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

export default withNextIntl(nextConfig);
