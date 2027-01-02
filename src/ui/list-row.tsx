"use client";

import Link from "next/link";
import { useId, type HTMLAttributes, type LiHTMLAttributes, type ReactNode } from "react";

import { Icon } from "./icons";

/*
 * UI-5 (audit P2): one row anatomy for every list of the app — the catalogs,
 * templates, menus, history, the workout day, meal entries and body records.
 * The row draws itself (padding, radius, surface); a feature fills its slots
 * and never restyles it (src/ui/style-contract.test.ts).
 */

export type ListProps = HTMLAttributes<HTMLUListElement | HTMLOListElement> & {
  /** An `ol` when the order means something (a day's sessions in time order). */
  ordered?: boolean;
  /** Two columns from 1024px (the catalogs, templates, menus and history). */
  columns?: 1 | 2;
};

/** The bare list that holds `ListRow`s (no bullets, one gap). */
export function List({ ordered = false, columns = 1, className, ...rest }: ListProps) {
  const Tag = ordered ? "ol" : "ul";
  return <Tag {...rest} className={["ui-list", columns === 2 && "ui-list--columns", className].filter(Boolean).join(" ")} />;
}

export type ListItemProps = LiHTMLAttributes<HTMLLIElement> & {
  /** The user just added this item in this tab (as ListRow `entered`). */
  entered?: boolean;
  /** The user just removed this item (as ListRow `leaving`). */
  leaving?: boolean;
};

/**
 * An item of a list whose content keeps its own anatomy (the live session's exercise cards and set
 * rows, UX-1; the item editors of a template or menu form): no row look of its own, but it enters and
 * leaves as a ListRow does (DESIGN.md Motion). Mark it from `useListPresence` (`src/ui/list-presence.ts`).
 */
export function ListItem({ entered = false, leaving = false, className, ...rest }: ListItemProps) {
  return <li {...rest} className={["ui-list-item", className].filter(Boolean).join(" ")} data-entered={entered ? "" : undefined} data-leaving={leaving ? "" : undefined} inert={leaving || undefined} />;
}

export type ListRowProps = Omit<LiHTMLAttributes<HTMLLIElement>, "title"> & {
  /** The name line: what the row is (a name, or the date of a record). */
  title: ReactNode;
  /** A heading for the title of a row that is not itself a link (the date of a record, a session in the history). */
  titleAs?: "span" | "h2" | "h3";
  /** A short trailing figure on the name line (kcal, duration) or the word for what the row opens. */
  aside?: ReactNode;
  /** The aside is the word for what the row opens (「開く」), not a figure: drawn quieter, with a trailing chevron. */
  asideAction?: boolean;
  /**
   * A row that opens a page and needs no word for it (the Settings categories, DESIGN-6): the chevron alone at the end
   * of the name line, drawn as the action aside's (same icon and class), hidden from the accessible name.
   */
  chevron?: boolean;
  /** Muted lines under the name (category · equipment, amount · PFC); several lines as an array. */
  meta?: ReactNode | ReactNode[];
  /** Status chips in words (`Badge`s), under the meta. */
  badges?: ReactNode;
  /** The main part is a link to what the row opens. */
  href?: string;
  prefetch?: boolean;
  /** The main part is a button that hands the item to the caller (a picker). */
  onSelect?: () => void;
  /** The target's accessible name when it is not its whole text (it contains the visible title, WCAG 2.5.3). */
  targetLabel?: string;
  /** Name the target by the title alone; the meta lines and badges become its description. */
  nameByTitle?: boolean;
  /** Ids of content that describes the target from outside it (totals in the body). */
  targetDescribedBy?: string;
  /** Content under the main part that belongs to the item (the nutrients on demand, totals). */
  body?: ReactNode;
  /** A list inside the row (the exercises of a history session). */
  nested?: ReactNode;
  /** The row's secondary actions: outlined buttons, in one row at the end, under the content. */
  actions?: ReactNode;
  /**
   * A record row (a body record, a meal entry): once the row is 28rem wide, its actions sit at the end of its
   * name and meta lines instead of a row of their own under them, so the row is about half as tall (FIX-32).
   */
  inlineActions?: boolean;
  /** Live regions and state lines of the row's saves (mounted before any text goes in). */
  status?: ReactNode;
  /** An inline form an action opened, under the action that opened it. */
  editor?: ReactNode;
  /** `pending`: an add not sent yet (no record exists). */
  tone?: "pending";
  /**
   * The user just added this row in this tab: it fades in and rises 4px (DESIGN.md Motion). Never set
   * on first render, a re-fetch or a cache restore (M6).
   */
  entered?: boolean;
  /** The user just removed this row: it fades out; unmount it with `afterExit` (`src/ui/motion.ts`). */
  leaving?: boolean;
  /** Dialogs of the row (they take no room while closed). */
  children?: ReactNode;
};

