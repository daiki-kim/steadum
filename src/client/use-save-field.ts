"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import type { SaveFailureReason } from "@/ui/save/save-status";
import type { PageErrorKind } from "@/ui/save/page-error";

import type { ApiErrorInfo } from "./api";
import { countsAsUnsent, type MutationQueue, type MutationRequest, type QueueJob, type QueueSnapshot } from "./mutation-queue";
import { useMutationQueue } from "./provider";
import { deriveSaveState, type SaveState } from "./save-state";

const EMPTY: QueueSnapshot = { jobs: [], saved: {} };

/** The queue's jobs and last acknowledgement for one slot, re-rendered on every queue change. */
function useSlot(slot: string) {
  const queue = useMutationQueue();
  const snapshot = useSyncExternalStore(
    queue.subscribe,
    () => queue.snapshot(),
    () => EMPTY,
  );
  const jobs = useMemo(() => snapshot.jobs.filter((job) => job.slot === slot), [snapshot, slot]);
  return { queue, jobs, saved: snapshot.saved[slot] };
}

function reasonOf(jobs: readonly QueueJob[], queue: MutationQueue): SaveFailureReason | undefined {
  const failed = jobs.find((job) => job.status === "rejected") ?? jobs.find((job) => job.status === "failed");
  if (!failed) return undefined;
  if (failed.status === "rejected") return "refused";
  if (queue.isStale(failed)) return "stale";
  if (failed.error?.kind === "server") return "server";
  if (failed.error?.kind === "unauthenticated") return "unauthenticated";
  return "network";
}

const PAGE_ERROR_KINDS: ReadonlySet<string> = new Set<PageErrorKind>(["not_found", "forbidden", "unsupported_media_type", "bad_request", "conflict"]);

/** The screen the change is made on, for the app-wide unsent list to link back to. */
function currentHref(): string | undefined {
  return typeof window === "undefined" ? undefined : `${window.location.pathname}${window.location.search}`;
}

/** The page-level error of a refused job (403, 404, 400, 415, or a 409 that names no field). */
function pageErrorOf(jobs: readonly QueueJob[]): PageErrorKind | null {
  const kind = jobs.find((job) => job.status === "rejected")?.error?.kind;
  if (!kind) return null;
  if (kind === "idempotency_reused") return "already_saved";
  return PAGE_ERROR_KINDS.has(kind) ? (kind as PageErrorKind) : "bad_request";
}

/** An object with a numeric `version` (a body or representation a stale-version resend can build on). */
const hasVersion = (value: unknown): boolean => typeof value === "object" && value !== null && typeof (value as { version?: unknown }).version === "number";

/** A refused job the server is known not to have applied, which `resendAfterRefusal` may send again. */
const isResendableRefusal = (job: QueueJob): boolean =>
  job.status === "invalid" || (job.status === "rejected" && job.error?.kind !== "idempotency_reused");

/** The numeric `version` a request body carries, if any. */
const bodyVersion = (request: MutationRequest): number | undefined => {
  const version = (request.body as { version?: unknown } | undefined)?.version;
  return typeof version === "number" ? version : undefined;
};

const jsonEquals = (a: unknown, b: unknown) => Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);

