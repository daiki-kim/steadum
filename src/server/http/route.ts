import "server-only";

import type { z } from "zod";

import { getDb } from "@/server/db/client";

import { postgresError, translateConstraintError, type ConstraintMap } from "./constraints";
import { badRequest, HttpError, internalError, notFound, unauthenticated, validationFailed, type FieldErrors } from "./errors";
import {
  claimIdempotency,
  readIdempotencyKey,
  recordIdempotency,
  requestHash,
  routeKeyOf,
  sweepExpiredIdempotency,
  type IdempotencyScope,
} from "./idempotency";
import { safeError } from "./safe-error";
import type { RouteResult, Transaction } from "./types";

/**
 * The authenticated user. `session` is the login session that signed the
 * request in, when the resolver has one (`sessionAuth`); its `email` is the
 * address that session signed in with, the only stored copy (SEC-7).
 */
export type AuthUser = { id: string; session?: { id: string; email: string } };

/**
 * Resolves the signed-in user from the request, or `null` (→ 401). B-004
 * provides the session-cookie resolver; tests pass their own. A resolver may
 * also throw an `HttpError` (e.g. 403 `csrf_failed`), which is sent as-is.
 */
export type AuthResolver = (request: Request) => Promise<AuthUser | null>;

/** Isolation level of the handler's transaction. Default: read committed. */
export type Isolation = "read committed" | "repeatable read" | "serializable";

type Schema = z.ZodType | undefined;
type Out<S extends Schema> = S extends z.ZodType ? z.output<S> : undefined;

export type RouteContext<A, P extends Schema, Q extends Schema, B extends Schema> = {
  request: Request;
  user: A extends "public" ? null : AuthUser;
  params: Out<P>;
  query: Out<Q>;
  body: Out<B>;
  /** Everything the handler writes commits or rolls back together (with the idempotency record). */
  tx: Transaction;
};

export type RouteOptions<A extends AuthResolver | "public", P extends Schema, Q extends Schema, B extends Schema> = {
  /** A resolver for signed-in routes, or `"public"` (no user). Required so no route is public by accident. */
  auth: A;
  /** Path params. A param that fails validation is a 404 (an id that cannot exist), not a 422. */
  params?: P;
  /** Query string, as an object of strings (repeated keys become arrays). Use `queryInt` for numbers. */
  query?: Q;
  /** JSON body. A non-empty body must be sent as `application/json` (else 415). */
  body?: B;
  /** Requires `Idempotency-Key` and replays the first successful response. Signed-in routes only. */
  idempotent?: boolean;
  /**
   * Transaction isolation. Use `"repeatable read"` when the handler must read
   * several tables as one snapshot (e.g. the export). Serialization failures
   * are retried, so the handler must have no effects outside `tx`.
   */
  isolation?: Isolation;
  /** Constraint name → field / code, for violations the handler lets the database catch. */
  constraints?: ConstraintMap;
  handler: (ctx: RouteContext<A, P, Q, B>) => Promise<RouteResult>;
};

/** The shape Next.js calls a route handler with. */
export type NextRouteHandler = (
  request: Request,
  context: { params: Promise<Record<string, string | string[] | undefined>> },
) => Promise<Response>;

/** Attempts for a transaction that ends in a serialization failure / deadlock. */
const MAX_ATTEMPTS = 3;
const RETRYABLE = new Set(["40001", "40P01"]);

function respond(result: RouteResult, extraHeaders: Record<string, string> = {}): Response {
  const headers = new Headers();
  for (const [name, value] of Object.entries(result.headers ?? {})) {
    for (const one of typeof value === "string" ? [value] : value) headers.append(name, one);
  }
  for (const [name, value] of Object.entries(extraHeaders)) headers.set(name, value);
  headers.set("Cache-Control", "no-store");
  if (result.status === 204 || result.body === undefined) return new Response(null, { status: result.status, headers });
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  return new Response(JSON.stringify(result.body), { status: result.status, headers });
}

function fieldErrors(error: z.ZodError): FieldErrors {
  const fields: FieldErrors = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? issue.path.map(String).join(".") : "_root";
    fields[key] ??= issue.message;
  }
  return fields;
}

function parse<S extends Schema>(schema: S, input: unknown): Out<S> {
  if (!schema) return undefined as Out<S>;
  const result = schema.safeParse(input);
  if (!result.success) throw validationFailed(fieldErrors(result.error));
  return result.data as Out<S>;
}

/** A path param that cannot be valid names no resource: same 404 as an unknown id (spec 4.2). */
function parsePathParams<S extends Schema>(schema: S, input: unknown): Out<S> {
  try {
    return parse(schema, input);
  } catch (error) {
    if (error instanceof HttpError) throw notFound();
    throw error;
  }
}

function queryObject(request: Request): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {};
  for (const [key, value] of new URL(request.url).searchParams) {
    const prior = query[key];
    query[key] = prior === undefined ? value : Array.isArray(prior) ? [...prior, value] : [prior, value];
  }
  return query;
}

