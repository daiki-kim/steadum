import { ApiError, apiFetch, newIdempotencyKey, type ApiErrorInfo, type ApiResponse } from "./api";

/**
 * The app-wide queue of changes that have not been acknowledged by the server
 * (spec 2.2, 5.2, 13). One instance lives in `MutationQueueProvider`, mounted
 * by the `(app)` layout, so it outlives navigation between screens; every
 * change is also written to `sessionStorage`, so it outlives a reload.
 *
 * A job is a complete, serializable HTTP request plus the input that produced
 * it (`draft`), so a restored job can be resent and shown without the screen
 * that created it. Rules:
 *
 * - **Never lose input.** A job leaves the queue only when the server
 *   acknowledged it (2xx), when a newer edit of the same slot replaces it
 *   while it is known not to have been applied, or when the user discards it.
 * - **Never duplicate.** A job keeps its `Idempotency-Key` for every resend.
 *   A job whose outcome is unknown (network failure) is never replaced by a
 *   different request: the newer edit waits behind it, so if the first one did
 *   reach the server, the resend is replayed rather than applied twice.
 * - **In order.** Jobs are sent one at a time, oldest first. A network or
 *   server failure stops the run and marks every job after it unsent; a
 *   refusal (422, 409, 404, ...) only stops that job.
 * - **No overtaking.** A job is never sent while an earlier job of the same
 *   slot, or an earlier change of the same resource (any slot), is unsent
 *   (`failed`): it waits behind it as `failed` with that job's reason, and
 *   goes out on its own once that job is acknowledged, discarded or refused.
 *   Retrying it retries what it waits for first (all the way down the chain);
 *   if that cannot go yet (past the key lifetime, unconfirmed), it keeps
 *   waiting and counts as stale too. A delete never overtakes the correction
 *   made before it (FIX-5). Creates do not wait for each other (they do not
 *   build on one another).
 * - **A retry is not lost.** When the browser comes back online while a
 *   request sent offline is still failing, that failure does not undo the
 *   retry: the job and everything after it are resent.
 * - **Versions chain per resource.** When a job succeeds and its response has
 *   a numeric `version`, every unsent job for the same resource (`path`) whose
 *   body carried the same `version` is moved to the new one, and so is any
 *   later request built on it (`versionField`, src/server/http). Only one
 *   request can win a version, so a moved job that had been attempted was not
 *   applied and gets a new key.
 * - **A create whose outcome is unknown is edited, not repeated.** A changed
 *   POST of a slot whose POST *failed* (outcome unknown) is sent under that
 *   POST's key: if the first never arrived, one record is created with the new
 *   input; if it did, the server answers 422 `idempotency_key_reused` and the
 *   job reports that the earlier input was saved (`rejected`, kind
 *   `idempotency_reused`). A POST made while the previous one is still in
 *   flight is a second create, whatever the first one's outcome.
 * - **Keys expire.** The server forgets a key after 24 hours. A job first
 *   sent more than `STALE_AFTER_MS` ago is never resent on its own, not even
 *   by a new edit of its slot (which only updates the job's input); the user
 *   has to confirm (`retry(slot, { confirmedStale: true })`).
 *
 * A *slot* names one thing being saved (a field, a record, an action), e.g.
 * `profile.heightCm` or `body-record:<id>`. Screens choose the names.
 */

export type MutationMethod = "POST" | "PUT" | "PATCH" | "DELETE";

export type MutationRequest = { method: MutationMethod; path: string; body?: unknown };

/**
 * - `queued`: not attempted yet (or waiting for the job ahead of it)
 * - `sending`: a request is in flight
 * - `failed`: no usable reply (network / 5xx / 401); outcome unknown, resend with the same key
 * - `invalid`: 422, or a 409 that names fields; the server applied nothing
 * - `conflict`: 409 `version_conflict`; `error.current` is the latest value
 * - `rejected`: refused for a reason the user cannot fix in the field (403, 404, 400, 415)
 */
export type JobStatus = "queued" | "sending" | "failed" | "invalid" | "conflict" | "rejected";

