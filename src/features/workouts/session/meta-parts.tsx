import { Fragment } from "react";

import "./session.css";

/**
 * A meta line of parts joined by " · " that breaks only between parts: each
 * part ("本番 2 セット", "2 working sets", "有酸素 40:15") stays on one line
 * (WK-5 design review: no break inside a count at 320px).
 */
/** A no-break space keeps the dot at the end of a line, never at the start of the next. */
const SEPARATOR = "\u00a0· ";

export function MetaParts({ parts }: { parts: ReadonlyArray<string | null> }) {
  const shown = parts.filter((part): part is string => part !== null);
  return (
    <>
      {shown.map((part, index) => (
        <Fragment key={index}>
          {index > 0 ? SEPARATOR : null}
          <span className="wk-meta-part">{part}</span>
        </Fragment>
      ))}
    </>
  );
}
