// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { TextBlocks } from "./text-blocks";

/** The rendered tree as tag names and text, so a test reads what the reader gets. */
function shape(element: Element): unknown {
  return [...element.childNodes].map((node) =>
    node.nodeType === Node.TEXT_NODE ? node.textContent : [(node as Element).tagName.toLowerCase(), shape(node as Element)],
  );
}

function blocks(text: string) {
  const { container } = render(<TextBlocks text={text} />);
  return container.firstElementChild!;
}

describe("TextBlocks (DESIGN-9 §3.6)", () => {
  it("starts a paragraph at a blank line and joins the lines of one paragraph with a line break", () => {
    const root = blocks("一行目\n二行目\n\n次の段落");
    expect(root).toHaveClass("ui-text-blocks");
    expect(shape(root)).toEqual([
      ["p", ["一行目", ["br", []], "二行目"]],
      ["p", ["次の段落"]],
    ]);
  });

  it("treats blank lines made of spaces and CRLF line ends like plain blank lines, and drops empty blocks", () => {
    expect(shape(blocks("\r\n\r\nA\r\nB\r\n   \r\nC\n\n\n\n"))).toEqual([
      ["p", ["A", ["br", []], "B"]],
      ["p", ["C"]],
    ]);
  });

  it("makes consecutive lines that start with a hyphen and a space one bulleted list, after the paragraph lines before them", () => {
    expect(shape(blocks("変更点\n- 読み方で検索\n- 目安量を追加\n続き"))).toEqual([
      ["p", ["変更点"]],
      ["ul", [["li", ["読み方で検索"]], ["li", ["目安量を追加"]]]],
      ["p", ["続き"]],
    ]);
  });

  it("keeps a hyphen without a space, or inside a line, as text", () => {
    expect(shape(blocks("-5kg\n体重 - 目標"))).toEqual([["p", ["-5kg", ["br", []], "体重 - 目標"]]]);
  });

  it("links a bare https URL in the same tab with noreferrer, leaving the punctuation and Japanese text around it outside", () => {
    const root = blocks("詳しくは https://example.com/help?q=1 を参照(https://example.com/a)。\n- 一覧: https://example.com/list.");
    const links = [...root.querySelectorAll("a")];
    expect(links.map((a) => [a.getAttribute("href"), a.textContent, a.getAttribute("rel"), a.getAttribute("target")])).toEqual([
      ["https://example.com/help?q=1", "https://example.com/help?q=1", "noreferrer", null],
      ["https://example.com/a", "https://example.com/a", "noreferrer", null],
      ["https://example.com/list", "https://example.com/list", "noreferrer", null],
    ]);
    expect(root.querySelector("p")!.textContent).toBe("詳しくは https://example.com/help?q=1 を参照(https://example.com/a)。");
    expect(root.querySelector("li")!.textContent).toBe("一覧: https://example.com/list.");
  });

  it("links a URL that runs straight into Japanese text only up to where the URL characters end", () => {
    const root = blocks("https://example.com/newsをご覧ください");
    expect(root.querySelector("a")!.getAttribute("href")).toBe("https://example.com/news");
    expect(root.textContent).toBe("https://example.com/newsをご覧ください");
  });

  it("links no other scheme", () => {
    const root = blocks("http://example.com javascript:alert(1) mailto:a@example.com ftp://example.com //example.com");
    expect(root.querySelectorAll("a")).toHaveLength(0);
    expect(root.textContent).toBe("http://example.com javascript:alert(1) mailto:a@example.com ftp://example.com //example.com");
  });

  it("shows markup as the characters typed and creates no element from it", () => {
    const text = '<img src=x onerror=alert(1)> <script>alert(1)</script> <a href="https://x.example">x</a> **太字** # 見出し `code`';
    const root = blocks(text);
    expect(root.querySelectorAll("img, script, strong, em, h1, code")).toHaveLength(0);
    // The only link is the bare URL inside the quoted attribute; the tag around it stays text.
    expect([...root.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["https://x.example"]);
    expect(root.textContent).toBe(text);
    expect(root.innerHTML).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("renders nothing inside for empty text", () => {
    expect(blocks("").childNodes).toHaveLength(0);
    expect(blocks("\n\n  \n").childNodes).toHaveLength(0);
  });

  it("marks the language of the text when asked (a Japanese fallback inside an English page)", () => {
    const { container } = render(<TextBlocks text="本文" lang="ja" />);
    expect(container.firstElementChild).toHaveAttribute("lang", "ja");
  });
});
