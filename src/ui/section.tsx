import { useId, type HTMLAttributes, type ReactNode } from "react";

export type SectionProps = Omit<HTMLAttributes<HTMLElement>, "title"> & {
  /** The group's short heading (an h2: the page title is the h1, the cards' titles are h3). */
  title: ReactNode;
  /** A control for the whole group (a period selector), in the header row after the title. */
  actions?: ReactNode;
};

/**
 * A group of cards on a dashboard screen (Today, Progress; UI-8): a region named
 * by its h2, a header row holding the title and an optional group-wide control,
 * then the cards. The cards are direct children, so a screen can lay them out in
 * its own grid.
 */
export function Section({ title, actions, className, children, ...rest }: SectionProps) {
  const titleId = useId();
  return (
    <section {...rest} className={["ui-section", className].filter(Boolean).join(" ")} aria-labelledby={titleId}>
      <div className="ui-section__head">
        <h2 className="ui-section__title" id={titleId}>
          {title}
        </h2>
        {actions ? <div className="ui-section__actions">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}
