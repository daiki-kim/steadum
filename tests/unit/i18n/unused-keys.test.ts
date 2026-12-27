import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import { keysOf, readCatalogFiles } from "@/i18n/catalog-files";

import { readMessageUsage, unusedKeys } from "../../support/message-usage";

const messagesDir = fileURLToPath(new URL("../../../messages/", import.meta.url));
const srcDir = fileURLToPath(new URL("../../../src/", import.meta.url));

/**
 * Calls whose key is a variable (a union of known keys), with the keys they
 * reach. A new dynamic call fails the test below until it is listed here, so
 * the check never silently stops seeing a namespace.
 */
const DYNAMIC_CALLS: Record<string, readonly string[]> = {
  // `t.raw(doc.sections)`: the sections of the two policy pages (INV-4), rendered in catalog order.
  "features/legal/policy-document.tsx legal": ["legal.privacy.sections.", "legal.terms.sections."],
  // `t(failure)`: the sign-in failure kinds.
  "app/login/login-panel.tsx login": ["login.network", "login.rateLimited", "login.googleUnavailable"],
  // `t(WEIGHT_MESSAGES[...])` / `t(BODY_FAT_MESSAGES[...])`: every key is also reached statically.
  "features/body/body-fields.tsx body.errors": [],
  // `t(problem)`: the set field parse problems.
  "features/workouts/session/set-row.tsx workouts.session.errors": ["workouts.session.errors."],
  // `t(area)`: the five nav areas.
  "ui/shell/nav-links.tsx nav": ["nav.today", "nav.workouts", "nav.meals", "nav.progress", "nav.settings"],
};

describe("message keys (HARNESS-3)", () => {
  const usage = readMessageUsage(srcDir);

  it("lists every call whose key cannot be read statically", () => {
    const sites = [...new Set(usage.dynamic.map((entry) => entry.replace(/:\d+ /, " ")))].sort();
    expect(sites).toEqual(Object.keys(DYNAMIC_CALLS).sort());
  });

  it("are all used by the source (ja and en have the same keys)", () => {
    const { ja } = readCatalogFiles(messagesDir).catalogs;
    const dynamic = Object.values(DYNAMIC_CALLS).flat();
    const reached = { ...usage, prefixes: new Set([...usage.prefixes, ...dynamic.filter((key) => key.endsWith("."))]), exact: new Set([...usage.exact, ...dynamic]) };
    expect(unusedKeys(keysOf(ja), reached)).toEqual([]);
  });
});

describe("readMessageUsage", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "HARNESS-3-usage-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("reads translators, their scopes, template heads, conditionals and typed parameters", () => {
    writeFileSync(
      path.join(dir, "screen.tsx"),
      `
      type T = ReturnType<typeof useTranslations<"typed">>;
      function Row({ t }: { t: ReturnType<typeof useTranslations<"prop">> }) { return t("fromProp"); }
      function Part(t: T) { return t.rich("fromAlias"); }
      export function A() {
        const t = useTranslations("a");
        const tB = useTranslations("b.inner");
        t("one"); tB("two"); t(\`meal.\${x}\`); t(cond ? "yes" : "no"); t(key);
        return () => { const t = useTranslations("c"); t("three"); };
      }
      export async function B() { const t = await getTranslations({ locale, namespace: "d" }); t.raw("tree"); const root = useTranslations(); root("e.full"); }
      function notATranslator(t: string) { t("ignored"); }
      `,
    );
    writeFileSync(path.join(dir, "screen.test.tsx"), `const t = useTranslations("tests"); t("onlyInTests");`);
    const found = readMessageUsage(dir);
    expect([...found.exact].sort()).toEqual(["a.no", "a.one", "a.yes", "b.inner.two", "c.three", "d.tree", "e.full", "prop.fromProp", "typed.fromAlias"]);
    expect([...found.prefixes].sort()).toEqual(["a.meal.", "d.tree."]);
    expect(found.dynamic).toEqual(["screen.tsx:8 a"]);
    expect(unusedKeys(["a.one", "a.meal.lunch", "a.mealtime", "a.two", "d.tree.leaf", "tests.onlyInTests"], found)).toEqual(["a.mealtime", "a.two", "tests.onlyInTests"]);
  });
});
