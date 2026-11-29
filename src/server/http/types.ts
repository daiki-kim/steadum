import type { Database } from "@/server/db/client";

/** The transaction every handler runs in (`ctx.tx`). */
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * What a handler returns. Build it with `ok` / `created` / `noContent`, or
 * spell it out to add headers. A non-2xx result is sent as-is but its writes
 * are rolled back and it is never recorded for idempotent replay; prefer
 * `throw new HttpError(...)` for errors.
 */
export type RouteResult = {
  status: number;
  /** JSON-serializable. Omitted for 204. */
  body?: unknown;
  /**
   * Extra response headers. `Cache-Control` is always `no-store` and cannot be
   * overridden. On idempotent replay only `REPLAYED_HEADERS` are reproduced.
   * A list sends the header once per value (several `Set-Cookie`).
   */
  headers?: Record<string, string | readonly string[]>;
};

export function ok(body: unknown, headers?: RouteResult["headers"]): RouteResult {
  return { status: 200, body, headers };
}

export function created(body: unknown, headers?: RouteResult["headers"]): RouteResult {
  return { status: 201, body, headers };
}

export function noContent(): RouteResult {
  return { status: 204 };
}
