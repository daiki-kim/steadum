import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";

import { catalogs } from "@/i18n/messages";

/**
 * Wording that must read the same on every screen (UI-2): counts, delete
 * confirmations, validation, the unavailable and not-found states. The
 * catalogs hold every state, including dialogs and errors a screen test
 * rarely reaches, so the rules are checked here over both of them.
 */
type Catalog = (typeof catalogs)["ja"];

function leaves(value: unknown, prefix = ""): [string, string][] {
  if (typeof value === "string") return [[prefix, value]];
  if (value && typeof value === "object") return Object.entries(value).flatMap(([key, child]) => leaves(child, prefix ? `${prefix}.${key}` : key));
  return [];
}

const ja = new Map(leaves(catalogs.ja));
const en = new Map(leaves(catalogs.en));

function message(locale: "ja" | "en", key: string, values: Record<string, string | number> = {}) {
  const t = createTranslator({ locale, messages: catalogs[locale] as Catalog });
  return (t as unknown as (key: string, values: Record<string, string | number>) => string)(key, values);
}

function keysMatching(pattern: RegExp) {
  return [...ja.keys()].filter((key) => pattern.test(key));
}

describe("en counts (ICU plurals)", () => {
  const cases: [key: string, values: Record<string, number>, one: string, other: string][] = [
    // A count and its noun never break apart (no-break space, WK-5 design review).
    ["workouts.day.rowExercises", { exercises: 1 }, "1\u00a0exercise", "2\u00a0exercises"],
    ["workouts.counts.sets", { count: 1 }, "1\u00a0working set", "2\u00a0working sets"],
    ["workouts.counts.entries", { count: 1 }, "1\u00a0entry", "2\u00a0entries"],
    ["workouts.start.discardHint.sets", { sets: 1 }, "Its 1 working set is deleted too (this can't be undone)", "Its 2 working sets are deleted too (this can't be undone)"],
    ["workouts.start.discardHint.entries", { entries: 1 }, "Its 1 entry is deleted too (this can't be undone)", "Its 2 entries are deleted too (this can't be undone)"],
    ["workouts.start.discardHint.both", { sets: 1, entries: 1 }, "Its 1 working set and 1 entry are deleted too (this can't be undone)", "Its 2 working sets and 2 entries are deleted too (this can't be undone)"],
    ["workouts.session.exercise.deleteBody", { count: 1 }, "Its 1 recorded set is deleted too (this can't be undone)", "Its 2 recorded sets are deleted too (this can't be undone)"],
    ["workouts.session.complete.blockedTitle", { count: 1 }, "1 unsent change", "2 unsent changes"],
    ["workouts.session.remove.body.sets", { sets: 1 }, "Its 1 working set is deleted too (this can't be undone)", "Its 2 working sets are deleted too (this can't be undone)"],
    ["workouts.session.remove.body.entries", { entries: 1 }, "Its 1 entry is deleted too (this can't be undone)", "Its 2 entries are deleted too (this can't be undone)"],
    ["workouts.session.remove.body.both", { sets: 1, entries: 1 }, "Its 1 working set and 1 entry are deleted too (this can't be undone)", "Its 2 working sets and 2 entries are deleted too (this can't be undone)"],
  ];
  for (const [key, values, one, other] of cases) {
    it(`${key} agrees with its count`, () => {
      expect(message("en", key, values)).toBe(one);
      expect(message("en", key, Object.fromEntries(Object.keys(values).map((name) => [name, 2])))).toBe(other);
    });
  }
});

/**
 * Every confirmation dialog of the features and src/ui, by call site (`file titleKey`),
 * read from the source so a new dialog fails until it is classified here.
 * Irreversible deletes name their catalog keys and confirm button. The scan
 * covers `<ConfirmDialog>` only: confirmations built on `<Dialog>` (the
 * discard of a session in progress in workouts/session/start.tsx) are checked
 * by their own tests.
 */