export type QueueJob = {
  id: string;
  slot: string;
  request: MutationRequest;
  idempotencyKey: string;
  status: JobStatus;
  /** Requests sent so far. The second and later are retries. */
  attempts: number;
  /** The user's input, shown again after navigation or reload. JSON-serializable. */
  draft?: unknown;
  /** Already-translated name of what is being saved, for the app-wide unsent list. */
  label?: string;
  /** The screen that made the change, for the unsent list to link back to. */
  href?: string;
  /** When the first request went out (epoch ms). */
  firstSentAt?: number;
  /** TanStack Query keys to invalidate once the job is acknowledged. */
  invalidates?: unknown[][];
  /**
   * Error codes of a refusal the screen that made the job settles with its own
   * question (e.g. `active_session_exists`: resume or discard the session in
   * progress). A job refused with one of them is waiting for that answer, not
   * an unsent change: see `countsAsUnsent` (QA-6).
   */
  prompted?: readonly string[];
  error?: ApiErrorInfo;
  createdAt: number;
};

export type QueueSender = (job: QueueJob) => Promise<ApiResponse<unknown>>;

export type QueueStorage = { read: () => QueueJob[]; write: (jobs: QueueJob[]) => void };

export type SavedEntry = { draft: unknown; data: unknown; at: number };

export type QueueSnapshot = {
  jobs: readonly QueueJob[];
  saved: Readonly<Record<string, SavedEntry>>;
};

export type EnqueueOptions = Pick<QueueJob, "draft" | "label" | "invalidates" | "href" | "prompted">;

/**
 * Whether the job is a change the user would lose or should be told about
 * (the app-wide unsent notice, the sign-out confirmation, `beforeunload`).
 * A refusal the screen asks about itself (`prompted`) is not: the server took
 * nothing, and the screen's question is how it is settled (QA-6).
 */
export function countsAsUnsent(job: QueueJob): boolean {
  return !(job.status === "rejected" && job.error !== undefined && job.prompted?.includes(job.error.code) === true);
}

type SuccessListener = (job: QueueJob, data: unknown) => void;
type StaleListener = (job: QueueJob) => void;

/** Server-side idempotency records live 24 hours (src/server/http); stop resending on our own well before. */
export const STALE_AFTER_MS = 20 * 60 * 60 * 1000;

/** A job sent long enough ago that the server may have forgotten its key: resending could create a duplicate. */
export function isStale(job: QueueJob, now: number = Date.now()): boolean {
  return job.attempts > 0 && job.firstSentAt !== undefined && now - job.firstSentAt > STALE_AFTER_MS;
}

export type RetryOptions = {
  /** The user confirmed resending jobs that may be past the server's key lifetime. */
  confirmedStale?: boolean;
};

type InternalJob = QueueJob & {
  discarded?: boolean;
  /** `retry()` was asked for while this job was in flight: a network failure of that attempt resends it. */
  retryRequested?: boolean;
  /**
   * Unsent only because an earlier job it must not overtake is unsent: sent on its own once
   * that job settles. In memory only (a restored queue is retried as a whole anyway).
   */
  waiting?: boolean;
};

/** Whether `later` must not be sent before `earlier` (same slot, or a change of the same existing resource). */
function mustFollow(earlier: QueueJob, later: QueueJob | { slot: string; request: MutationRequest }): boolean {
  if (earlier.slot === later.slot) return true;
  return later.request.method !== "POST" && resourceOf(earlier.request) === resourceOf(later.request);
}

/** Sends a job through `apiFetch` with its own `Idempotency-Key`. */
export const sendWithApi: QueueSender = (job) => apiFetch({ ...job.request, idempotencyKey: job.idempotencyKey });

const SETTLED_REFUSALS: ReadonlySet<JobStatus> = new Set(["invalid", "conflict", "rejected"]);

function sameRequest(a: MutationRequest, b: MutationRequest): boolean {
  return a.method === b.method && a.path === b.path && JSON.stringify(a.body) === JSON.stringify(b.body);
}

