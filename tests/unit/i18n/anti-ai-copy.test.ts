import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * The mechanical anti-AI copy rules (STYLE-3, PO 2026-12-26) over every file under messages/**,
 * both locales: no emoji (AI-11), no chatty or cheerleading words (AI-17), no exclamation marks
 * (AI-19). Tone beyond these words is judged from screenshots.
 */
const root = fileURLToPath(new URL("../../../", import.meta.url));
const files = execFileSync("git", ["ls-files", "messages"], { cwd: root, encoding: "utf8" })
  .split("\n")
  .filter((file) => file.endsWith(".json"));

type Message = { file: string; key: string; text: string };

function leaves(file: string, value: unknown, prefix = ""): Message[] {
  if (typeof value === "string") return [{ file, key: prefix, text: value }];
  if (value && typeof value === "object") return Object.entries(value).flatMap(([key, child]) => leaves(file, child, prefix ? `${prefix}.${key}` : key));
  return [];
}
const messages = files.flatMap((file) => leaves(file, JSON.parse(readFileSync(`${root}/${file}`, "utf8"))));
const where = ({ file, key, text }: Message) => `${file} ${key}: ${text}`;
const one = (text: string): Message[] => [{ file: "messages/en/x.json", key: "x", text }];

/** AI-11: a pictograph, an emoji presentation selector, a keycap or a flag. The plain marks ✓ and × are text, not emoji. */
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u{FE0F}|\u{20E3}/u;
const withEmoji = (list: Message[]) => list.filter(({ text }) => EMOJI.test(text)).map(where);

/** AI-17: cheerleading and filler, in both languages (English matched from a word start, any case: "unlock" catches "unlocked"). */
const BANNED_EN = ["welcome back", "oops", "seamless", "seamlessly", "effortless", "effortlessly", "unlock", "supercharge", "journey", "let's", "let’s", "crush it", "great job", "awesome", "amazing"];
const BANNED_JA = ["旅", "しましょう！", "おかえりなさい", "おっと", "シームレス", "頑張りましょう", "素晴らしい"];
const bannedPattern = new RegExp(
  [...BANNED_EN.map((word) => `(?<![a-z])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), ...BANNED_JA].join("|"),
  "iu",
);
const withBannedWords = (list: Message[]) => list.filter(({ text }) => bannedPattern.test(text)).map(where);

/** AI-19: no exclamation mark, half or full width. A message that is only a state mark (`!`) is a symbol, not copy. */
const STATE_MARKS = new Set(["!", "✓", "×"]);
const withExclamation = (list: Message[]) => list.filter(({ text }) => !STATE_MARKS.has(text.trim()) && /[!！]/.test(text)).map(where);

/**
 * One sentence per display in the first-run intro and its samples (ONB-4, copy guidelines): no 「。」 followed
 * by more text in Japanese, no sentence end followed by another sentence in English.
 */
const isIntro = ({ file, key }: Message) => /^messages\/(ja|en)\/onboardingTry\.json$/.test(file) || (/^messages\/(ja|en)\/onboarding\.json$/.test(file) && key.startsWith("flow."));
const withTwoSentences = (list: Message[]) => list.filter(({ text }) => /。\s*\S/u.test(text) || /[.?!]\s+\S/.test(text)).map(where);

describe("anti-AI copy rules over messages/**", () => {
  it("writes one sentence per display in the intro and its samples (ONB-4)", () => {
    const intro = messages.filter(isIntro);
    expect(intro.length).toBeGreaterThan(20);
    expect(withTwoSentences(intro)).toEqual([]);
  });

  it("catches two sentences in ja and en, and passes one", () => {
    expect(withTwoSentences(one("記録します。続けられます"))).toHaveLength(1);
    expect(withTwoSentences(one("Log a set. Then a meal."))).toHaveLength(1);
    expect(withTwoSentences(one("記録が多い日ほど濃くなります"))).toEqual([]);
    expect(withTwoSentences(one("Sample only, nothing is saved."))).toEqual([]);
  });

  it("reads both catalogs and every feature file of both locales", () => {
    expect(files).toContain("messages/ja.json");
    expect(files).toContain("messages/en.json");
    expect(files.filter((file) => file.startsWith("messages/ja/")).length).toBeGreaterThan(20);
    expect(files.filter((file) => file.startsWith("messages/ja/")).map((file) => file.slice(12))).toEqual(
      files.filter((file) => file.startsWith("messages/en/")).map((file) => file.slice(12)),
    );
    expect(messages.length).toBeGreaterThan(1000);
  });

  it("has no emoji (AI-11)", () => {
    expect(withEmoji(messages)).toEqual([]);
  });

  it("catches an emoji, a flag and a keycap, and passes the ✓ and × marks (AI-11)", () => {
    for (const text of ["Welcome 👋", "Streak 🔥", "Strong 💪", "Done 🎉", "New ✨", "Go 🚀", "Saved ✔️", "Japan 🇯🇵", "1️⃣ set"]) {
      expect(withEmoji(one(text)), text).toHaveLength(1);
    }
    expect(withEmoji(one("✓ Saved"))).toEqual([]);
    expect(withEmoji(one("3 × 10 kg"))).toEqual([]);
    expect(withEmoji(one("{count} sets → 2 sets"))).toEqual([]);
  });

  it("uses no cheerleading or filler word in ja or en (AI-17)", () => {
    expect(withBannedWords(messages)).toEqual([]);
  });

  it("catches every banned word in any case, and passes a word that only contains one (AI-17)", () => {
    for (const word of [...BANNED_EN, ...BANNED_JA]) {
      expect(withBannedWords(one(`x ${word} y`)), word).toHaveLength(1);
      expect(withBannedWords(one(word.toUpperCase())), word).toHaveLength(1);
    }
    expect(withBannedWords(one("Seamlessly sync your workouts"))).toHaveLength(1);
    expect(withBannedWords(one("Unlocked a new record"))).toHaveLength(1);
    expect(withBannedWords(one("Troops"))).toEqual([]);
    expect(withBannedWords(one("Oops! Something went wrong"))).toHaveLength(1);
    expect(withBannedWords(one("トレーニングの旅を始めよう"))).toHaveLength(1);
    expect(withBannedWords(one("記録しましょう！"))).toHaveLength(1);
    expect(withBannedWords(one("Couldn't save"))).toEqual([]);
    expect(withBannedWords(one("保存しました"))).toEqual([]);
  });

  it("has no exclamation mark in ja or en copy (AI-19)", () => {
    expect(withExclamation(messages)).toEqual([]);
  });

  it("catches a half- and a full-width exclamation mark, and passes a lone state mark (AI-19)", () => {
    expect(withExclamation(one("Great work!"))).toHaveLength(1);
    expect(withExclamation(one("保存しました！"))).toHaveLength(1);
    expect(withExclamation(one("{count, plural, one {# set!} other {# sets}}"))).toHaveLength(1);
    expect(withExclamation(one("!"))).toEqual([]);
    expect(withExclamation(one("Saved"))).toEqual([]);
  });
});