export type UseSaveFieldOptions<V, R = undefined> = {
  /** Names what is saved; one live change per slot (e.g. `profile.heightCm`, `body-record:<id>`). */
  slot: string;
  /** Translated name, shown in the app-wide unsent list and in action names. */
  label: string;
  /** The value the server holds, as last read. */
  value: V;
  /**
   * Input to start from as if the user had typed it (a create form prefilled
   * from another record, FOOD-18): `submit` sends it even untouched, or typed
   * back to it, so the state reads "editing" (未保存の変更があります) from
   * the start — nothing is saved yet. Read on the first render only, and only
   * when the slot holds no job: an unsent or refused change of the slot is
   * shown (with its state) instead, so the prefill never replaces it.
   */
  initialDraft?: V;
  /**
   * The server record `value` was read from (an edit form's resource). From
   * the first `setDraft` until the typed input is let go of (`discard`, "use
   * latest", "keep mine", or `clearOnSaved` once saved), the hook holds on to
   * the record the draft was started from, so a re-read during the edit (a
   * reconnect, an invalidation) cannot move the request's `version` or
   * "changed?" baseline onto data the user never saw (FIX-1). Its own save's
   * answer becomes the held base while the input stays; a conflict's latest
   * record is the base once the user takes it. A form whose input should
   * follow the server after a save (a correction dialog) sets `clearOnSaved`.
   */
  record?: R;
  /** The record in a representation the server returned (a save's answer, a 409 `error.current`); needed with `record`. */
  recordOf?: (representation: unknown) => R;
  /** The request that saves `draft`, built on `record` (the base the draft started from). Bodies of versioned resources carry `version`. */
  toRequest: (draft: V, record: R) => MutationRequest;
  /** A translated message when `draft` cannot be sent; nothing is sent then. */
  validate?: (draft: V) => string | null;
  /** A translated message for the server's 422 `fields`; defaults to a generic one. */
  fieldError?: (fields: Record<string, string>) => string | null;
  /** Saves this long after the last change (autosave). Without it, call `submit`. */
  autosaveMs?: number;
  /** TanStack Query keys to invalidate once saved. */
  invalidates?: unknown[][];
  /** The field's value inside a 409 `error.current`, for the conflict choice. */
  fromCurrent?: (current: unknown) => V;
  /** Called with the response body once acknowledged (e.g. to pick up a created id). */
  onSaved?: (data: unknown) => void;
  /** Empties the input once acknowledged (forms that add a record). */
  clearOnSaved?: boolean;
  /**
   * Lets `submit` send the same input again after the server refused it
   * (`rejected`: 404, 403, 400, 415, a 409 without fields; `invalid`: 422),
   * replacing the refused change with a new request under a new key. For
   * forms whose refusal can stop applying without the input changing (a
   * goal start refused while another goal was active). Off by default: a
   * refused change is then resent only after the input changes. Never resends
   * a version conflict (the user chooses) or a change the server reports as
   * already saved (`idempotency_reused`).
   */
  resendAfterRefusal?: boolean;
  equals?: (a: V, b: V) => boolean;
};

export type SaveField<V, R = undefined> = {
  /** What the input shows: local typing, else the unsent input, else the server value. */
  draft: V;
  /** The record the draft builds on (see `record`): the one it was started from while typed, else the latest. */
  record: R;
  setDraft: (draft: V) => void;
  /** Saves now (also cancels a pending autosave). */
  submit: () => void;
  state: SaveState;
  /** The field error to show next to the input (local check or server 422). */
  error: string | null;
  fieldErrors: Record<string, string> | undefined;
  reason: SaveFailureReason | undefined;
  /** A refused change, reported as a page error rather than next to the input. */
  pageError: PageErrorKind | null;
  retry: () => void;
  discard: () => void;
  /**
   * `sentVersion`: the `version` the conflicting change was sent on (its body's, as the queue last sent it; undefined
   * without one). It can be older than `record` (a change restored or typed over, then shown over a newer read).
   */
  conflict: null | { current: unknown; latest: V | undefined; mine: V; sentVersion: number | undefined; useLatest: () => void; keepMine: () => void };
};

/**
 * One field (or record) saved through the app-wide queue. See
 * `src/client/README.md`.
 */