const resourceOf = (request: MutationRequest) => request.path.toLowerCase();

function statusFor(error: ApiErrorInfo): JobStatus {
  if (error.retryable) return "failed";
  if (error.kind === "version_conflict") return "conflict";
  if (error.kind === "validation") return "invalid";
  if (error.kind === "conflict" && error.fields) return "invalid";
  return "rejected";
}

function errorInfo(error: unknown): ApiErrorInfo {
  if (error instanceof ApiError) return error.toJSON();
  // A bug in the sender, not an answer from the server: keep the input and allow a resend.
  return { kind: "network", status: 0, code: "client_error", retryable: true };
}

function versionOf(value: unknown): number | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const version = (value as { version?: unknown }).version;
  return typeof version === "number" ? version : undefined;
}

function withVersion(request: MutationRequest, version: number): MutationRequest {
  return { ...request, body: { ...(request.body as Record<string, unknown>), version } };
}

const UNKNOWN_OUTCOME: ApiErrorInfo = { kind: "network", status: 0, code: "network_error", retryable: true };

function isReplayable(job: unknown): job is QueueJob {
  if (job === null || typeof job !== "object") return false;
  const j = job as Partial<QueueJob>;
  return (
    typeof j.id === "string" &&
    typeof j.slot === "string" &&
    typeof j.idempotencyKey === "string" &&
    typeof j.attempts === "number" &&
    typeof j.request === "object" &&
    j.request !== null &&
    typeof j.request.path === "string" &&
    typeof j.request.method === "string" &&
    // Read by the unsent notice and beforeunload: a stored value of another shape would throw there (QA-6).
    (j.prompted === undefined || (Array.isArray(j.prompted) && j.prompted.every((code) => typeof code === "string")))
  );
}

export class MutationQueue {
  #send: QueueSender;
  #storage: QueueStorage;
  #createKey: () => string;
  #jobs: InternalJob[] = [];
  #saved: Record<string, SavedEntry> = {};
  /** Per resource path: version an acknowledged request carried → version its response returned. */
  #versions: Record<string, Record<number, number>> = {};
  #now: () => number;
  #staleListeners = new Set<StaleListener>();
  #snapshot: QueueSnapshot = { jobs: [], saved: {} };
  #listeners = new Set<() => void>();
  #successListeners = new Set<SuccessListener>();
  #flushing = false;
  #again = false;
  #nextId = 0;

  constructor({
    send = sendWithApi,
    storage,
    createKey = newIdempotencyKey,
    now = Date.now,
  }: {
    send?: QueueSender;
    storage: QueueStorage;
    createKey?: () => string;
    now?: () => number;
  }) {
    this.#now = now;
    this.#send = send;
    this.#storage = storage;
    this.#createKey = createKey;
  }

