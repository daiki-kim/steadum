import { useId, type HTMLAttributes, type ReactNode, type Ref } from "react";

export type CardProps = Omit<HTMLAttributes<HTMLElement>, "title"> & {
  title?: ReactNode;
  /**
   * Expose the card as a landmark region named by its title. Off by default:
   * most cards are sections of one screen, and a landmark per card would bury
   * the page's own landmarks in the screen-reader list.
   */
  region?: boolean;
  headingLevel?: 2 | 3 | 4;
  ref?: Ref<HTMLElement>;
  /** A panel of DESIGN.md (10px radius, 24px padding: `--radius-panel`) instead of a card (8px radius, `--radius-card`). */
  feature?: boolean;
};

/** A tonal surface without a border (DESIGN.md Creative direction). */
export function Card({ title, region = false, headingLevel = 2, feature = false, className, children, ...rest }: CardProps) {
  const titleId = useId();
  const Heading = `h${headingLevel}` as const;
  const classes = ["ui-card", feature && "ui-card--feature", className].filter(Boolean).join(" ");
  return (
    <section {...rest} className={classes} aria-labelledby={region && title ? titleId : undefined}>
      {title ? (
        <Heading className="ui-card__title" id={titleId}>
          {title}
        </Heading>
      ) : null}
      {children}
    </section>
  );
}