type DeleteDialog = { title: string; body: string; confirm: string; label: { ja: string; en: string } };
const DELETE = (title: string, body: string, confirm: string, label = { ja: "削除する", en: "Delete" }): DeleteDialog => ({ title, body, confirm, label });
const CONFIRM_SITES: Record<string, DeleteDialog | "notDelete"> = {
  // INV-3: revoking an invite keeps it, listed as revoked.
  // NEWS-2: a news item is deleted for good, published or not.
  "admin/news/news-delete.tsx delete.confirmTitle": DELETE("admin.news.delete.confirmTitle", "admin.news.delete.confirmBody", "admin.news.delete.confirm"),
  "admin/invite-list.tsx confirmTitle": "notDelete",
  "body/body-record-form.tsx entry.overwriteTitle": "notDelete",
  "body/body-record-list.tsx list.deleteTitle": DELETE("body.list.deleteTitle", "body.list.deleteBody", "body.list.deleteConfirm"),
  "foods/servings-editor.tsx servings.deleteTitle": DELETE("foods.servings.deleteTitle", "foods.servings.deleteBody", "foods.servings.deleteConfirm"),
  "goals/active-goal.tsx active.achieveTitle": "notDelete",
  "goals/active-goal.tsx active.cancelTitle": "notDelete",
  "meals/entry-row.tsx delete.title": DELETE("meals.delete.title", "meals.delete.description", "meals.delete.confirm"),
  "settings/account-section.tsx logoutConfirmTitle": "notDelete",
  // The archive card of exercise, food, menu and template details (UI-4).
  "ui/archive-section.tsx title": "notDelete",
  "workouts/session/cardio-row.tsx cardio.deleteTitle": DELETE("workouts.session.cardio.deleteTitle", "workouts.session.cardio.deleteBody", "workouts.session.set.deleteConfirm"),
  "workouts/session/exercise-card.tsx exercise.deleteTitle": DELETE("workouts.session.exercise.deleteTitle", "workouts.session.exercise.deleteBody", "workouts.session.exercise.deleteConfirm"),
  "workouts/session/session-screen.tsx emptyAsk.title": DELETE("workouts.session.emptyAsk.title", "workouts.session.emptyAsk.body", "workouts.session.emptyAsk.confirm", { ja: "セッションを削除", en: "Delete session" }),
  // The body names the recorded sets, entries or both (WK-5); each variant says it can't be undone (the 「元に戻せません」 check below).
  "workouts/session/session-screen.tsx remove.title": DELETE("workouts.session.remove.title", "workouts.session.remove.body.both", "workouts.session.remove.confirm"),
  "workouts/session/set-row.tsx set.deleteTitle": DELETE("workouts.session.set.deleteTitle", "workouts.session.set.deleteBody", "workouts.session.set.deleteConfirm"),
};
const DELETE_DIALOGS = Object.values(CONFIRM_SITES).filter((site): site is DeleteDialog => site !== "notDelete");

/** Marks a `<ConfirmDialog>` whose title key the scan cannot read: never a listed site, so the test fails. */
const UNREADABLE = "<unreadable>";

/**
 * The title key of each `<ConfirmDialog … />` in `source`, one per element
 * (a match never runs into the next dialog). A title that is not an
 * expression holding a quoted key (`title="…"`, a variable), a missing title
 * or an element the scan cannot bound gives {@link UNREADABLE}.
 */
function titleKeys(source: string): string[] {
  const elements = [...source.matchAll(/<ConfirmDialog\b((?:(?!<ConfirmDialog\b)[\s\S])*?)\/>/g)].map(([, attributes]) => {
    const at = /\btitle=/.exec(attributes!);
    if (!at || attributes![at.index + "title=".length] !== "{") return UNREADABLE;
    let depth = 0;
    let end = at.index + "title=".length;
    for (; end < attributes!.length; end++) {
      if (attributes![end] === "{") depth++;
      else if (attributes![end] === "}" && --depth === 0) break;
    }
    const expression = attributes!.slice(at.index + "title=".length + 1, end);
    return /\(\s*"([^"]+)"/.exec(expression)?.[1] ?? UNREADABLE;
  });
  // Every opening tag must be one parsed element (a dialog with children, or one the pattern missed, fails).
  const opened = source.match(/<ConfirmDialog\b/g)?.length ?? 0;
  return elements.length === opened ? elements : [...elements, ...Array<string>(opened - elements.length).fill(UNREADABLE)];
}