  /**
   * Loads what a previous page left in storage. Called after hydration (not in
   * the constructor) so the server-rendered markup and the first client render
   * agree. A job that was in flight when the page went away has an unknown
   * outcome, so it comes back as unsent and is resent with its key.
   */
  restore(): void {
    const stored = this.#storage.read().filter(isReplayable);
    const known = new Set(this.#jobs.map((job) => job.id));
    const restored = stored
      .filter((job) => !known.has(job.id))
      .map((job) => (job.status === "sending" || job.status === "queued" ? { ...job, status: "failed" as const, error: job.error ?? UNKNOWN_OUTCOME } : job));
    if (restored.length === 0) return;
    this.#jobs = [...restored, ...this.#jobs];
    this.#changed();
  }

  /** The jobs still to be acknowledged, oldest first (a discarded request in flight is not one). */
  jobs(): QueueJob[] {
    return this.#jobs
      .filter((job) => !job.discarded)
      .map((job) => {
        const copy: InternalJob = structuredClone(job);
        delete copy.discarded;
        delete copy.retryRequested;
        delete copy.waiting;
        return copy;
      });
  }

  /** The last acknowledged save of a slot in this page's lifetime. */
  saved(slot: string): SavedEntry | undefined {
    return this.#saved[slot];
  }

  /**
   * `isStale` on this queue's clock. A job waiting behind a stale one is stale too: it
   * cannot go before that one is confirmed, and confirming it (`retry(slot, { confirmedStale: true })`) sends both.
   */
  isStale(job: QueueJob): boolean {
    if (isStale(job, this.#now())) return true;
    const index = this.#jobs.findIndex((candidate) => candidate.id === job.id);
    const internal = this.#jobs[index];
    if (!internal?.waiting) return false;
    const blocker = this.#blockerOf(internal, index);
    return blocker !== undefined && this.isStale(blocker);
  }

  /** Stable between changes (for `useSyncExternalStore`). */
  snapshot(): QueueSnapshot {
    return this.#snapshot;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Called when the server holds newer data than the job assumed (version conflict, key already used). */
  onStale(listener: StaleListener): () => void {
    this.#staleListeners.add(listener);
    return () => this.#staleListeners.delete(listener);
  }

  onSuccess(listener: SuccessListener): () => void {
    this.#successListeners.add(listener);
    return () => this.#successListeners.delete(listener);
  }

  /** Queues a change for `slot` and starts sending. */
  enqueue(slot: string, request: MutationRequest, options: EnqueueOptions = {}): void {
    // The screen may still hold the version it read before the resource's last
    // save: build on the version that save returned instead of conflicting with ourselves.
    const latest = this.#latestVersion(resourceOf(request), versionOf(request.body));
    if (latest !== undefined && latest !== versionOf(request.body)) request = withVersion(request, latest);
    const ofSlot = this.#jobs.filter((job) => job.slot === slot && !job.discarded);
    const last = ofSlot.at(-1);

    if (last && last.status === "failed") {
      // Past the key lifetime: keep the new input on that job, but send nothing
      // until the user confirms (`retry(slot, { confirmedStale: true })`).
      if (this.isStale(last)) {
        this.#update(last.id, { ...options, request });
        this.#changed();
        return;
      }
      // Same input again after a failure: that is a retry, under the same key.
      // A create whose outcome is unknown: send the new input under its key, never as a second create.
      const sameCreate = last.request.method === "POST" && request.method === "POST" && resourceOf(last.request) === resourceOf(request);
      if (sameRequest(last.request, request) || sameCreate) {
        this.#update(last.id, { ...options, request, status: "queued" });
        this.#changed();
        void this.flush();
        return;
      }
    }

    // Jobs the server has refused (rolled back) or never seen (queued, or waiting, unsent) can be replaced outright.
    const replaceable = (job: InternalJob) =>
      !job.discarded && (SETTLED_REFUSALS.has(job.status) || ((job.status === "queued" || job.waiting === true) && job.attempts === 0));
    this.#jobs = this.#jobs.filter((job) => job.slot !== slot || !replaceable(job));
    // Behind an unsent job of the slot or of the same resource, the new one waits until that one settles.
    const blocker = this.#blockerOf({ slot, request });

    const job: InternalJob = {
      id: `${this.#now().toString(36)}-${(this.#nextId++).toString(36)}`,
      slot,
      request: structuredClone(request),
      idempotencyKey: this.#createKey(),
      status: "queued",
      attempts: 0,
      createdAt: this.#now(),
      ...structuredClone(options),
    };
    if (blocker) this.#hold(job, blocker);
    this.#jobs.push(job);
    this.#changed();
    if (!blocker) void this.flush();
  }

  /**
   * Resends the unsent jobs (of one slot, or all) with their own keys. Jobs
   * past the key lifetime (`isStale`) are left alone unless the user confirmed.
   */
  retry(slot?: string, options: RetryOptions = {}): void {
    let any = false;
    const now = this.#now();
    // A slot's retry also resends what its jobs wait for (and what that waits for), which goes first.
    const asked = new Set<InternalJob>();
    for (let i = this.#jobs.length - 1; i >= 0; i -= 1) {
      const job = this.#jobs[i]!;
      if (job.discarded) continue;
      if (slot === undefined || job.slot === slot || [...asked].some((later) => mustFollow(job, later))) asked.add(job);
    }
    for (const job of this.#jobs) {
      if (job.discarded || !asked.has(job)) continue;
      if (job.status === "sending") {
        job.retryRequested = true;
        continue;
      }
      if (job.status !== "failed") continue;
      if (isStale(job, now)) {
        if (!options.confirmedStale) continue;
        // Confirmed: the server no longer knows the old key, so this is a new first send.
        delete job.firstSentAt;
      }
      // Still behind a job that stays unsent (stale, unconfirmed)? `flush` keeps it waiting.
      job.status = "queued";
      delete job.waiting;
      any = true;
    }
    if (!any) return;
    this.#changed();
    void this.flush();
  }

  /** Resends a conflicted change on top of the latest version, as a new request. */
  keepMine(slot: string): void {
    const job = this.#jobs.find((candidate) => candidate.slot === slot && candidate.status === "conflict");
    const version = versionOf(job?.error?.current);
    if (!job || version === undefined) return;
    job.request = withVersion(job.request, version);
    job.idempotencyKey = this.#createKey();
    delete job.firstSentAt;
    job.status = "queued";
    delete job.error;
    this.#changed();
    void this.flush();
  }

  /**
   * Forgets the slot's unsent changes (the user chose to throw them away). A
   * request already in flight cannot be recalled: it is hidden and dropped
   * whatever its outcome, so a failure does not bring it back.
   */
  discard(slot: string): void {
    this.#forget((job) => job.slot === slot);
  }

  /** Forgets every unsent change (explicit sign-out or withdrawal, after the user confirmed). */
  clear(): void {
    this.#forget(() => true);
  }

  #forget(matches: (job: InternalJob) => boolean): void {
    let changed = false;
    this.#jobs = this.#jobs.filter((job) => {
      if (job.discarded || !matches(job)) return true;
      changed = true;
      if (job.status !== "sending") return false;
      job.discarded = true;
      return true;
    });
    this.#settled({ changed });
  }

  /** The last earlier job (before `before`) that `job` must not overtake and that is unsent. */
  #blockerOf(job: { slot: string; request: MutationRequest }, before: number = this.#jobs.length): InternalJob | undefined {
    for (let i = before - 1; i >= 0; i -= 1) {
      const earlier = this.#jobs[i]!;
      if (!earlier.discarded && earlier.status === "failed" && mustFollow(earlier, job)) return earlier;
    }
    return undefined;
  }