export function useSaveField<V, R = undefined>(options: UseSaveFieldOptions<V, R>): SaveField<V, R> {
  const t = useTranslations("save");
  const queryClient = useQueryClient();
  const { queue, jobs, saved } = useSlot(options.slot);
  const equals = options.equals ?? jsonEquals;

  // The prefill applies only over an empty slot (see `initialDraft`); it is sendable while the slot stays empty.
  const [prefilled] = useState(() => options.initialDraft !== undefined && jobs.length === 0);
  const [local, setLocal] = useState<{ v: V } | null>(() => (prefilled ? { v: options.initialDraft as V } : null));
  const [localError, setLocalError] = useState<string | null>(null);
  // The latest value the user adopted from a conflict, until the server value catches up.
  const [adopted, setAdopted] = useState<{ v: V } | null>(null);
  // The record a conflict's latest value came from, while `adopted` shows it.
  const [adoptedRecord, setAdoptedRecord] = useState<{ r: R } | null>(null);
  const [seenValue, setSeenValue] = useState(options.value);
  if (!equals(seenValue, options.value)) {
    setSeenValue(options.value);
    setAdopted(null);
    setAdoptedRecord(null);
  }
  // The record the typed input started from (or its own save's answer), held while `local` is set
  // (until discard, "use latest", "keep mine" or clearOnSaved let the input go); none otherwise.
  // `version`: the unsent change the typing started on top of was built on that version.
  const [held, setHeld] = useState<{ r: R; version?: number } | null>(null);
  if (local === null && held !== null) setHeld(null);
  const shownRecord = (adopted && adoptedRecord ? adoptedRecord.r : options.record) as R;
  const record = held ? held.r : shownRecord;

  const latestJob = jobs.at(-1);
  const server = adopted ? adopted.v : options.value;
  const submitted: V = latestJob ? (latestJob.draft as V) : saved ? (saved.draft as V) : server;
  const draft: V = local ? local.v : latestJob ? (latestJob.draft as V) : server;
  const editing = local !== null && (!equals(local.v, submitted) || (prefilled && latestJob === undefined));

  const optionsRef = useRef(options);
  const draftRef = useRef(draft);
  // The base `send` builds on: set at once by `setDraft` (an autosave may fire before the next render).
  const recordRef = useRef<{ held: { r: R; version?: number } | null; shown: R }>({ held, shown: shownRecord });
  const pendingRef = useRef<{ v: V } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Whether `submit` has something to send: new input, or an unsent attempt
  // to resend. A refused or conflicted change is not resent unchanged (blur
  // after a conflict must not replace the user's pending choice), unless the
  // screen opts into `resendAfterRefusal` and the slot's last job is a refusal.
  const shouldSendRef = useRef(false);
  useEffect(() => {
    optionsRef.current = options;
    draftRef.current = draft;
    recordRef.current = { held, shown: shownRecord };
    const resend = options.resendAfterRefusal === true && latestJob !== undefined && isResendableRefusal(latestJob);
    shouldSendRef.current = editing || resend || jobs.some((job) => job.status === "failed");
  });

  const send = useCallback(
    (value: V) => {
      const current = optionsRef.current;
      const message = current.validate?.(value) ?? null;
      setLocalError(message);
      if (message !== null) return;
      const { held: start, shown } = recordRef.current;
      let request = current.toRequest(value, start ? start.r : shown);
      // Typed over an unsent change: build on the version that change carries (the queue moves it on from there).
      if (start?.version !== undefined && bodyVersion(request) !== undefined) request = { ...request, body: { ...(request.body as object), version: start.version } };
      queue.enqueue(current.slot, request, { draft: value, label: current.label, invalidates: current.invalidates, href: currentHref() });
    },
    [queue],
  );

  const cancelTimer = () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
    pendingRef.current = null;
  };

  // Leaving the screen mid-pause saves at once rather than dropping the input.
  useEffect(
    () => () => {
      const pending = pendingRef.current;
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = null;
      pendingRef.current = null;
      if (pending) send(pending.v);
    },
    [send],
  );

  useEffect(
    () =>
      queue.onSuccess((job, data) => {
        const current = optionsRef.current;
        if (job.slot !== current.slot) return;
        current.onSaved?.(data);
        // The server now holds this save: later input (shown on top of it) builds on its answer.
        if (current.recordOf && recordRef.current.held) {
          const next = { r: current.recordOf(data) };
          recordRef.current = { ...recordRef.current, held: next };
          setHeld(next);
        }
        // Only what was saved is cleared: input typed while it was in flight stays.
        const equal = current.equals ?? jsonEquals;
        if (current.clearOnSaved) setLocal((prev) => (prev && equal(prev.v, job.draft as V) ? null : prev));
      }),
    [queue],
  );

  const setDraft = useCallback(
    (value: V) => {
      setLocal({ v: value });
      setLocalError(null);
      // Typing starts from the record shown now; it is held until the input is let go of.
      if (!recordRef.current.held) {
        // Shown over an unsent change (input lost by leaving the screen, or after "keep mine"): that change's version.
        // Only screens that pass their record (`recordOf`) opt into this.
        const unsent = optionsRef.current.recordOf
          ? queue
              .jobs()
              .filter((job) => job.slot === optionsRef.current.slot)
              .at(-1)
          : undefined;
        const version = unsent ? bodyVersion(unsent.request) : undefined;
        const start = version === undefined ? { r: recordRef.current.shown } : { r: recordRef.current.shown, version };
        recordRef.current = { ...recordRef.current, held: start };
        setHeld(start);
      }
      const delay = optionsRef.current.autosaveMs;
      if (delay === undefined) return;
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      pendingRef.current = { v: value };
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        const pending = pendingRef.current;
        pendingRef.current = null;
        if (pending) send(pending.v);
      }, delay);
    },
    [send, queue],
  );

  const submit = useCallback(() => {
    cancelTimer();
    if (shouldSendRef.current) {
      send(draftRef.current);
      return;
    }
    // Nothing new to send, but an explicit submit still reports an invalid value (e.g. an empty form).
    setLocalError(optionsRef.current.validate?.(draftRef.current) ?? null);
  }, [send]);

  const conflictJob = jobs.find((job) => job.status === "conflict");
  const invalidJob = jobs.find((job) => job.status === "invalid");
  const fieldErrors = invalidJob?.error?.fields;
  const error = localError ?? (invalidJob ? (fieldErrors && options.fieldError?.(fieldErrors)) || t("fieldError") : null);

  let conflict: SaveField<V>["conflict"] = null;
  if (conflictJob) {
    const current = (conflictJob.error as ApiErrorInfo).current;
    const latest = options.fromCurrent && current !== undefined ? options.fromCurrent(current) : undefined;
    conflict = {
      current,
      latest,
      mine: conflictJob.draft as V,
      sentVersion: bodyVersion(conflictJob.request),
      keepMine: () => {
        setLocal(null);
        recordRef.current = { ...recordRef.current, held: null };
        queue.keepMine(options.slot);
      },
      useLatest: () => {
        queue.discard(options.slot);
        setLocal(null);
        setLocalError(null);
        recordRef.current = { ...recordRef.current, held: null };
        if (latest !== undefined) {
          setAdopted({ v: latest });
          if (options.recordOf && current !== undefined) {
            const adoptedBase = { r: options.recordOf(current) };
            recordRef.current = { ...recordRef.current, shown: adoptedBase.r };
            setAdoptedRecord(adoptedBase);
          }
        }
        for (const queryKey of options.invalidates ?? []) void queryClient.invalidateQueries({ queryKey });
      },
    };
  }

  return {
    draft,
    record,
    setDraft,
    submit,
    state: deriveSaveState({ jobs, editing, localError: localError !== null, saved: saved !== undefined }),
    error,
    fieldErrors,
    reason: reasonOf(jobs, queue),
    pageError: pageErrorOf(jobs),
    // The field's own button: for a stale change its label asks the user to check first, so the click confirms.
    retry: () => queue.retry(options.slot, { confirmedStale: true }),
    discard: () => {
      cancelTimer();
      queue.discard(options.slot);
      setLocal(null);
      recordRef.current = { ...recordRef.current, held: null };
      setLocalError(null);
    },
    conflict,
  };
}