function confirmSites(dir: string, root = dir): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const file = path.join(dir, entry);
    if (statSync(file).isDirectory()) return confirmSites(file, root);
    if (!entry.endsWith(".tsx") || entry.endsWith(".test.tsx")) return [];
    const name = path.relative(root, file).split(path.sep).join("/");
    return titleKeys(readFileSync(file, "utf8")).map((key) => `${name} ${key}`);
  });
}

describe("titleKeys (the ConfirmDialog scan)", () => {
  it("reads one key per dialog, a multi-line title included", () => {
    expect(titleKeys(`<ConfirmDialog open title={t("a.title")} onCancel={x} />\n<ConfirmDialog\n  title={\n    done ? t("b.title") : t("b.other")\n  }\n  confirmLabel={t("b.confirm")}\n/>`)).toEqual(["a.title", "b.title"]);
  });

  it("marks what it cannot read instead of swallowing the next dialog", () => {
    expect(titleKeys(`<ConfirmDialog title="削除しますか" confirmLabel={t("x.confirm")} />\n<ConfirmDialog title={t("y.title")} />`)).toEqual([UNREADABLE, "y.title"]);
    expect(titleKeys(`<ConfirmDialog open={o} confirmLabel={t("x.confirm")} />\n<ConfirmDialog title={t("y.title")} />`)).toEqual([UNREADABLE, "y.title"]);
    expect(titleKeys(`<ConfirmDialog title={label} />`)).toEqual([UNREADABLE]);
    expect(titleKeys(`<ConfirmDialog title={t("z.title")}>child</ConfirmDialog>`)).toEqual([UNREADABLE]);
  });
});

describe("delete confirmations", () => {
  it("every confirmation dialog of the features and the shared parts is classified", () => {
    const features = confirmSites(fileURLToPath(new URL("../../../src/features/", import.meta.url)));
    const shared = confirmSites(fileURLToPath(new URL("../../../src/ui/", import.meta.url))).map((site) => `ui/${site}`);
    const sites = [...features, ...shared];
    expect(sites.sort()).toEqual(Object.keys(CONFIRM_SITES).sort());
  });

  it("no ja confirmation title ends with a question mark", () => {
    const titles = keysMatching(/[Tt]itle$/).filter((key) => /(削除|破棄|終了|ログアウト|上書き|アーカイブ|戻し)/.test(ja.get(key)!));
    expect(titles.length).toBeGreaterThan(DELETE_DIALOGS.length);
    expect(titles.filter((key) => /[?？]$/.test(ja.get(key)!)).map((key) => `${key}: ${ja.get(key)}`)).toEqual([]);
  });

  for (const { title, body, confirm, label } of DELETE_DIALOGS) {
    it(`${title}: names the delete on its button and says it can't be undone`, () => {
      expect(ja.get(confirm)).toBe(label.ja);
      expect(en.get(confirm)).toBe(label.en);
      expect(ja.get(body)).toContain("(元に戻せません)");
      expect(en.get(body)).toContain("(this can't be undone)");
    });
  }

  it("a dialog whose title does not ask to delete names the delete on its button; the others say 「削除する」", () => {
    for (const { title, label } of DELETE_DIALOGS) expect(label.ja === "削除する", title).toBe(/削除しますか$/.test(ja.get(title)!));
  });

  it("every ja 「元に戻せません」 note reads the same in en", () => {
    const notes = [...ja].filter(([, text]) => text.includes("(元に戻せません)")).map(([key]) => key);
    expect(notes.length).toBeGreaterThanOrEqual(DELETE_DIALOGS.length);
    for (const key of notes) expect(en.get(key), key).toContain("(this can't be undone)");
    expect([...en].filter(([, text]) => /cannot be undone/i.test(text)).map(([key]) => key)).toEqual([]);
  });
});