  /** Makes `job` wait behind `blocker`, unsent for the same reason. */
  #hold(job: InternalJob, blocker: InternalJob): void {
    job.status = "failed";
    job.waiting = true;
    job.error = structuredClone(blocker.error ?? UNKNOWN_OUTCOME);
  }

  /**
   * After a job settled (acknowledged, discarded or refused): releases what waited
   * behind it, then notifies once, so a synchronous subscriber never sees a
   * released job still marked unsent (FIX-6), then runs `beforeSend` (the
   * success listeners), and sends. Every settling path goes through here, so
   * the order is written once (FIX-7).
   */
  #settled({ changed = true, beforeSend }: { changed?: boolean; beforeSend?: () => void } = {}): void {
    const released = this.#release();
    if (changed || released) this.#changed();
    beforeSend?.();
    if (released) void this.flush();
  }

  /** Marks the waiting jobs whose blockers have settled as queued (no notification). Returns whether any was. */
  #release(): boolean {
    const now = this.#now();
    let released = false;
    for (const [index, job] of this.#jobs.entries()) {
      if (!job.waiting || job.discarded || job.status !== "failed" || isStale(job, now) || this.#blockerOf(job, index)) continue;
      job.status = "queued";
      delete job.waiting;
      delete job.error;
      released = true;
    }
    return released;
  }

  /** Sends queued jobs one at a time until none is left or the network fails. */
  async flush(): Promise<void> {
    if (this.#flushing) {
      this.#again = true;
      return;
    }
    this.#flushing = true;
    try {
      do {
        this.#again = false;
        for (let job = this.#nextQueued(); job; job = this.#nextQueued()) {
          const stop = await this.#attempt(job);
          if (stop) break;
        }
      } while (this.#again);
    } finally {
      this.#flushing = false;
    }
  }

  /** The oldest job to send. A queued job behind an unsent one it must not overtake waits instead. */
  #nextQueued(): InternalJob | undefined {
    let held = false;
    let next: InternalJob | undefined;
    for (const [index, job] of this.#jobs.entries()) {
      if (job.status !== "queued" || job.discarded) continue;
      const blocker = this.#blockerOf(job, index);
      if (!blocker) {
        next = job;
        break;
      }
      this.#hold(job, blocker);
      held = true;
    }
    if (held) this.#changed();
    return next;
  }

  /** Returns true when the run must stop (no usable reply). */
  async #attempt(job: InternalJob): Promise<boolean> {
    job.status = "sending";
    job.attempts += 1;
    job.firstSentAt ??= this.#now();
    delete job.error;
    delete job.retryRequested;
    delete job.waiting;
    // Persisted before the request, so a page closed mid-flight still holds the job and its key.
    this.#changed();

    let response: ApiResponse<unknown>;
    try {
      response = await this.#send(structuredClone(job));
    } catch (cause) {
      const error = errorInfo(cause);
      if (!this.#jobs.includes(job)) return false;
      if (job.discarded) {
        this.#jobs = this.#jobs.filter((other) => other !== job);
        this.#settled();
        return false;
      }
      job.status = statusFor(error);
      job.error = error;
      if (job.status === "failed" && job.retryRequested) {
        // Back online while this attempt was failing: resend it (same key) and keep going.
        delete job.retryRequested;
        job.status = "queued";
        delete job.error;
        this.#changed();
        return false;
      }
      if (error.kind === "idempotency_reused" || error.kind === "version_conflict") this.#notifyStale(job);
      if (job.status === "failed") {
        for (const [index, later] of this.#jobs.entries()) {
          if (later.status !== "queued") continue;
          // Behind this job (or another unsent one) it must not overtake: it waits and goes once that one settles.
          const blocker = this.#blockerOf(later, index);
          if (blocker) {
            this.#hold(later, blocker);
            continue;
          }
          later.status = "failed";
          later.error = UNKNOWN_OUTCOME;
        }
        this.#changed();
        return true;
      }
      // Refused: what waited behind it can go now.
      this.#settled();
      return false;
    }

    this.#acknowledge(job, response.data);
    return false;
  }

  /** Follows this page's acknowledged saves from `version` to the newest one of the resource. */
  #latestVersion(resource: string, version: number | undefined): number | undefined {
    const chain = this.#versions[resource];
    if (version === undefined || !chain) return version;
    let current = version;
    for (let steps = 0; chain[current] !== undefined && steps < 1000; steps += 1) current = chain[current]!;
    return current;
  }

  #notifyStale(job: InternalJob): void {
    for (const listener of this.#staleListeners) {
      try {
        listener(structuredClone(job));
      } catch (error) {
        console.error("[mutation-queue] stale listener failed", error);
      }
    }
  }

  #acknowledge(job: InternalJob, data: unknown): void {
    const index = this.#jobs.indexOf(job);
    // Earlier refused attempts of the slot are superseded by this acknowledged one.
    this.#jobs = this.#jobs.filter((other, i) => other !== job && !(i < index && other.slot === job.slot && SETTLED_REFUSALS.has(other.status)));
    const sentVersion = versionOf(job.request.body);
    const newVersion = versionOf(data);
    const resource = resourceOf(job.request);
    if (sentVersion !== undefined && newVersion !== undefined) {
      this.#versions[resource] = { ...this.#versions[resource], [sentVersion]: newVersion };
      for (const later of this.#jobs) {
        if (later.discarded || resourceOf(later.request) !== resource || versionOf(later.request.body) !== sentVersion) continue;
        // A conflict caused by this very job (the server's current version is the one it
        // just returned) is not someone else's change: resend on top of it.
        const selfConflict = later.status === "conflict" && versionOf(later.error?.current) === newVersion;
        if (later.status !== "queued" && later.status !== "failed" && !selfConflict) continue;
        later.request = withVersion(later.request, newVersion);
        // That version was won by this job, so the other's earlier attempt was not applied.
        if (later.attempts > 0) {
          later.idempotencyKey = this.#createKey();
          delete later.firstSentAt;
        }
        if (selfConflict) {
          later.status = "queued";
          delete later.error;
        }
      }
    }
    if (job.discarded) {
      this.#settled();
      return;
    }
    if (!this.#jobs.some((other) => other.slot === job.slot && !other.discarded)) {
      this.#saved = { ...this.#saved, [job.slot]: { draft: job.draft, data, at: this.#now() } };
    }
    // Released before anyone hears of the success, so no listener sees what waited behind it as unsent.
    this.#settled({
      beforeSend: () => {
        for (const listener of this.#successListeners) {
          try {
            listener(structuredClone(job), data);
          } catch (error) {
            console.error("[mutation-queue] success listener failed", error);
          }
        }
      },
    });
  }

  #update(id: string, patch: Partial<QueueJob>): void {
    const job = this.#jobs.find((candidate) => candidate.id === id);
    if (job) Object.assign(job, structuredClone(patch));
  }

  #changed(): void {
    this.#storage.write(this.jobs());
    this.#snapshot = { jobs: this.jobs(), saved: { ...this.#saved } };
    for (const listener of this.#listeners) listener();
  }
}