export type UseSaveActionOptions = {
  slot: string;
  label: string;
  /** The request, or a function that builds it when the action runs. */
  request: MutationRequest | (() => MutationRequest);
  /** Destructive: `run` asks first and nothing is sent until `confirm`. */
  confirm?: boolean;
  invalidates?: unknown[][];
  onSaved?: (data: unknown) => void;
  /**
   * Error codes of a refusal this screen settles with its own question (a
   * dialog). Such a refused action is not listed as unsent (QA-6).
   */
  prompted?: readonly string[];
};

export type SaveAction = {
  state: SaveState;
  confirming: boolean;
  /** Runs the action, or asks for confirmation first when `confirm` is set. */
  run: () => void;
  confirm: () => void;
  cancel: () => void;
  retry: () => void;
  discard: () => void;
  reason: SaveFailureReason | undefined;
  pageError: PageErrorKind | null;
  /**
   * A 409 `version_conflict`: `current` is the latest representation (show it
   * with `ConflictNotice`). `useLatest` drops the action and re-reads
   * `invalidates`. `keepMine` resends it on top of `current.version` as a new
   * request, and is offered (non-null) only when that can work: the request
   * body carries a numeric `version` and `current` has one too. A DELETE or a
   * 409 without a version only offers `useLatest`.
   */
  conflict: null | { current: unknown; keepMine: (() => void) | null; useLatest: () => void };
};

