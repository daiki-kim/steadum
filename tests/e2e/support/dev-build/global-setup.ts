import { spawn } from "node:child_process";
import path from "node:path";

import { createTestDatabase } from "../../../support/test-database";
import { clearStaleDevOutput } from "./dev-output";
import { E2E_ALLOWED_EMAIL, E2E_GOOGLE_CLIENT_ID, E2E_RELEASE, E2E_SESSION_SECRET, freePort } from "../../global-setup";

const ROOT = path.resolve(import.meta.dirname, "../../../..");
const NEXT_BIN = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");

/**
 * Starts `next dev` (development build, React StrictMode) on a free port with a
 * database dedicated to this run, and exports the same variables as the
 * production global-setup (E2E_BASE_URL, E2E_DATABASE_URL), so the shared
 * fixtures and `signIn` work unchanged.
 *
 * `.next/dev` is emptied first (HARNESS-6, see dev-output.ts); the production
 * build in `.next` is kept, and a running `next dev` stops the run instead.
 */
export default async function globalSetup() {
  clearStaleDevOutput(ROOT);
  const database = await createTestDatabase();
  const port = await freePort();
  const baseUrl = `http://localhost:${port}`;
  const child = spawn(process.execPath, [NEXT_BIN, "dev", "--hostname", "localhost", "--port", String(port)], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: "development",
      DATABASE_URL: database.url,
      RELEASE: E2E_RELEASE,
      SESSION_SECRET: E2E_SESSION_SECRET,
      GOOGLE_CLIENT_ID: E2E_GOOGLE_CLIENT_ID,
      STEADUM_ALLOWED_EMAILS: E2E_ALLOWED_EMAIL,
      STEADUM_ADMIN_EMAIL: E2E_ALLOWED_EMAIL,
      // The development sign-in and re-authentication, as `make up` offers them (csp.dev-spec.ts).
      DEV_LOGIN: "1",
      NEXT_TELEMETRY_DISABLED: "1",
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  const stop = () =>
    new Promise<void>((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", () => resolve());
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5_000).unref();
    });

  try {
    const deadline = Date.now() + 180_000;
    for (;;) {
      if (child.exitCode !== null) throw new Error(`next dev exited early with code ${child.exitCode}`);
      if (Date.now() > deadline) throw new Error(`next dev at ${baseUrl} did not become live`);
      try {
        if ((await fetch(`${baseUrl}/api/v1/health/live`)).ok) break;
      } catch {
        // not listening yet
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  } catch (error) {
    await stop();
    await database.drop();
    throw error;
  }

  process.env.E2E_BASE_URL = baseUrl;
  // The development server's cookies have no `__Host-` prefix (tests/e2e/support/login.ts).
  process.env.E2E_SERVER_MODE = "development";
  process.env.E2E_DATABASE_NAME = database.name;
  process.env.E2E_DATABASE_URL = database.url;

  return async () => {
    await stop();
    await database.drop();
  };
}