/** In-memory storage (tests, and pages without `sessionStorage`). */
export function memoryStorage(): QueueStorage {
  let stored: QueueJob[] = [];
  return {
    read: () => structuredClone(stored),
    write: (jobs) => {
      stored = structuredClone(jobs);
    },
  };
}

/** Versioned, so a future job shape is never replayed by this reader. */
const STORAGE_PREFIX = "steadum.mutation-queue.v1:";

/** The entry holding one account's unsent jobs. */
export function queueStorageKey(owner: string): string {
  return `${STORAGE_PREFIX}${encodeURIComponent(owner)}`;
}

type BrowserStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function browserSessionStorage(): BrowserStore | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    // Reading `sessionStorage` throws when site data is blocked.
    return null;
  }
}

/**
 * `sessionStorage` home for one account's queue. A blocked, full or
 * hand-edited store never breaks the app: reads fall back to empty, failed
 * writes leave the in-memory queue as the only copy for this page.
 */
/**
 * Removes one account's stored queue (explicit sign-out or withdrawal, once
 * the user confirmed that unsent changes may be lost). A session that merely
 * expired keeps its queue: the user signs in again and it is resent. When the
 * queue is mounted, prefer `useUnsentForSignOut().clear()`, which also empties
 * the in-memory copy.
 */
export function clearQueue(owner: string, store: BrowserStore | null = browserSessionStorage()): void {
  try {
    store?.removeItem(queueStorageKey(owner));
  } catch {
    // Blocked storage holds nothing to remove.
  }
}

export function sessionQueueStorage(owner: string, store: BrowserStore | null = browserSessionStorage()): QueueStorage {
  if (!store) return memoryStorage();
  const key = queueStorageKey(owner);
  return {
    read() {
      try {
        const parsed = JSON.parse(store.getItem(key) ?? "null") as { owner?: unknown; jobs?: unknown } | null;
        if (!parsed || parsed.owner !== owner || !Array.isArray(parsed.jobs)) return [];
        return parsed.jobs.filter(isReplayable);
      } catch {
        return [];
      }
    },
    write(jobs) {
      try {
        if (jobs.length === 0) store.removeItem(key);
        else store.setItem(key, JSON.stringify({ owner, jobs }));
      } catch {
        // Quota or blocked storage: the in-memory queue still holds the input.
      }
    },
  };
}
