import type { QueueJob } from "./mutation-queue";

/**
 * The nine states of every data-changing surface (DESIGN.md States), in the
 * order the contract lists them: idle, editing, saving, saved, validation
 * error, network error with retained input, retrying, conflict, destructive
 * confirmation.
 */
export const SAVE_STATES = ["idle", "editing", "saving", "saved", "validationError", "networkError", "retrying", "conflict", "confirming"] as const;

export type SaveState = (typeof SAVE_STATES)[number];

export type SaveStateInput = {
  /** The queue's jobs for this slot, oldest first. */
  jobs: readonly QueueJob[];
  /** Local input that differs from what was last submitted. */
  editing?: boolean;
  /** A local check rejected the input before anything was sent. */
  localError?: boolean;
  /** A destructive action is waiting for the user's confirmation. */
  confirming?: boolean;
  /** The slot's last save in this page's lifetime was acknowledged. */
  saved?: boolean;
};

/**
 * One state for a field or record. What needs the user's attention right now
 * wins: confirmation, then new local input, then a request in flight, then the
 * most serious outcome among the slot's unsent jobs.
 */
export function deriveSaveState({ jobs, editing = false, localError = false, confirming = false, saved = false }: SaveStateInput): SaveState {
  if (confirming) return "confirming";
  if (localError) return "validationError";
  if (editing) return "editing";
  const sending = jobs.find((job) => job.status === "sending");
  if (sending) return sending.attempts > 1 ? "retrying" : "saving";
  if (jobs.some((job) => job.status === "conflict")) return "conflict";
  if (jobs.some((job) => job.status === "invalid")) return "validationError";
  if (jobs.some((job) => job.status === "failed" || job.status === "rejected")) return "networkError";
  const queued = jobs.find((job) => job.status === "queued");
  if (queued) return queued.attempts > 0 ? "retrying" : "saving";
  return saved ? "saved" : "idle";
}
