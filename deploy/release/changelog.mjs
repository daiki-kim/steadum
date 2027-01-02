#!/usr/bin/env node
// changelog.mjs — the user-facing release notes (CHANGELOG-1). The one parser
// of the notes file written for "make tag" and of the release tag messages,
// so what tag.sh accepts is exactly what the image build can read. Node, no
// dependencies (runs on the operator's machine and on the release runner).
//
//   changelog.mjs --check FILE            validate a notes file; print its
//                                          blocks as the app shows them
//   changelog.mjs --message TAG FILE      print the tag message: TAG, a blank
//                                          line, then the blocks
//   changelog.mjs --repo DIR --out FILE   write the changelog baked into the
//                                          image: [{ version, date, ja, en }]
//                                          for every annotated vX.Y.Z tag
//                                          merged into HEAD whose message
//                                          carries a [ja] block, newest version
//                                          first, at most 100
//   changelog.mjs --release-notes TAG --repo DIR
//                                          print the "In-app changelog"
//                                          section of TAG's GitHub Release
//
// A notes file is plain UTF-8 text in blocks: a line "[ja]" (required) and a
// line "[en]" (optional; the app shows ja when it is missing), each followed
// by its text. Refused: any other block, a block written twice, text before
// the first block, an empty block, more than 2000 characters in a block, "<"
// followed by a letter, "/" or "!" (HTML is refused at the source), a CR, a
// NUL or another control character (tab excepted), and bytes that are not
// UTF-8. Lines keep their text; trailing spaces and the blank lines around a
// block are dropped.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const BLOCKS = ["ja", "en"];
const MAX_CHARACTERS = 2000;
const MAX_VERSIONS = 100;
const RELEASE_TAG = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const BOM = String.fromCodePoint(0xfeff);
const BACKQUOTE = String.fromCharCode(96);

class NotesError extends Error {}

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

/** The blocks of a notes text or tag message body: { ja, en | null }. Throws NotesError. */
export function parseNotes(input) {
  let text = input;
  if (typeof input !== "string") {
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(input);
    } catch {
      throw new NotesError("the file is not UTF-8 text");
    }
  }
  if (text.startsWith(BOM)) text = text.slice(1);
  if (text.includes("\r")) throw new NotesError("the text contains a CR (save it with LF line endings)");
  if (text.includes("\0")) throw new NotesError("the text contains a NUL byte");
  const control = /[\x01-\x08\x0b-\x1f\x7f]/.exec(text);
  if (control) throw new NotesError(`line ${lineOf(text, control.index)}: the text contains a control character`);

  const blocks = new Map();
  let current = null;
  text.split("\n").forEach((raw, index) => {
    const line = raw.replace(/[ \t]+$/, "");
    const header = /^\[([^\]]*)\]$/.exec(line);
    if (header) {
      const name = header[1];
      if (!BLOCKS.includes(name)) throw new NotesError(`line ${index + 1}: unknown block [${name}] (only [ja] and [en])`);
      if (blocks.has(name)) throw new NotesError(`line ${index + 1}: [${name}] appears twice`);
      current = [];
      blocks.set(name, current);
      return;
    }
    if (current === null) {
      if (line !== "") throw new NotesError(`line ${index + 1}: text before the first block (start with a line [ja])`);
      return;
    }
    const html = /<[A-Za-z/!]/.exec(line);
    if (html) throw new NotesError(`line ${index + 1}: HTML is not allowed ("${line.slice(html.index, html.index + 12)}"); write plain text`);
    current.push(line);
  });

  const result = { ja: null, en: null };
  for (const name of BLOCKS) {
    const lines = blocks.get(name);
    if (lines === undefined) continue;
    while (lines.length > 0 && lines[0] === "") lines.shift();
    while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    const body = lines.join("\n");
    if (body === "") {
      throw new NotesError(
        name === "ja" ? "[ja] is empty" : "[en] is empty; write the English text or remove the [en] line (the app then shows ja)",
      );
    }
    const characters = [...body].length;
    if (characters > MAX_CHARACTERS) throw new NotesError(`[${name}] has ${characters} characters (at most ${MAX_CHARACTERS})`);
    result[name] = body;
  }
  if (result.ja === null) throw new NotesError("[ja] is missing (the Japanese block is required)");
  return result;
}

/** The blocks as written into a tag message. */
function formatBlocks({ ja, en }) {
  return `[ja]\n${ja}\n` + (en === null ? "" : `\n[en]\n${en}\n`);
}

/** The blocks as the app shows them (what tag.sh asks about). */
function preview({ ja, en }) {
  return `[ja]\n${ja}\n\n[en]\n${en ?? "(none: English readers see the Japanese text)"}\n`;
}

