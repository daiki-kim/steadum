"use client";

import type { ReactNode } from "react";

import { BackLink } from "./parts";
import { Loading, NotFound, Unavailable, type NotFoundProps } from "./states";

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
export function Page({ back, title, meta, primary, secondary, notices, bar, children }: PageProps) {
  return (
    <div className="ui-page">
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
      <div className="ui-page__notices">{notices}</div>
      <div className="ui-page__body">{children}</div>
      {bar ? <div className="ui-page__bar">{bar}</div> : null}
    </div>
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
  children: (data: T) => ReactNode;
};

/**
 * UI-4: the read states of one resource. Loading while the first read is on
 * its way; the shared Unavailable with a retry when it failed; the standard
 * not-found for a 404 (unknown and other users' ids alike, spec 4.2); else
 * the data. A failed re-fetch never takes away what is shown (input on the
 * screen stays, spec 13): the data stays and the Unavailable with its retry
 * comes below it (B-040).
 */
export function ResourceView<T>({ query, notFound, loadingLabel, children }: ResourceViewProps<T>) {
  const retry = () => void query.refetch();
  if (query.isPending) return <Loading label={loadingLabel} />;
  if (query.data === undefined) return <Unavailable onRetry={retry} />;
  return (
    <>
      {query.data === null ? notFound ? <NotFound {...notFound} /> : <Unavailable onRetry={retry} /> : children(query.data)}
      {query.isError ? <Unavailable onRetry={retry} /> : null}
    </>
  );
}
