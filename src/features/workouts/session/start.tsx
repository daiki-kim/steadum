"use client";

import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, type RefObject } from "react";

import { useSaveAction } from "@/client/use-save-field";
import { NEW_TEMPLATE_HREF } from "@/features/templates";
import { useTemplateExercisesSummary } from "@/features/workouts/area";
import { formatDay, toLocalDate } from "@/shared/time";
import { Button, Dialog, EmptyState, List, ListRow, Loading, Unavailable } from "@/ui";
import { ConflictNotice, PageError, SaveStatus } from "@/ui/save";

import { DISCARD_ACTIVE_SLOT, START_SLOT, useJobs } from "./jobs";
import { useCountRows } from "./counts";
import { recordedCounts, recordKind, startConflictOf, type Template, type WorkoutSession } from "./model";
import { SESSION_INVALIDATES, SESSIONS_API, sessionPath, useActiveSession, useTemplates } from "./queries";
import { sessionHref } from "./routes";
import { useUserTimeZone } from "./time";

import "./session.css";

/** When a session started: the owner's day in the full-date form (UI-1), then the time ("2026/06/15 18:40"). */
export function useStartedText() {
  const format = useFormatter();
  const timeZone = useUserTimeZone();
  return (startedAt: string) => {
    const started = new Date(startedAt);
    return `${formatDay(toLocalDate(started, timeZone))} ${format.dateTime(started, { timeStyle: "short" })}`;
  };
}

/*
 * Starting a session, shared by the `/workouts` day screen and the Today
 * screen (B-042): the start action, the dialog that settles a start refused
 * because a session is already in progress, and the start-from-a-template list.
 */

/**
 * Starting a session (spec 6.4): empty or from a template, through the save
 * queue (a start whose answer was lost is resent with its key, never a second
 * session). With one already in progress the API answers 409
 * `active_session_exists`; the screen re-reads the session in progress (`GET
 * /active`) and asks: resume it, discard it and start, or cancel.
 */
export function useStart() {
  const router = useRouter();
  const t = useTranslations("workouts.start");
  const body = useRef<Record<string, unknown>>({});
  const start = useSaveAction({
    slot: START_SLOT,
    label: t("label"),
    request: () => ({ method: "POST", path: SESSIONS_API, body: body.current }),
    invalidates: SESSION_INVALIDATES,
    onSaved: (data) => router.push(sessionHref((data as WorkoutSession).id)),
    // The refusal is settled by StartConflict's question, not listed as unsent (QA-6).
    prompted: [ACTIVE_SESSION_EXISTS],
  });
  const opener = useRef<{ element: HTMLElement | null; trigger: string }>({ element: null, trigger: START_TRIGGER_EMPTY });
  // Where focus goes when the conflict dialog closes. The start button is disabled while the start is
  // on its way (focus falls to <body> before the dialog opens) and may be replaced meanwhile (the
  // session in progress turns the primary start into "Resume session"), so the button pressed is
  // remembered, and failing that the start button of the same kind on the screen (QA-6).
  const returnFocus = useMemo<RefObject<HTMLElement | null>>(
    () => ({
      get current() {
        const { element, trigger } = opener.current;
        if (element?.isConnected) return element;
        return document.querySelector<HTMLElement>(`[${START_TRIGGER_ATTRIBUTE}="${CSS.escape(trigger)}"]`) ?? document.querySelector<HTMLElement>(`[${START_TRIGGER_ATTRIBUTE}]`);
      },
    }),
    [],
  );
  /** `startedOn`: a past local date to log the session on (WK-6); omitted, it starts now. */
  const run = (templateId: string | null, startedOn?: string) => {
    const focused = document.activeElement;
    // A start sent again from inside the dialog (discard and start) keeps the button that opened it.
    if (!(focused instanceof HTMLElement && focused.closest("dialog"))) {
      opener.current = { element: focused instanceof HTMLElement && focused !== document.body ? focused : null, trigger: startTrigger(templateId) };
    }
    body.current = { ...(templateId ? { templateId } : {}), ...(startedOn ? { startedOn } : {}) };
    start.run();
  };
  return { start, run, returnFocus };
}

const ACTIVE_SESSION_EXISTS = "active_session_exists";

/** Marks the buttons that start a session (`data-start-trigger`): `empty`, or the template's id. */
const START_TRIGGER_ATTRIBUTE = "data-start-trigger";
const START_TRIGGER_EMPTY = "empty";
export const startTrigger = (templateId: string | null) => templateId ?? START_TRIGGER_EMPTY;

