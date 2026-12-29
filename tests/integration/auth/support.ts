import { eq } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import { authSessions, profiles, users } from "@/server/db/schema";

import { getTestDb } from "../../support/db";

export const ORIGIN = "http://steadum.test";
export const HOST = "steadum.test";

type Handler = (request: Request, context: { params: Promise<Record<string, string | string[]>> }) => Promise<Response>;

export type AuthCallOptions = {
  method?: string;
  body?: unknown;
  /** Session token sent as the session cookie. */
  session?: string;
  /** More cookies to send (name → value), e.g. the login cookie. */
  cookies?: Record<string, string>;
  /** `false` sends no Origin; a string overrides it. Default: same origin. */
  origin?: string | false;
  headers?: Record<string, string>;
  /** Route params, as Next.js passes them (`[id]` → `{ id }`). */
  params?: Record<string, string | string[]>;
};

export async function callAuth(handler: Handler, path: string, options: AuthCallOptions = {}) {
  const method = options.method ?? "POST";
  const headers = new Headers(options.headers);
  headers.set("host", HOST);
  if (options.origin !== false) headers.set("origin", options.origin ?? ORIGIN);
  const cookies = ["steadum_locale=ja"];
  if (options.session) cookies.push(`steadum_session=${options.session}`);
  for (const [name, value] of Object.entries(options.cookies ?? {})) cookies.push(`${name}=${value}`);
  if (options.session || options.cookies) headers.set("cookie", cookies.join("; "));
  let body: string | undefined;
  if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers.set("content-type", "application/json");
  }
  const response = await handler(new Request(`${ORIGIN}${path}`, { method, headers, body }), {
    params: Promise.resolve(options.params ?? {}),
  });
  const text = await response.text();
  return {
    status: response.status,
    headers: response.headers,
    text,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read whichever shape they expect
    json: text ? (JSON.parse(text) as Record<string, any>) : undefined,
  };
}

/** The session token from a Set-Cookie header, or undefined. */
export function sessionTokenFrom(headers: Headers): string | undefined {
  const cookie = headers.getSetCookie().find((value) => value.startsWith("steadum_session="));
  const token = cookie?.split(";")[0]?.split("=")[1];
  return token ? token : undefined;
}

// Each reader takes the database to read (default: the run's shared one), so a
// file on a dedicatedDatabase passes its own.

export async function userBySub(sub: string, db: Database = getTestDb()) {
  const [row] = await db.select().from(users).where(eq(users.googleSub, sub));
  return row;
}

export async function sessionsOf(userId: string, db: Database = getTestDb()) {
  return db.select().from(authSessions).where(eq(authSessions.ownerId, userId));
}

export async function profileOf(userId: string, db: Database = getTestDb()) {
  const [row] = await db.select().from(profiles).where(eq(profiles.ownerId, userId));
  return row;
}