describe("validation", () => {
  it("every decimal-places error reads 「小数は n 桁までです。」 / “Use at most n decimal place(s).”", () => {
    const keys = [...ja].filter(([, text]) => /小数/.test(text) && !/^0〜/.test(text)).map(([key]) => key);
    expect(keys.length).toBeGreaterThanOrEqual(8);
    for (const key of keys) {
      const places = key.startsWith("settings.") ? null : 2;
      const jaText = message("ja", key, { places: places ?? 0 });
      const enText = message("en", key, { places: places ?? 0 });
      if (key.startsWith("settings.")) {
        // A range and the decimals in one message: the decimals in brackets.
        expect(jaText, key).toMatch(/^.+の範囲で入力してください\(小数は \d 桁まで\)。$/);
        expect(enText, key).toMatch(/^Enter .+ \(up to \d decimal places?\)\.$/);
      } else {
        expect(jaText, key).toMatch(/^小数は \d 桁までです。$/);
        expect(enText, key).toMatch(/^Use at most \d decimal places?\.$/);
      }
    }
  });

  it("plural decimal places read right with 1", () => {
    expect(message("en", "foods.form.errors.amount.decimals", { places: 2 })).toBe("Use at most 2 decimal places.");
    expect(en.get("body.errors.bodyFatDecimals")).toBe("Use at most 1 decimal place.");
  });

  it("every server-refused value error has the UX-4 shape (fact, next step in brackets, 「。」)", () => {
    // Shown under one field only, or also form-wide (then it may cover several values).
    const FIELD = ["body.errors.server", "goals.errors.server", "save.fieldError", "workouts.session.errors.server"];
    const FORM = ["admin.news.form.errors.server", "exercises.form.errors.server", "foods.form.errors.server", "meals.edit.errors.server", "meals.targets.errors.server", "menus.form.errors.server", "templates.form.errors.server"];
    expect([...keysMatching(/errors\.server$/), "save.fieldError"].sort()).toEqual([...FIELD, ...FORM].sort());
    for (const key of FIELD) {
      expect(ja.get(key), key).toBe("保存できない値です(入力を見直してください)。");
      expect(en.get(key), key).toBe("This value can't be saved (check your input).");
    }
    for (const key of FORM) {
      expect(ja.get(key), key).toBe("保存できない値があります(入力を見直してください)。");
      expect(en.get(key), key).toBe("Some values can't be saved (check your input).");
    }
  });

});

describe("optional fields", () => {
  it("are marked only by the 「(任意)」 suffix of their label", () => {
    const marked = [...ja].filter(([, text]) => text.includes("任意")).map(([key, text]) => `${key}: ${text}`);
    expect(marked.filter((line) => !/\(任意\)$/.test(line))).toEqual([]);
    expect(keysMatching(/(^|\.)(required|optional|optionalHint)$/).filter((key) => /^(必須|任意)/.test(ja.get(key)!))).toEqual([]);
  });
});

describe("new-item screens", () => {
  it("are titled 「新しい…」 / “New …”", () => {
    for (const key of ["exercises.newTitle", "foods.newTitle", "menus.newTitle", "templates.newTitle"]) {
      expect(ja.get(key), key).toMatch(/^新しい/);
      expect(en.get(key), key).toMatch(/^New /);
    }
    expect(ja.get("exercises.newTitle")).toBe("新しい種目");
    expect(en.get("exercises.newTitle")).toBe("New exercise");
  });
});

describe("unavailable and not found", () => {
  /** One card that reads several sources names what failed (audit G4). */
  const CUSTOM_UNAVAILABLE = new Set(["metabolism.weightUnavailable", "serverError.body", "settings.googleAccountUnavailable", "workouts.session.targets.unavailable"]);

  it("no screen carries its own unavailable body", () => {
    const custom = keysMatching(/[Uu]navailable(Body)?$/).filter((key) => !key.startsWith("ui.") && !CUSTOM_UNAVAILABLE.has(key) && !/google/i.test(key));
    expect(custom).toEqual([]);
    for (const key of CUSTOM_UNAVAILABLE) expect(ja.has(key), key).toBe(true);
  });

  it("every not-found title reads 「…が見つかりません」 / “… not found”, with one shared body", () => {
    const titles = keysMatching(/notFoundTitle$/);
    expect(titles.length).toBeGreaterThanOrEqual(6);
    for (const key of titles) {
      expect(ja.get(key), key).toMatch(/^.+が見つかりません$/);
      expect(en.get(key), key).toMatch(/^.+ not found$/);
    }
    expect(keysMatching(/notFoundBody$/)).toEqual([]);
    expect(ja.get("notFound.resourceBody")).toBe("削除されたか、URL が正しくありません。");
    expect(en.get("notFound.resourceBody")).toBe("It was deleted, or the URL is wrong.");
  });
});