export function StartConflict({
  start,
  onStart,
  returnFocus,
}: {
  start: ReturnType<typeof useStart>["start"];
  onStart: () => void;
  returnFocus?: RefObject<HTMLElement | null>;
}) {
  const t = useTranslations("workouts.start");
  const ts = useTranslations("workouts.session");
  const startedText = useStartedText();
  const countRows = useCountRows();
  const router = useRouter();
  const jobs = useJobs(START_SLOT);
  const open = startConflictOf(jobs, START_SLOT);
  const active = useActiveSession();
  const refetch = active.refetch;
  // The 409 names the session in progress; read it again for its latest version and sets.
  useEffect(() => {
    if (open) void refetch();
  }, [open, refetch]);
  const session = active.data ?? null;
  const latest = useRef(session);
  useEffect(() => {
    latest.current = session;
  });

  const discard = useSaveAction({
    slot: DISCARD_ACTIVE_SLOT,
    label: t("discardLabel"),
    request: () => ({ method: "DELETE", path: sessionPath(latest.current!.id), body: { version: latest.current!.version } }),
    invalidates: SESSION_INVALIDATES,
    onSaved: onStart,
  });

  // Always rendered and driven by `open`, so closing runs the dialog's exit (DESIGN.md Motion).
  const cancel = () => {
    discard.discard();
    start.discard();
  };
  return (
    <Dialog open={open} onClose={cancel} title={t("conflictTitle")} description={t("conflictBody")} returnFocusTo={returnFocus}>
      {active.isFetching && !session ? (
        <Loading />
      ) : session ? (
        <div className="wk-conflict">
          <dl className="wk-summary">
            <div>
              <dt>{ts("info.name")}</dt>
              <dd>{session.name || ts("untitled")}</dd>
            </div>
            <div>
              <dt>{ts("summary.started")}</dt>
              <dd>{startedText(session.startedAt)}</dd>
            </div>
            {countRows(session).map(([term, value]) => (
              <div key={term}>
                <dt>{term}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <div className="wk-conflict__actions">
            <Button
              onClick={() => {
                start.discard();
                router.push(sessionHref(session.id));
              }}
            >
              {t("resume")}
            </Button>
            <Button variant="danger" busy={discard.state === "saving" || discard.state === "retrying"} onClick={discard.run}>
              {t("discardAndStart")}
            </Button>
            <Button variant="secondary" onClick={cancel}>
              {t("cancel")}
            </Button>
          </div>
          <p className="ui-field__hint">{t(`discardHint.${recordKind(session)}`, recordedCounts(session))}</p>
          {discard.state !== "idle" && discard.state !== "saved" && discard.pageError === null ? (
            <SaveStatus state={discard.state} label={t("discardLabel")} reason={discard.reason} onRetry={discard.retry} onDiscard={discard.discard} />
          ) : null}
          {discard.conflict ? (
            <ConflictNotice label={t("discardLabel")} latest={ts("remove.changedElsewhere")} mine={t("discardMine")} onUseLatest={discard.conflict.useLatest} onKeepMine={discard.conflict.keepMine ?? undefined} />
          ) : null}
          {discard.pageError ? <PageError kind={discard.pageError} onDismiss={discard.discard} /> : null}
        </div>
      ) : (
        <>
          {/* Finished or discarded elsewhere meanwhile: nothing blocks a new start any more. */}
          <p>{t("conflictGone")}</p>
          <div className="wk-conflict__actions">
            <Button onClick={onStart}>{t("startNow")}</Button>
            <Button variant="secondary" onClick={cancel}>
              {t("cancel")}
            </Button>
          </div>
        </>
      )}
    </Dialog>
  );
}

/**
 * The templates to start a session from: one shared row each (UI-9), the start as the row's action.
 * `headingLevel` is its read failure's title level, one below the subtitle above the list (h4 on the
 * Workouts day under its h3, h5 on Today under its h4). `pastDay`: the row's action logs the
 * session on the screen's past day (「記録」, WK-6).
 */
export function TemplateList({
  onStart,
  busy,
  headingLevel,
  pastDay = false,
}: {
  onStart: (template: Template) => void;
  busy: boolean;
  headingLevel: 4 | 5;
  pastDay?: boolean;
}) {
  const t = useTranslations("workouts.start");
  const templates = useTemplates();
  const summary = useTemplateExercisesSummary();
  if (templates.isPending) return <Loading />;
  if (templates.isError) return <Unavailable headingLevel={headingLevel} onRetry={() => void templates.refetch()} />;
  const live = templates.data.filter((template) => !template.archived);
  if (live.length === 0) {
    return <EmptyState headingLevel={headingLevel} title={t("noTemplates")} action={{ label: t("createTemplate"), href: NEW_TEMPLATE_HREF }} />;
  }
  return (
    <List aria-label={pastDay ? t("pastTemplatesTitle") : t("templatesTitle")}>
      {live.map((template) => (
        <ListRow
          key={template.id}
          title={template.name}
          meta={template.exercises.length === 0 ? t("templateEmpty") : summary(template.exercises.map((exercise) => exercise.name))}
          actions={
            <Button
              variant="secondary"
              aria-label={pastDay ? t("pastFromTemplate", { name: template.name }) : t("fromTemplate", { name: template.name })}
              disabled={busy}
              data-start-trigger={startTrigger(template.id)}
              onClick={() => onStart(template)}
            >
              {pastDay ? t("pastFromTemplateShort") : t("fromTemplateShort")}
            </Button>
          }
        />
      ))}
    </List>
  );
}
