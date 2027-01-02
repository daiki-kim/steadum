import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";

import { createTestAppRole, createTestDatabase, type TestAppRole } from "../support/test-database";

/**
 * Starts the production build (the standalone server that the container
 * ships, `.next/standalone/server.js`) on free ports against a database
 * dedicated to this run, so concurrent `make e2e` in several worktrees never
 * share a port or a database.
 *
 * Two servers are started:
 * - E2E_BASE_URL: the app wired to the per-run database (the normal target).
 *   It connects as a DML-only app role, as production's steadum_app does
 *   (SEC-3), so every flow the suite covers is proven to need no more rights.
 *   Fixtures (E2E_DATABASE_URL) keep the superuser.
 * - E2E_DB_DOWN_BASE_URL: the same build pointed at a closed port, to observe
 *   the not-ready behaviour end to end.
 */

export const E2E_RELEASE = "e2e-release";
// REL-3: the release tag a tagged image carries (RELEASE_TAG, baked in by the Dockerfile).
export const E2E_RELEASE_TAG = "v9.8.7";
/** The app's SESSION_SECRET, shared with tests/e2e/support/login.ts to mint sessions. */
export const E2E_SESSION_SECRET = "e2e5e55105ec2e7a0123456789abcdef0123456789abcdef0123456789abcdef";
/** The allow-list of the E2E server; tests/e2e/support/login.ts signs users in with it. */
export const E2E_ALLOWED_EMAIL = "owner@steadum.invalid";
/** GIS is initialized with this client id; tests replace the GIS script itself. */
export const E2E_GOOGLE_CLIENT_ID = "e2e-client.apps.googleusercontent.com";
/** BETA-1: the policy pages' contact address, set on the main server only (the db-down server shows the pages without it). */
export const E2E_CONTACT_EMAIL = "contact@steadum.invalid";
/** POLICY-1: a date left in an old .env, set on the main server to show that the pages ignore it. */
export const E2E_STALE_POLICY_DATE = "2026-12-01";

const ROOT = path.resolve(import.meta.dirname, "../..");
const STANDALONE = path.join(ROOT, ".next", "standalone");
const SERVER_JS = path.join(STANDALONE, "server.js");
// Preloaded as in the container (deploy/container/entrypoint.sh).
const PEER_HOOK = path.join(ROOT, "deploy", "container", "peer-address.cjs");

/** Standalone output omits static assets; place them where server.js serves them, as the image does. */
function prepareStandalone(): void {
  if (!existsSync(SERVER_JS)) {
    throw new Error(`${SERVER_JS} not found; run \`npm run build\` first (make e2e does)`);
  }
  cpSync(path.join(ROOT, ".next", "static"), path.join(STANDALONE, ".next", "static"), { recursive: true });
  if (existsSync(path.join(ROOT, "public"))) {
    cpSync(path.join(ROOT, "public"), path.join(STANDALONE, "public"), { recursive: true });
  }
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("could not allocate a port"));
        return;
      }
      server.close(() => resolve(address.port));
    });
  });
}

async function waitForLive(baseUrl: string, child: ChildProcess, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`server exited early with code ${child.exitCode}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/v1/health/live`);
      if (res.ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`server at ${baseUrl} did not become live within ${timeoutMs}ms`);
}

async function startServer(env: Record<string, string>): Promise<{ baseUrl: string; stop: () => Promise<void> }> {
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["--require", PEER_HOOK, SERVER_JS], {
    cwd: STANDALONE,
    env: {
      ...process.env,
      NODE_ENV: "production",
      HOSTNAME: "127.0.0.1",
      PORT: String(port),
      SESSION_SECRET: E2E_SESSION_SECRET,
      GOOGLE_CLIENT_ID: E2E_GOOGLE_CLIENT_ID,
      STEADUM_ALLOWED_EMAILS: E2E_ALLOWED_EMAIL,
      STEADUM_ADMIN_EMAIL: E2E_ALLOWED_EMAIL,
      // Set on purpose: a production build must ignore it (dev routes 404, no dev button).
      DEV_LOGIN: "1",
      ...env,
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  await waitForLive(baseUrl, child);
  return {
    baseUrl,
    stop: () =>
      new Promise<void>((resolve) => {
        if (child.exitCode !== null) return resolve();
        child.once("exit", () => resolve());
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), 5_000).unref();
      }),
  };
}

export default async function globalSetup() {
  prepareStandalone();
  const database = await createTestDatabase();
  const stops: Array<() => Promise<void>> = [];
  let role: TestAppRole | undefined;
  const dropAll = async () => {
    await database.drop();
    await role?.drop();
  };
  try {
    role = await createTestAppRole(database.url);
    // UI_FIXTURES serves /ui-fixtures (src/app/ui-fixtures); the db-down server
    // runs without it, which is how the suite sees that route 404 by default.
    const app = await startServer({
      DATABASE_URL: role.url,
      RELEASE: E2E_RELEASE,
      RELEASE_TAG: E2E_RELEASE_TAG,
      UI_FIXTURES: "1",
      STEADUM_CONTACT_EMAIL: E2E_CONTACT_EMAIL,
      STEADUM_POLICY_DATE: E2E_STALE_POLICY_DATE,
      // The browsers' proxy, as Caddy is production's: a test may name its own client address in
      // X-Forwarded-For, so its refused sign-ins have a budget of their own (support/client-address.ts, FIX-31).
      STEADUM_TRUSTED_PROXY_IPS: "127.0.0.1",
    });
    stops.push(app.stop);
    const closedPort = await freePort();
    const dbDown = await startServer({
      DATABASE_URL: `postgres://steadum:x@127.0.0.1:${closedPort}/steadum`,
      RELEASE: E2E_RELEASE,
      RELEASE_TAG: E2E_RELEASE_TAG,
    });
    stops.push(dbDown.stop);

    process.env.E2E_BASE_URL = app.baseUrl;
    process.env.E2E_DB_DOWN_BASE_URL = dbDown.baseUrl;
    process.env.E2E_DATABASE_NAME = database.name;
    process.env.E2E_DATABASE_URL = database.url;
  } catch (error) {
    await Promise.all(stops.map((stop) => stop()));
    await dropAll();
    throw error;
  }

  return async () => {
    await Promise.all(stops.map((stop) => stop()));
    await dropAll();
  };
}
