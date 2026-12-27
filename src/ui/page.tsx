"use client";

import { useTranslations } from "next-intl";
import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { Button } from "./button";
import { BackLink, Notice } from "./parts";
import { Loading, NotFound, Unavailable, type NotFoundProps } from "./states";

/**
 * The frame's notices slot, for parts deep in the body that report above it.
 * `undefined` outside a Page; `null` while the slot is not mounted yet.
 */
const NoticesSlot = createContext<HTMLElement | null | undefined>(undefined);

/**
 * Renders its children in the enclosing Page's notices slot (above the
 * body, in view under the title), or in place outside a Page.
 */
export function PageNotices({ children }: { children: ReactNode }) {
  const slot = useContext(NoticesSlot);
  if (slot === undefined) return <>{children}</>;
  return slot ? createPortal(children, slot) : null;
}

/** A notice the app frame gives every screen (the area's first-visit hint), placed under the screen's title row. */
const FrameNotice = createContext<ReactNode>(null);

/** Gives the screens below the frame's notice (`FrameNotices` places it). */
export function FrameNoticeProvider({ notice, children }: { notice: ReactNode; children: ReactNode }) {
  return <FrameNotice.Provider value={notice}>{children}</FrameNotice.Provider>;
}

function FrameNoticeContent() {
  return <>{useContext(FrameNotice)}</>;
}

/**
 * The frame's notice, in the frame order (DESIGN.md: title row, then
 * notices): `Page` places it first in its notices slot; a screen with its
 * own layout (Today, the day screens, Progress) places this right under its
 * title row, in its own grid (it takes no room while there is no notice).
 */
export function FrameNotices() {
  return (
    <div className="ui-frame-notices">
      <FrameNoticeContent />
    </div>
  );
}

export type PageProps = {
  /** The way back to the page above (UI-3 wording): a detail, edit or new page has one, a top page does not. */
  back?: { href: string; label: ReactNode };
  title: ReactNode;
  /** One line under the title: badges, a date. */
  meta?: ReactNode;
  /** The screen's one primary action, a `FloatingAction` (it floats above the bottom navigation on a phone). */
  primary?: ReactNode;
  /** At most one secondary action next to the primary one. */
  secondary?: ReactNode;
  /** Refused changes and conflicts that belong to no input, above the body. */
  notices?: ReactNode;
  /** An optional action bar after the body (a `FormSubmitBar`: sticky on a phone). */
  bar?: ReactNode;
  /** UI-7: "form" for a new, detail or edit page: one column at most 720px wide. */
  layout?: "form";
  children: ReactNode;
};

/**
 * UI-4: the frame of every list, detail and edit screen. The area's own
 * navigation comes first from the area layout; then, in this order, the back
 * link, the title row (title and meta on the left, secondary and primary
 * action on the right), notices, the body and an optional bar. Every screen
 * gets the same spacing from it, so titles sit at the same place. The
 * session, Today and the day screens have their own layout (UX-1) and leave
 * it out.
 */
export function Page({ back, title, meta, primary, secondary, notices, bar, layout, children }: PageProps) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  return (
    <NoticesSlot.Provider value={slot}>
    <div className={layout === "form" ? "ui-page ui-page--form" : "ui-page"}>
      {back ? <BackLink href={back.href}>{back.label}</BackLink> : null}
      <header className="ui-page__header">
        <div className="ui-page__heading">
          <h1 className="ui-page-title ui-page__title">{title}</h1>
          {meta ? <div className="ui-page__meta">{meta}</div> : null}
        </div>
        {primary || secondary ? (
          <div className="ui-page__actions">
            {secondary}
            {primary}
          </div>
        ) : null}
      </header>
      <div className="ui-page__notices" ref={setSlot}>
        <FrameNoticeContent />
        {notices}
      </div>
      <div className="ui-page__body">{children}</div>
      {bar ? <div className="ui-page__bar">{bar}</div> : null}
    </div>
    </NoticesSlot.Provider>
  );
}

/** The parts of a TanStack query a read surface needs; `null` data is the API's 404 (not found). */
export type ResourceQuery<T> = {
  data: T | null | undefined;
  isPending: boolean;
  isError: boolean;
  refetch: () => unknown;
};

export type ResourceViewProps<T> = {
  query: ResourceQuery<T>;
  /** What a `null` answer shows: the standard not-found with the way back to the list. */
  notFound?: NotFoundProps;
  loadingLabel?: ReactNode;
  /** The level of the Unavailable / NotFound heading: under the page title (2) or inside a card (3). */
  headingLevel?: 2 | 3 | 4;
  children: (data: T) => ReactNode;
};

/**
 * UI-4: the read states of one resource. Loading while the first read is on
 * its way; the shared Unavailable with a retry when it failed; the standard
 * not-found for a 404 (unknown and other users' ids alike, spec 4.2); else
 * the data. A failed re-fetch never takes away what is shown (input on the
 * screen stays, spec 13): the data stays, a short notice with the retry goes
 * to the frame's notices slot, in view under the title, and a live region
 * mounted with the data announces it.
 */
export function ResourceView<T>({ query, notFound, loadingLabel, headingLevel, children }: ResourceViewProps<T>) {
  const t = useTranslations("resourceView");
  const tUi = useTranslations("ui");
  const retry = () => void query.refetch();
  if (query.isPending) return <Loading label={loadingLabel} />;
  if (query.data === undefined) return <Unavailable onRetry={retry} headingLevel={headingLevel} />;
  const stale = query.isError;
  return (
    <>
      {/* Mounted with the data and empty until a re-fetch fails, so the change is announced (lessons). */}
      <p className="sr-only" role="status">
        {stale ? t("staleTitle") : ""}
      </p>
      {stale ? (
        <PageNotices>
          <Notice
            tone="alert"
            title={t("staleTitle")}
            className="ui-resource-stale"
            action={
              <Button variant="secondary" onClick={retry}>
                {tUi("retry")}
              </Button>
            }
          >
            {t("staleBody")}
          </Notice>
        </PageNotices>
      ) : null}
      {query.data === null ? notFound ? <NotFound {...notFound} headingLevel={notFound.headingLevel ?? headingLevel} /> : <Unavailable onRetry={retry} headingLevel={headingLevel} /> : children(query.data)}
    </>
  );
}
