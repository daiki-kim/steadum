# `src/client` — shared save-state and error-display machinery (client)

Every screen that changes data goes through this directory (spec §2.2 "the save state is clear and input is never lost when the network fails", §5.2, §13, DESIGN.md States).

| File | Role |
| --- | --- |
| `api.ts` | `apiFetch` (a fetch wrapper). Adds `Idempotency-Key` and the JSON body, and throws anything other than 2xx as an `ApiError` (classified by `kind`) |
| `mutation-queue.ts` | The single unsent queue for the whole app. Persisted to `sessionStorage` and resent with the same keys after a reload |
| `provider.tsx` | `AppDataProvider` (TanStack Query + the queue + the leave confirmation). Already mounted per user by `src/app/(app)/layout.tsx` |
| `save-state.ts` | Derives the 9 states (`idle` `editing` `saving` `saved` `validationError` `networkError` `retrying` `conflict` `confirming`) |
| `use-save-field.ts` | The hooks screens use: `useSaveField` / `useSaveAction` / `useRefusedChanges` / `useUnsentForSignOut` |
| `unsent-changes-indicator.tsx` | The "unsent changes" indicator shared by every screen (already rendered by the layout) |
| `read-state.ts` | `readUnavailable(query)`: true if the read failed, or if it is paused offline without ever having succeeded (TanStack Query's `fetchStatus: "paused"`). Check it before `Loading` and show `Unavailable` (with retry) (QA-4) |
| `use-owner-today.ts` | Following "today": `useOwnerToday(serverToday?, { hold })` and `useUserTimeZone()`. See "Following today" below |

The display components live in `src/ui/save` (`SaveStatus`, `ConflictNotice`, `ConfirmDialog`, `PageError`, `UnsentChanges`).

## Usage (example: autosaving the body weight)

```tsx
"use client";
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/client/api";
import { useSaveField } from "@/client/use-save-field";
import { NumberField } from "@/ui";
import { ConflictNotice, SaveStatus } from "@/ui/save";

function WeightField({ record }: { record: { id: string; weightKg: number; version: number } }) {
  const field = useSaveField<string>({
    slot: `body-record:${record.id}:weightKg`,      // what is being saved; 1 slot = 1 change
    label: t("weight"),                              // translated; used in the unsent list and action names
    value: String(record.weightKg),                  // the server's value
    autosaveMs: 600,                                 // if omitted, nothing is sent until submit() is called
    validate: (draft) => (Number(draft) > 0 ? null : t("weightPositive")),
    toRequest: (draft) => ({
      method: "PATCH",
      path: `/api/v1/body-records/${record.id}`,
      body: { weightKg: Number(draft), version: record.version },   // versioned resources include version
    }),
    fromCurrent: (current) => String((current as { weightKg: number }).weightKg), // the latest value from a 409
    invalidates: [["body-records"]],
  });
  return (
    <>
      <NumberField label={t("weight")} unit="kg" value={field.draft} error={field.error ?? undefined}
        onChange={(e) => field.setDraft(e.target.value)} onBlur={field.submit} />
      <SaveStatus state={field.state} label={t("weight")} reason={field.reason} onRetry={field.retry} onDiscard={field.discard} />
      {field.conflict ? <ConflictNotice label={t("weight")} latest={field.conflict.latest} mine={field.conflict.mine}
        onUseLatest={field.conflict.useLatest} onKeepMine={field.conflict.keepMine} /> : null}
    </>
  );
}
```

- Edit forms and correction dialogs of a versioned record pass `record` (the record `value` was read from) and `recordOf` (the record in a save's answer or a 409 `current`), and build the request from `toRequest(draft, record)`, never from the latest query data. From the first `setDraft` until the typed input is let go of (`discard`, "use latest", "keep mine", or `clearOnSaved` once saved) the hook keeps the record the draft started from, so a re-read during the edit (reconnect, invalidation) cannot move the request's `version` or "changed?" baseline onto data the user never saw: another device's change is a 409, not a silent overwrite. While the input stays after a save, its own save's answer becomes the next base (no conflict with itself). Once the user takes a conflict's latest value, that latest record becomes the next base. A correction dialog sets `clearOnSaved`, so the next opening starts from the record as read again. Typing over an unsent change of the slot (shown again after leaving the screen, or after "keep mine") builds on the version that change carries. `field.record` is the base record. A dialog whose inputs are filled when it opens passes the record it opened on (FIX-1). `field.conflict.sentVersion` is the `version` the conflicting change was last sent on (it can be older than `field.record` for a change restored after a reload or typed over); per-field autosave on a single-version record uses it to resend silently only a change sent on the record it shows (Settings, FIX-9).
- Add forms use `clearOnSaved: true`, and receive the id from the create response in `onSaved(data)` to take it into client state.
- A create form prefilled from another record (a copy, FOOD-18) passes the prefill as `initialDraft`, not as `value`: it starts as input, so `submit` sends it untouched or typed back, while `value` stays the empty form. It applies only when the slot holds no job: an unsent or refused create of the slot comes back instead, with its state.
- One-off operations such as delete or complete use `useSaveAction({ slot, label, request, confirm: true })` with `ConfirmDialog`. With `confirm`, `run()` only enters the confirming state and nothing is sent until `confirm()`.
- When a one-off operation on a versioned resource (archive and the like) gets a 409, pass `action.conflict` (`current`, `keepMine`, `useLatest`) to `ConflictNotice`. `keepMine` rebases onto `current.version` and resends with a new key; `useLatest` discards the operation and rereads `invalidates`. `keepMine` is a function only when the request body has a numeric `version` and `current` also has a numeric `version`; otherwise (requests without a body such as DELETE, or a 409 without a version) it is `null`. When it is `null`, do not pass `onKeepMine` to `ConflictNotice` (only the use-latest action remains).
- A form that should resend the same content without changing the input after a refusal (404, 409 and so on, where the server is known not to have applied it) — for example pressing start again after finishing the active goal that caused the refusal — sets `resendAfterRefusal: true`. If the slot's last job is `rejected` (404, 403, 400, 415, or a 409 without a field name) or `invalid` (422), `submit()` discards it and sends the current input with a **new key** (`validate` still runs). By default (off), a refused change is not sent again until the input changes. Even when on, `conflict` (a version conflict, which the user resolves) and `idempotency_reused` (the previous input is already saved; resending would create a second one) are not sent. Do not build this on the screen as `discard` → `setDraft` → `submit` on the next render.
- An operation whose refusal is settled by the screen's own question (a dialog) uses `useSaveAction({ ..., prompted: ["<error.code>"] })`. A job refused with that code makes `countsAsUnsent(job)` false, so it is not counted in the top "unsent changes", the sign-out confirmation or `beforeunload` (for example `active_session_exists` on start, QA-6). It stays in the queue, so the screen looks at `rejected` and `error.code` to ask the question and calls `discard` on the answer.
- Refusals that cannot be shown on a field (404, 403, 400, 415, a 409 without a field name) are shown at the top of the screen as a `PageError` via `useRefusedChanges("<the screen's slot prefix>")`. Field errors (local validation, 422) pass `field.error` to the input's `error`.

## Rules

- **Never lose input**: a job disappears only when the server returns 2xx, when the user discards it, or when a new edit replaces a job the server is known not to have applied (422, 409, 404 and so on, unsent). A job holds the input value (`draft`), and that value is shown again after navigating away or reloading.
- **No duplicates**: a resend always uses the same `Idempotency-Key`. A job whose outcome is unknown (network failure) is never replaced by an edit with different content; the new edit queues behind it (if the earlier job reached the server, the resend is a replay).
- **Creates (POST) are restated**: sending a POST with different content to the same slot and path as a POST whose outcome is unknown (`failed`) does not create a new job. The existing job's body and input are replaced and it is sent with the **same key**. If the earlier request never arrived, one record is created with the new content; if it did arrive, the server returns 422 `idempotency_key_reused` and the job becomes "the previous input is already saved" (`PageError` `already_saved`). Either way there are never two records. A POST sent while the earlier POST is still **in flight** is treated as a second create (two records regardless of the earlier outcome).
- **Order**: jobs are sent one at a time, oldest first. A network failure, 5xx or 401 stops the queue, and the jobs behind it stay unsent too. A refusal (422, 409, 404 and so on) stops only that job.
- **No overtaking**: while an earlier change to the same slot, or to the same resource (`path`), is unsent (`failed`), later changes are not sent. A later change waits as unsent for the same reason as the earlier one (network, 5xx, 401), and is sent automatically once the earlier change is settled by success, discard or refusal. Retrying a slot follows what it is waiting on back to the head of the chain and sends that first. If the head cannot be sent (unconfirmed because its key expired), the later ones keep waiting and are shown as stale (check and retry). Creates (POST) do not wait on each other.
- **No missed reconnects**: if the browser comes back online (`retry()` is called) while a request sent offline is still failing, that failure does not stop the resend; sending restarts from that job.
- **Version hand-off (per resource)**: when a success response has a numeric `version`, unsent jobs for the same **path** (in any slot) whose body `version` equals the version that was sent are switched to the new version, and later requests to the same path created on this page also advance to the latest version. Splitting one record into per-field slots (for example `set:1:weight` and `set:1:reps`) therefore never conflicts with itself. Only one request can win a given version, so a switched job that was already sent gets a new key. If another field on the same path gets a 409 before a job whose outcome is unknown, and the version returned by that job's resend (replay) matches the 409's `current.version`, the conflict was caused by our own change, so the job is automatically rebased onto the new version and sent.
  - **Precondition (convention)**: the body's `version` and the response's `version` must be versions of **the same row that the same path points to** (`versionField` on `PATCH /api/v1/<resource>/<id>`, and a response that returns that row's representation). Do not use the name `version` for a POST that creates a child with the parent's version in its body (for example the parent session's `version` in `POST /sessions/<id>/sets`), or for a response that returns the `version` of another row.
  - **Known limit**: the chain is remembered only for the lifetime of this page. A job restored after a reload chains from later successes on this page (the screen rereads the latest version, so new edits are made against it).
- **Resend triggers**: right after restore, when the browser comes back online (TanStack Query's `onlineManager`), and the retry button.
- **Key expiry**: the server's idempotency records expire after 24 hours, so a job older than `STALE_AFTER_MS` (20 hours) since its first send is neither resent automatically nor by "retry all". A new edit in the same slot (including submit on blur and restating a create) only rewrites that job's input and does not send it. The field's display changes to the reason "a while has passed since the last send" with a "check and retry" button, and the job is resent only when that is pressed (with the same key; its lifetime is counted again from that send). A job switched to a new key (overwrite, version hand-off) also has its lifetime counted again.
- **Discard**: `discard` also hides an in-flight job and does not bring it back if it then fails (if it succeeded, it is applied). `useSaveAction`'s `run` is ignored while the same slot is in flight or waiting (so repeated taps do not create two).
- **Sign-out and account deletion**: on session expiry (401) the queue is kept and resent after signing in again. For an explicit sign-out or account deletion (B-007), if `useUnsentForSignOut()`'s `hasUnsent` is true, confirm with `ConfirmDialog`; once confirmed, call `clear()` (removing that user's data from memory and sessionStorage) and then sign out. The queue keeps sending while the confirmation is open, so the confirmation text follows `hasUnsent`, the state at the moment of pressing is read with `unsentNow()`, and if it is false the confirmation does not announce a discard. Sign-outs without a confirmation must still call `clear()` (leaving no jobs behind, not even those that do not count as unsent, QA-6). Outside the mount, use `clearQueue(owner)`.
- **Unsent indicator wording**: each change is grouped as "waiting for the network (retried automatically)", "stale (check and retry)", "refused (could not be saved)" or "waiting for a choice (conflict, field error)". Only when something is waiting for the network does it say that changes are resent automatically when the connection returns; the others get a reason and a link to the screen that made them (the job's `href`, which the hook fills in from the current URL). "Retry all" sends only the jobs waiting for the network.
- **Storage**: `steadum.mutation-queue.v1:<user id>` in `sessionStorage`. The `(app)` layout passes the session's user id as `owner` and remounts with `key={owner}`, so signing in to another account in the same tab never mixes unsent changes (they are restored when returning to the original account).
- **Leave confirmation**: while anything is unsent (including in flight), `beforeunload` asks for confirmation (closing the tab, reloading, navigating outside the app). Navigating with links inside the app does not ask.

## Following today (`use-owner-today.ts`)

Screens whose date can change while they stay open (Today, workouts, meals, body, menus) read "today" from this hook.

```tsx
import { useOwnerToday } from "@/client/use-owner-today";

// serverToday: today as computed by the page (a server component) in the profile's time zone. Server rendering and hydration use this value.
const today = useOwnerToday(serverToday);                                  // today, following the clock
const shown = useOwnerToday(serverToday, { hold: dialogOpen || unsent });  // stays on the previous day while the hold holds
```

- Computed in the profile's time zone (next-intl's `timeZone`, or `DEFAULT_TIME_ZONE` if there is none).
- The clock is reread every minute (`TODAY_CHECK_MS`), when the tab returns to the foreground (`visibilitychange`) and when the window gains focus.
- While `hold` is true it keeps returning the last day it returned, and moves on to today once it becomes false. The screen decides what to hold on (an open dialog, that screen's unsent or refused jobs) and passes it in.
- Without `serverToday` the clock is read during server rendering too. Screens that put today in the markup must pass it (to avoid hydration mismatches).
- The old `useToday` (`@/features/menus`, `src/features/workouts/session/time.ts`) remains as a wrapper around this hook. New code uses `useOwnerToday`.