/**
 * One row: the main part (name line with an optional trailing figure, muted
 * meta lines, badges) — the whole row is a link or a button when it opens or
 * picks something and nothing else follows — then an optional body, nested
 * list, actions, status and editor, in that order.
 */
export function ListRow({
  title,
  titleAs = "span",
  aside,
  asideAction = false,
  chevron = false,
  meta,
  badges,
  href,
  prefetch,
  onSelect,
  targetLabel,
  nameByTitle = false,
  targetDescribedBy,
  body,
  nested,
  actions,
  inlineActions = false,
  status,
  editor,
  tone,
  entered = false,
  leaving = false,
  className,
  children,
  ...rest
}: ListRowProps) {
  const id = useId();
  const lines = meta === undefined || meta === null ? [] : Array.isArray(meta) ? meta.filter((line) => line !== null && line !== undefined && line !== false) : [meta];
  const titleId = `${id}-title`;
  const metaIds = lines.map((_, index) => `${id}-meta-${index}`);
  const badgesId = `${id}-badges`;
  const isTarget = href !== undefined || onSelect !== undefined;
  const alone = [body, nested, actions, status, editor].every((slot) => slot === undefined || slot === null || slot === false);
  const Inline = isTarget ? "span" : "div";
  const Title = isTarget ? "span" : titleAs;

  const content = (
    <>
      {/* The chevron alone stays on the title's first line, however long the title (NEWS-2). */}
      <Inline className={chevron && (aside === undefined || aside === null) ? "ui-list-row__head ui-list-row__head--chevron" : "ui-list-row__head"}>
        <Title className="ui-list-row__title" id={titleId}>
          {title}
        </Title>
        {aside !== undefined && aside !== null ? (
          <span className={asideAction ? "ui-list-row__aside ui-list-row__aside--action" : "ui-list-row__aside"}>
            {aside}
            {asideAction ? <Icon name="chevron" className="ui-list-row__chevron" width={16} height={16} /> : null}
          </span>
        ) : chevron ? (
          <span className="ui-list-row__aside ui-list-row__aside--action">
            <Icon name="chevron" className="ui-list-row__chevron" width={16} height={16} />
          </span>
        ) : null}
      </Inline>
      {lines.map((line, index) => (
        <span key={index} className="ui-list-row__meta" id={metaIds[index]}>
          {line}
        </span>
      ))}
      {badges ? (
        <span className="ui-list-row__badges" id={badgesId}>
          {badges}
        </span>
      ) : null}
    </>
  );
  const describedBy = [...(nameByTitle ? [...metaIds, ...(badges ? [badgesId] : [])] : []), ...(targetDescribedBy ? [targetDescribedBy] : [])].join(" ") || undefined;
  const naming = nameByTitle ? { "aria-labelledby": titleId, "aria-describedby": describedBy } : { "aria-label": targetLabel, "aria-describedby": describedBy };
  const targetClass = ["ui-list-row__main", "ui-list-row__target", alone && "ui-list-row__target--alone"].filter(Boolean).join(" ");

  return (
    <li
      {...rest}
      className={["ui-list-row", tone && `ui-list-row--${tone}`, inlineActions && actions && "ui-list-row--inline-actions", className].filter(Boolean).join(" ")}
      data-entered={entered ? "" : undefined}
      data-leaving={leaving ? "" : undefined}
      inert={leaving || undefined}
    >
      {href !== undefined ? (
        <Link className={targetClass} href={href} prefetch={prefetch} {...naming}>
          {content}
        </Link>
      ) : onSelect !== undefined ? (
        <button type="button" className={targetClass} onClick={onSelect} {...naming}>
          {content}
        </button>
      ) : (
        <div className="ui-list-row__main">{content}</div>
      )}
      {body ? <div className="ui-list-row__body">{body}</div> : null}
      {nested ? <div className="ui-list-row__nested">{nested}</div> : null}
      {actions ? <div className="ui-list-row__actions">{actions}</div> : null}
      {status ? <div className="ui-list-row__status">{status}</div> : null}
      {editor ? <div className="ui-list-row__editor">{editor}</div> : null}
      {children}
    </li>
  );
}
