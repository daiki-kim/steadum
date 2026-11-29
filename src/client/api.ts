/**
 * The browser's client for `/api/v1` (src/server/http/README.md).
 *
 * Every response that is not 2xx is thrown as an `ApiError` classified by what
 * the screen has to do about it, so callers branch on `kind`, never on raw
 * status codes:
 *
 * | kind                    | status        | retryable | shown as                         |
 * | ----------------------- | ------------- | --------- | -------------------------------- |
 * | `network`               | 0 (no reply)  | yes       | field: unsent, input kept        |
 * | `server`                | 5xx           | yes       | field: unsent, input kept        |
 * | `unauthenticated`       | 401           | yes       | field: unsent until signed in    |
 * | `validation`            | 422           | no        | field error next to the input    |
 * | `idempotency_reused`    | 422 (key reused) | no     | page: the earlier input was saved|
 * | `version_conflict`      | 409           | no        | field: latest value vs mine      |
 * | `conflict`              | other 409     | no        | field error (or page if no field)|
 * | `forbidden`             | 403           | no        | page error                       |
 * | `not_found`             | 404           | no        | page error                       |
 * | `unsupported_media_type`| 415           | no        | page error                       |
 * | `bad_request`           | 400, other 4xx| no        | page error                       |
 *
 * `retryable` means resending the same request (with the same
 * `Idempotency-Key`) can succeed. The server's English `message` is kept as
 * `serverMessage` for logs only; screens show their own translated copy.
 */

export type ApiErrorKind =
  | "network"
  | "server"
  | "unauthenticated"
  | "validation"
  | "idempotency_reused"
  | "version_conflict"
  | "conflict"
  | "forbidden"
  | "not_found"
  | "unsupported_media_type"
  | "bad_request";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** The serializable part of an `ApiError` (what the mutation queue stores). */
export type ApiErrorInfo = {
  kind: ApiErrorKind;
  /** 0 when no response arrived. */
  status: number;
  /** The server's `error.code`, `network_error`, or `unknown` for a body that is not the API's error shape. */
  code: string;
  retryable: boolean;
  /** 422 / 409: request field (dot path) → English description. */
  fields?: Record<string, string>;
  /** 409 `version_conflict`: the latest representation of the resource. */
  current?: unknown;
};

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;
  readonly fields: Record<string, string> | undefined;
  readonly current: unknown;
  /** The server's English summary; for logs, never for display. */
  readonly serverMessage: string | undefined;

  constructor(info: ApiErrorInfo, serverMessage?: string) {
    super(`${info.kind} (${info.status} ${info.code})`);
    this.name = "ApiError";
    this.kind = info.kind;
    this.status = info.status;
    this.code = info.code;
    this.retryable = info.retryable;
    this.fields = info.fields;
    this.current = info.current;
    this.serverMessage = serverMessage;
  }

  toJSON(): ApiErrorInfo {
    const info: ApiErrorInfo = { kind: this.kind, status: this.status, code: this.code, retryable: this.retryable };
    if (this.fields) info.fields = this.fields;
    if (this.current !== undefined) info.current = this.current;
    return info;
  }
}

export type ApiRequest = {
  method: HttpMethod;
  /** Same-origin path, e.g. `/api/v1/body-records/<id>`. */
  path: string;
  /** JSON-serializable. Omitted: no body and no `Content-Type`. */
  body?: unknown;
  /** Required by every changing route (`idempotent: true`); reuse it for a resend. */
  idempotencyKey?: string;
  signal?: AbortSignal;
};

export type ApiResponse<T> = {
  status: number;
  /** Parsed JSON, or `undefined` for 204 / an empty body. */
  data: T;
  /** The server replayed the response recorded for this `Idempotency-Key`. */
  replayed: boolean;
};

/** A fresh `Idempotency-Key`: one per user intent, reused for every resend of it. */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

function kindOf(status: number, code: string): ApiErrorKind {
  if (status >= 500) return "server";
  switch (status) {
    case 401:
      return "unauthenticated";
    case 403:
      return "forbidden";
    case 404:
      return "not_found";
    case 409:
      return code === "version_conflict" ? "version_conflict" : "conflict";
    case 415:
      return "unsupported_media_type";
    case 422:
      // The key already recorded another body: the earlier request was applied.
      return code === "idempotency_key_reused" ? "idempotency_reused" : "validation";
    default:
      return "bad_request";
  }
}

const RETRYABLE: ReadonlySet<ApiErrorKind> = new Set(["network", "server", "unauthenticated"]);

type ErrorShape = { error?: { code?: unknown; message?: unknown; fields?: unknown; current?: unknown } };

function isStringRecord(value: unknown): value is Record<string, string> {
  return value !== null && typeof value === "object" && !Array.isArray(value) && Object.values(value).every((v) => typeof v === "string");
}

/** Builds the error for a non-2xx response from its status and (possibly non-JSON) body text. */
export function errorFromResponse(status: number, text: string): ApiError {
  let parsed: ErrorShape | undefined;
  try {
    parsed = JSON.parse(text) as ErrorShape;
  } catch {
    parsed = undefined;
  }
  const error = parsed && typeof parsed === "object" ? parsed.error : undefined;
  const code = typeof error?.code === "string" ? error.code : "unknown";
  const kind = kindOf(status, code);
  const info: ApiErrorInfo = { kind, status, code, retryable: RETRYABLE.has(kind) };
  if (isStringRecord(error?.fields)) info.fields = error.fields;
  if (kind === "version_conflict" && error?.current !== undefined) info.current = error.current;
  return new ApiError(info, typeof error?.message === "string" ? error.message : undefined);
}

/**
 * Sends one request. Resolves for 2xx; throws `ApiError` otherwise, including
 * `kind: "network"` when no response arrived (offline, connection reset).
 */
export async function apiFetch<T = unknown>(request: ApiRequest, fetchImpl: typeof fetch = fetch): Promise<ApiResponse<T>> {
  const headers = new Headers({ accept: "application/json" });
  if (request.body !== undefined) headers.set("content-type", "application/json");
  if (request.idempotencyKey !== undefined) headers.set("idempotency-key", request.idempotencyKey);

  let response: Response;
  try {
    response = await fetchImpl(request.path, {
      method: request.method,
      headers,
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
      credentials: "same-origin",
      cache: "no-store",
      signal: request.signal,
    });
  } catch {
    throw new ApiError({ kind: "network", status: 0, code: "network_error", retryable: true });
  }

  let text: string;
  try {
    text = await response.text();
  } catch {
    // The connection dropped while the body was streaming: as good as no reply.
    throw new ApiError({ kind: "network", status: 0, code: "network_error", retryable: true });
  }
  if (!response.ok) throw errorFromResponse(response.status, text);

  let data: unknown;
  if (text.trim() !== "") {
    try {
      data = JSON.parse(text) as unknown;
    } catch {
      throw new ApiError({ kind: "server", status: response.status, code: "invalid_response", retryable: true });
    }
  }
  return { status: response.status, data: data as T, replayed: response.headers.get("idempotent-replayed") === "true" };
}
