import type { ReactNode } from "react";

/**
 * A bare https URL: the URL characters of RFC 3986 only, so a URL that runs
 * straight into Japanese text (「…/newsをご覧ください」) stops where the URL does.
 */
const URL_PATTERN = /https:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g;
/** Punctuation that ends a sentence more often than a URL; a closing parenthesis only when it is unbalanced. */
const TRAILING = /[.,;:!?')\]*]$/;

function trimUrl(candidate: string): string {
  let url = candidate;
  while (TRAILING.test(url)) {
    if (url.endsWith(")") && url.split("(").length > url.split(")").length - 1) break;
    url = url.slice(0, -1);
  }
  return url;
}

/** One line as text nodes, with each bare https URL as a link. Nothing else is interpreted. */
function inline(line: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const match of line.matchAll(URL_PATTERN)) {
    const url = trimUrl(match[0]);
    if (url.length <= "https://".length) continue;
    if (match.index > at) out.push(line.slice(at, match.index));
    out.push(
      <a key={match.index} href={url} rel="noreferrer">
        {url}
      </a>,
    );
    at = match.index + url.length;
  }
  if (at < line.length) out.push(line.slice(at));
  return out;
}

type Block = { kind: "p" | "ul"; lines: string[] };

const LIST_ITEM = /^- /;

/** Paragraphs at blank lines; inside one, runs of `- ` lines become a list and the other lines a paragraph. */
function parse(text: string): Block[] {
  const blocks: Block[] = [];
  for (const chunk of text.replace(/\r\n?/g, "\n").split(/\n[ \t]*\n/)) {
    let current = null as Block | null;
    for (const line of chunk.split("\n")) {
      if (line.trim() === "") continue;
      const kind = LIST_ITEM.test(line) ? "ul" : "p";
      if (current?.kind !== kind) {
        current = { kind, lines: [] };
        blocks.push(current);
      }
      current.lines.push(kind === "ul" ? line.slice(2) : line);
    }
  }
  return blocks;
}

export type TextBlocksProps = {
  text: string;
  /** The language of the text when it differs from the page's (a Japanese fallback on an English page). */
  lang?: string;
};

/**
 * Plain text as a document (DESIGN-9, DESIGN.md News): news bodies and
 * changelog notes. A blank line starts a paragraph, lines inside one are
 * joined by a line break, lines starting with `- ` form a bulleted list, and
 * a bare https URL is a link in the same tab. Everything else is shown as
 * typed: the tree is built from text nodes only, never from HTML, so `<img …>`
 * is a string on screen and never an element.
 */
export function TextBlocks({ text, lang }: TextBlocksProps) {
  return (
    <div className="ui-text-blocks" lang={lang}>
      {parse(text).map((block, index) =>
        block.kind === "ul" ? (
          <ul key={index}>
            {block.lines.map((line, item) => (
              <li key={item}>{inline(line)}</li>
            ))}
          </ul>
        ) : (
          <p key={index}>
            {block.lines.flatMap((line, i) => (i === 0 ? inline(line) : [<br key={`br${i}`} />, ...inline(line)]))}
          </p>
        ),
      )}
    </div>
  );
}
