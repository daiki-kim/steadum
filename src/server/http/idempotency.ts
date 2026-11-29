import { createHash } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import { idempotencyRecords } from "@/server/db/schema";

import { badRequest, HttpError } from "./errors";
import type { RouteResult, Transaction } from "./types";

/**
 * `Idempotency-Key` replay (spec 13: a retry must not duplicate a record).
 *
 * Scope: (owner, `METHOD /path`, key). The path is the concrete request path,
 * so it carries the resource id of item routes (`POST /api/v1/sessions/<id>/sets`):
 * the same key on another route or another resource is a different request.
 *
 * The record is claimed and filled inside the route's transaction, so it
 * commits together with the effect or not at all. A concurrent request with
 * the same scope blocks on the primary key until the first commits, then
 * replays its response (under repeatable read / serializable that wait ends in
 * a serialization failure, which `defineRoute` retries). Only successful
 * responses are recorded: an error rolls the claim back, so the client can fix
 * the request and retry with the same key. The query string is part of the
 * request hash, so a different query with the same key is also 422.
 */

export const IDEMPOTENCY_TTL_HOURS = 24;

/**
 * Response headers reproduced on replay (lower-case). Everything else the
 * handler set is sent only once: notably `Set-Cookie`, which must never be
 * re-issued from a stored response.
 */
export const REPLAYED_HEADERS = ["content-type", "content-disposition", "location"] as const;

/** Expired records deleted after each idempotent request (bounded so the sweep stays cheap). */
const SWEEP_BATCH = 100;

/** What `response_body` holds: the body plus the replayable headers. */
type StoredResponse = { body?: unknown; headers?: Record<string, string> };

const KEY_PATTERN = /^[\x21-\x7e]{1,255}$/;

export type IdempotencyScope = { ownerId: string; routeKey: string; key: string };

/** Reads and checks the header. `null` header → 400 `idempotency_key_required`. */
export function readIdempotencyKey(request: Request): string {
  const key = request.headers.get("idempotency-key");
  if (key === null) {
    throw badRequest("idempotency_key_required", "This request needs an Idempotency-Key header.");
  }
  // Printable ASCII without spaces or commas (a comma means the header was sent twice).
  if (!KEY_PATTERN.test(key) || key.includes(",")) {
    throw badRequest("invalid_idempotency_key", "Idempotency-Key must be 1-255 printable ASCII characters.");
  }
  return key;
}

/** `POST /api/v1/widgets/<id>` — lower-cased so the same resource in another UUID case is the same scope. */
export function routeKeyOf(request: Request): string {
  return `${request.method.toUpperCase()} ${new URL(request.url).pathname.toLowerCase()}`;
}

/** Stable JSON: object keys sorted, so key order and whitespace do not change the hash. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function requestHash(payload: { query: unknown; body: unknown }): string {
  return createHash("sha256").update(canonical(payload)).digest("hex");
}

/** Status 0 marks a claim whose response is not written yet (only ever visible inside its own transaction). */
const PENDING = 0;

/**
 * Claims the scope in `tx`. Returns `"claimed"` when this request should run,
 * or the recorded result to replay.
 */
export async function claimIdempotency(
  tx: Transaction,
  scope: IdempotencyScope,
  hash: string,
): Promise<"claimed" | RouteResult> {
  const expiresAt = sql`now() + make_interval(hours => ${IDEMPOTENCY_TTL_HOURS})`;
  const claimed = await tx
    .insert(idempotencyRecords)
    .values({
      ownerId: scope.ownerId,
      routeKey: scope.routeKey,
      idempotencyKey: scope.key,
      requestHash: hash,
      responseStatus: PENDING,
      responseBody: {},
      expiresAt,
    })
    .onConflictDoUpdate({
      target: [idempotencyRecords.ownerId, idempotencyRecords.routeKey, idempotencyRecords.idempotencyKey],
      // An expired record is taken over as if it did not exist.
      set: { requestHash: hash, responseStatus: PENDING, responseBody: {}, createdAt: sql`now()`, expiresAt },
      setWhere: sql`${idempotencyRecords.expiresAt} <= now()`,
    })
    .returning({ ownerId: idempotencyRecords.ownerId });
  if (claimed.length > 0) return "claimed";

  const [existing] = await tx
    .select()
    .from(idempotencyRecords)
    .where(
      and(
        eq(idempotencyRecords.ownerId, scope.ownerId),
        eq(idempotencyRecords.routeKey, scope.routeKey),
        eq(idempotencyRecords.idempotencyKey, scope.key),
      ),
    );
  if (!existing || existing.responseStatus === PENDING) {
    // Not reachable with READ COMMITTED (the conflicting row is committed by now); fail closed.
    throw new Error("idempotency record vanished or is pending");
  }
  if (existing.requestHash !== hash) {
    throw new HttpError(422, "idempotency_key_reused", "This Idempotency-Key was already used for a different request.");
  }
  const stored = existing.responseBody as StoredResponse;
  return { status: existing.responseStatus, body: stored.body, headers: stored.headers };
}

export async function recordIdempotency(tx: Transaction, scope: IdempotencyScope, result: RouteResult): Promise<void> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(result.headers ?? {})) {
    const lower = name.toLowerCase();
    if (typeof value === "string" && (REPLAYED_HEADERS as readonly string[]).includes(lower)) headers[lower] = value;
  }
  // Round-trip through JSON so what is stored is exactly what is sent (and an
  // unserializable body fails here, rolling back the effect with it).
  const stored: StoredResponse = {};
  if (result.body !== undefined) stored.body = JSON.parse(JSON.stringify(result.body)) as unknown;
  if (Object.keys(headers).length > 0) stored.headers = headers;
  await tx
    .update(idempotencyRecords)
    .set({ responseStatus: result.status, responseBody: stored })
    .where(
      and(
        eq(idempotencyRecords.ownerId, scope.ownerId),
        eq(idempotencyRecords.routeKey, scope.routeKey),
        eq(idempotencyRecords.idempotencyKey, scope.key),
      ),
    );
}

/**
 * Deletes up to `SWEEP_BATCH` expired records of any owner. Runs after an
 * idempotent request commits, outside its transaction; rows another sweep is
 * deleting are skipped, so concurrent sweeps never wait on each other.
 */
export async function sweepExpiredIdempotency(db: Database): Promise<void> {
  await db.execute(sql`
    DELETE FROM ${idempotencyRecords}
    WHERE (owner_id, route_key, idempotency_key) IN (
      SELECT owner_id, route_key, idempotency_key FROM ${idempotencyRecords}
      WHERE expires_at <= now()
      ORDER BY expires_at
      LIMIT ${SWEEP_BATCH}
      FOR UPDATE SKIP LOCKED
    )
  `);
}
