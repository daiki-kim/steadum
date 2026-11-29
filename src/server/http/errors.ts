/**
 * The one error shape every `/api/v1` route returns:
 *
 *   { "error": { "code": "...", "message": "...", "fields"?: { "<field>": "..." } } }
 *
 * `code` is stable and machine-readable (the client branches on it); `message`
 * is a human-readable English summary for logs and developers, never a driver
 * or SQL message. `fields` maps a request field (dot path, e.g. `sets.0.reps`)
 * to what is wrong with it.
 */

export type FieldErrors = Record<string, string>;

export type ErrorBody = {
  error: {
    code: string;
    message: string;
    fields?: FieldErrors;
    /** Only on 409 `version_conflict`: the current representation of the resource. */
    current?: unknown;
  };
};

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields: FieldErrors | undefined;
  readonly current: unknown;

  constructor(status: number, code: string, message: string, extra: { fields?: FieldErrors; current?: unknown } = {}) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.fields = extra.fields;
    this.current = extra.current;
  }

  toBody(): ErrorBody {
    const error: ErrorBody["error"] = { code: this.code, message: this.message };
    if (this.fields) error.fields = this.fields;
    if (this.current !== undefined) error.current = this.current;
    return { error };
  }
}

/** 400: the request itself is unreadable (bad JSON, bad header). */
export function badRequest(code: string, message: string): HttpError {
  return new HttpError(400, code, message);
}

/** 401: no authenticated user. */
export function unauthenticated(): HttpError {
  return new HttpError(401, "unauthenticated", "Authentication required.");
}

/**
 * 404. Used for unknown IDs, malformed path IDs and other users' IDs alike, so
 * the response never reveals whether a resource exists (spec 4.2). Takes no
 * arguments on purpose: every 404 body is byte-for-byte the same.
 */
export function notFound(): HttpError {
  return new HttpError(404, "not_found", "Resource not found.");
}

/** 422 with per-field errors. */
export function validationFailed(fields: FieldErrors, message = "The request has invalid fields."): HttpError {
  return new HttpError(422, "validation_failed", message, { fields });
}

/** 409 for a stale `version`; `current` is the latest representation, so the client can rebase. */
export function versionConflict(current: unknown): HttpError {
  return new HttpError(409, "version_conflict", "The resource was changed by another request.", { current });
}

/** 500. The message is fixed: nothing from the underlying error reaches the client. */
export function internalError(): HttpError {
  return new HttpError(500, "internal_error", "Something went wrong. Please try again.");
}