function isJsonMediaType(contentType: string | null): boolean {
  const type = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
  return type === "application/json" || /^application\/[a-z0-9.+-]+\+json$/.test(type);
}

/** The largest JSON body a route reads (SEC-6). Caddy refuses anything over 256 KB before it reaches the app. */
export const MAX_JSON_BODY_BYTES = 64 * 1024;

const tooLarge = () => new HttpError(413, "payload_too_large", "The request body is too large.");

/**
 * The body as text, at most `MAX_JSON_BODY_BYTES`: a declared `Content-Length`
 * over it is refused before reading, and the stream is cut off (413) as soon
 * as it passes the limit, so a client cannot make the server buffer more.
 */
async function readCappedText(request: Request): Promise<string> {
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > MAX_JSON_BODY_BYTES) throw tooLarge();
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_JSON_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/**
 * Reads the JSON body. Requiring `application/json` for a non-empty body also
 * shuts out cross-site form posts (text/plain, urlencoded, multipart), which a
 * browser sends without a CORS preflight.
 */
async function readJson(request: Request): Promise<unknown> {
  const text = await readCappedText(request);
  if (text.trim() === "") return undefined;
  if (!isJsonMediaType(request.headers.get("content-type"))) {
    throw new HttpError(415, "unsupported_media_type", "The request body must be sent as application/json.");
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw badRequest("invalid_json", "The request body is not valid JSON.");
  }
}

/** Carries a non-2xx result out of the transaction so its writes roll back. */
class RollbackWith {
  constructor(readonly result: RouteResult) {}
}

const isSuccess = (status: number) => status >= 200 && status < 300;

/**
 * Wraps a handler into a Next.js route handler. See `src/server/http/README.md`.
 *
 * Order: auth (401) → path params (404) → Idempotency-Key header (400) →
 * body size (413) / media type (415) / JSON (400) → query/body (422) →
 * transaction { idempotency claim → handler → record } (retried on
 * serialization failure) → sweep of expired idempotency records.
 * Errors: `HttpError` as-is, constraint violations → 409/422, anything else →
 * 500 `internal_error` (logged server-side, never echoed).
 */
export function defineRoute<
  A extends AuthResolver | "public",
  P extends Schema = undefined,
  Q extends Schema = undefined,
  B extends Schema = undefined,
>(options: RouteOptions<A, P, Q, B>): NextRouteHandler {
  if (options.idempotent && options.auth === "public") {
    throw new Error("defineRoute: idempotent routes must be signed-in (the key is scoped by owner)");
  }

  return async (request, context) => {
    try {
      const user = options.auth === "public" ? null : await options.auth(request);
      if (options.auth !== "public" && !user) throw unauthenticated();

      const params = parsePathParams(options.params, await context.params);

      const key = options.idempotent ? readIdempotencyKey(request) : undefined;
      const rawQuery = queryObject(request);
      const rawBody = options.body ? await readJson(request) : undefined;
      const query = parse(options.query, rawQuery);
      const body = parse(options.body, rawBody);

      const scope: IdempotencyScope | undefined =
        key && user ? { ownerId: user.id, routeKey: routeKeyOf(request), key } : undefined;
      const hash = scope ? requestHash({ query: rawQuery, body: rawBody }) : "";

      const run = () =>
        getDb().transaction(
          async (tx) => {
            if (scope) {
              const claim = await claimIdempotency(tx, scope, hash);
              if (claim !== "claimed") return { result: claim, replayed: true };
            }
            const ctx = { request, user, params, query, body, tx } as RouteContext<A, P, Q, B>;
            const result = await options.handler(ctx);
            if (!isSuccess(result.status)) throw new RollbackWith(result);
            if (scope) await recordIdempotency(tx, scope, result);
            return { result, replayed: false };
          },
          { isolationLevel: options.isolation ?? "read committed" },
        );

      let outcome: Awaited<ReturnType<typeof run>> | undefined;
      for (let attempt = 1; outcome === undefined; attempt += 1) {
        try {
          outcome = await run();
        } catch (error) {
          const code = postgresError(error)?.code;
          if (attempt >= MAX_ATTEMPTS || !code || !RETRYABLE.has(code)) throw error;
        }
      }

      if (scope) {
        await sweepExpiredIdempotency(getDb()).catch((error: unknown) => {
          console.error("[api] idempotency sweep failed", safeError(error));
        });
      }
      return respond(outcome.result, outcome.replayed ? { "Idempotent-Replayed": "true" } : {});
    } catch (error) {
      if (error instanceof RollbackWith) return respond(error.result);
      if (error instanceof HttpError) return respond({ status: error.status, body: error.toBody() });
      const translated = translateConstraintError(error, options.constraints);
      if (translated) return respond({ status: translated.status, body: translated.toBody() });
      // Never the error itself: a Drizzle error's message carries the statement's bound values.
      console.error("[api] unhandled error", request.method, new URL(request.url).pathname, safeError(error));
      const internal = internalError();
      return respond({ status: internal.status, body: internal.toBody() });
    }
  };
}