function compareVersions(a, b) {
  const x = RELEASE_TAG.exec(a).slice(1).map(Number);
  const y = RELEASE_TAG.exec(b).slice(1).map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

function git(repo, args) {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}

/**
 * The tag REF: undefined when it does not exist, null when it is lightweight
 * (or an annotated tag of something other than a commit), else its tagger
 * date, subject and body (a signature is not part of the body).
 */
function readTag(repo, ref) {
  const out = git(repo, [
    "for-each-ref",
    "--format=%(objecttype)%00%(*objecttype)%00%(taggerdate:iso-strict)%00%(contents:subject)%00%(contents:body)",
    ref,
  ]);
  if (out === "") return undefined;
  const [type, target, date, subject, body] = out.replace(/\n$/, "").split("\0");
  if (type !== "tag" || target !== "commit") return null;
  return { date, subject, body: body ?? "" };
}

/** The notes of tag NAME: null when its message is the version alone. Throws NotesError. */
function tagNotes(name, tag) {
  if (tag.subject !== name) throw new NotesError(`the message subject is "${tag.subject}", not ${name}`);
  if (tag.body.trim() === "") return null;
  return parseNotes(tag.body);
}

export function buildChangelog(repo, warn = () => {}) {
  const names = git(repo, ["for-each-ref", "--merged", "HEAD", "--format=%(refname:strip=2)", "refs/tags/v*"])
    .split("\n")
    .filter((name) => RELEASE_TAG.test(name));
  const entries = [];
  for (const name of names) {
    const tag = readTag(repo, `refs/tags/${name}`);
    if (!tag) continue; // lightweight (v0.1.0..v0.1.3 and older): no notes
    let notes;
    try {
      notes = tagNotes(name, tag);
    } catch (error) {
      if (!(error instanceof NotesError)) throw error;
      // Tags cannot be edited: one bad tag must not stop every later build.
      warn(`${name} left out: ${error.message}`);
      continue;
    }
    if (notes === null) continue;
    entries.push({ version: name, date: new Date(tag.date).toISOString(), ja: notes.ja, en: notes.en });
  }
  entries.sort((a, b) => compareVersions(b.version, a.version));
  return entries.slice(0, MAX_VERSIONS);
}

function releaseNotes(repo, name) {
  const tag = readTag(repo, `refs/tags/${name}`);
  if (tag === undefined) throw new NotesError(`tag ${name} does not exist`);
  if (tag === null) throw new NotesError(`${name} is not an annotated tag`);
  const notes = tagNotes(name, tag);
  if (notes === null) return "## In-app changelog\n\nNo user-facing notes.\n";
  const text = formatBlocks(notes);
  // A fence longer than any run of backquotes in the notes, so none closes it.
  const runs = text.match(new RegExp(`${BACKQUOTE}+`, "g")) ?? [];
  const fence = BACKQUOTE.repeat(Math.max(3, ...runs.map((run) => run.length + 1)));
  return `## In-app changelog\n\n${fence}text\n${text}${fence}\n`;
}

function main(argv) {
  const fail = (message) => {
    process.stderr.write(`changelog: ERROR: ${message}\n`);
    process.exit(1);
  };
  const readNotes = (file) => {
    let bytes;
    try {
      bytes = readFileSync(file);
    } catch {
      fail(`${file} is missing or unreadable`);
    }
    try {
      return parseNotes(bytes);
    } catch (error) {
      if (error instanceof NotesError) fail(`${file}: ${error.message}`);
      throw error;
    }
  };
  try {
    if (argv[0] === "--check" && argv.length === 2) {
      process.stdout.write(preview(readNotes(argv[1])));
    } else if (argv[0] === "--message" && argv.length === 3) {
      if (!RELEASE_TAG.test(argv[1])) fail(`the tag must be vX.Y.Z, got '${argv[1]}'`);
      process.stdout.write(`${argv[1]}\n\n${formatBlocks(readNotes(argv[2]))}`);
    } else if (argv[0] === "--repo" && argv[2] === "--out" && argv.length === 4) {
      const entries = buildChangelog(argv[1], (message) => process.stderr.write(`changelog: warning: ${message}\n`));
      writeFileSync(argv[3], `${JSON.stringify(entries, null, 2)}\n`);
      const versions = entries.map((entry) => entry.version).join(", ");
      process.stderr.write(`changelog: ${entries.length} noted release(s)${versions ? `: ${versions}` : ""}\n`);
    } else if (argv[0] === "--release-notes" && argv[2] === "--repo" && argv.length === 4) {
      process.stdout.write(releaseNotes(argv[3], argv[1]));
    } else {
      fail("usage: changelog.mjs --check FILE | --message TAG FILE | --repo DIR --out FILE | --release-notes TAG --repo DIR");
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

main(process.argv.slice(2));