/** A one-shot change (add, delete, complete), optionally behind a destructive confirmation. */
export function useSaveAction(options: UseSaveActionOptions): SaveAction {
  const queryClient = useQueryClient();
  const { queue, jobs, saved } = useSlot(options.slot);
  const [confirming, setConfirming] = useState(false);
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });

  useEffect(
    () =>
      queue.onSuccess((job, data) => {
        if (job.slot === optionsRef.current.slot) optionsRef.current.onSaved?.(data);
      }),
    [queue],
  );

  const send = () => {
    const current = optionsRef.current;
    // A second tap while the first is on its way is not a second action.
    if (queue.jobs().some((job) => job.slot === current.slot && (job.status === "sending" || job.status === "queued"))) return;
    const request = typeof current.request === "function" ? current.request() : current.request;
    queue.enqueue(current.slot, request, { label: current.label, invalidates: current.invalidates, href: currentHref(), ...(current.prompted ? { prompted: current.prompted } : {}) });
  };

  const conflictJob = jobs.find((job) => job.status === "conflict");
  return {
    state: deriveSaveState({ jobs, confirming, saved: saved !== undefined }),
    confirming,
    run: () => (options.confirm ? setConfirming(true) : send()),
    confirm: () => {
      setConfirming(false);
      send();
    },
    cancel: () => setConfirming(false),
    retry: () => queue.retry(options.slot, { confirmedStale: true }),
    discard: () => queue.discard(options.slot),
    reason: reasonOf(jobs, queue),
    pageError: pageErrorOf(jobs),
    conflict: conflictJob
      ? {
          current: (conflictJob.error as ApiErrorInfo).current,
          keepMine: hasVersion(conflictJob.request.body) && hasVersion((conflictJob.error as ApiErrorInfo).current) ? () => queue.keepMine(options.slot) : null,
          useLatest: () => {
            queue.discard(options.slot);
            for (const queryKey of options.invalidates ?? []) void queryClient.invalidateQueries({ queryKey });
          },
        }
      : null,
  };
}

export type RefusedChange = { slot: string; label: string | undefined; kind: PageErrorKind; discard: () => void };

/**
 * Changes the server refused for a reason no field can show (404, 403, ...),
 * for the screen to report once at the top as a page error (spec 13), apart
 * from the field errors next to the inputs. `slotPrefix` limits it to the
 * screen's own slots.
 */
export function useRefusedChanges(slotPrefix = ""): RefusedChange[] {
  const queue = useMutationQueue();
  const snapshot = useSyncExternalStore(
    queue.subscribe,
    () => queue.snapshot(),
    () => EMPTY,
  );
  return useMemo(() => {
    const seen = new Set<string>();
    const refused: RefusedChange[] = [];
    for (const job of snapshot.jobs) {
      if (job.status !== "rejected" || !job.slot.startsWith(slotPrefix) || seen.has(job.slot)) continue;
      seen.add(job.slot);
      refused.push({ slot: job.slot, label: job.label, kind: pageErrorOf([job]) ?? "bad_request", discard: () => queue.discard(job.slot) });
    }
    return refused;
  }, [snapshot, slotPrefix, queue]);
}

export type UnsentForSignOut = {
  /** Something the server has not acknowledged would be lost by signing out. */
  hasUnsent: boolean;
  /** `hasUnsent` read from the queue at the moment of the call (an event handler), not at the last render (QA-6). */
  unsentNow: () => boolean;
  /** Forgets every unsent change of this account, in memory and in sessionStorage. */
  clear: () => void;
};

/**
 * For an explicit sign-out or withdrawal (B-007): when `hasUnsent`, ask the
 * user first (`ConfirmDialog`), then `clear()` before signing out. A session
 * that merely expires (401) keeps its queue, which is resent after signing in
 * again.
 */
export function useUnsentForSignOut(): UnsentForSignOut {
  const queue = useMutationQueue();
  const snapshot = useSyncExternalStore(
    queue.subscribe,
    () => queue.snapshot(),
    () => EMPTY,
  );
  return { hasUnsent: snapshot.jobs.some(countsAsUnsent), unsentNow: () => queue.snapshot().jobs.some(countsAsUnsent), clear: () => queue.clear() };
}
