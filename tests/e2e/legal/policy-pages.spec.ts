import { randomUUID } from "node:crypto";

import type { BrowserContext, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { POLICY_EFFECTIVE_DATE } from "../../../src/features/legal/policy-version";
import { E2E_CONTACT_EMAIL, E2E_STALE_POLICY_DATE } from "../global-setup";
import { multiSentenceLines } from "../support/copy";
import { signIn } from "../support/login";

/**
 * The privacy policy and the terms (spec 15, 12.1, INV-4): readable without
 * signing in, in Japanese and English, linked from the login screen and from
 * Settings, one sentence per line, and no sideways scrolling on a phone.
 */

type Locale = "ja" | "en";

const GIS = "https://accounts.google.com/gsi/client";

const COPY = {
  ja: {
    privacy: "プライバシーポリシー",
    terms: "利用規約",
    links: "規約とポリシー",
    backToLogin: "ログインへ戻る",
    backToSettings: "設定へ戻る",
    privacySections: ["保存する情報", "Google ログイン", "利用目的", "第三者への提供", "Cookie", "保管と安全管理", "エクスポートと削除", "改定", "お問い合わせ"],
    termsSections: ["サービス", "アカウント", "健康に関する情報", "記録と栄養値", "食品データの出典", "禁止事項", "利用の終了", "免責", "規約の変更", "お問い合わせ"],
    noAds: "健康データを公開プロフィール、広告、ランキングに使いません。",
    admin: "サービスの管理者が見られるのは、各アカウントのログイン用メールアドレスと登録日だけで、記録は見られません。",
    contact: "お問い合わせ",
    medical: "医療診断、治療、専門家の助言の代わりにはなりません。",
    operator: "運営者の氏名は、お問い合わせいただければお知らせします。",
    effective: "施行日: ",
    noContact: { privacy: "このポリシーについてのお問い合わせは、Steadum の運営者が受け付けます。", terms: "この規約についてのお問い合わせは、Steadum の運営者が受け付けます。" },
    beta: "Steadum はベータ版で、現在は無料で提供しています。",
  },
  en: {
    privacy: "Privacy policy",
    terms: "Terms of use",
    links: "Terms and policies",
    backToLogin: "Back to Sign in",
    backToSettings: "Back to Settings",
    privacySections: ["What we store", "Google sign-in", "How we use it", "Sharing", "Cookies", "Storage and security", "Export and deletion", "Changes", "Contact"],
    termsSections: ["The service", "Your account", "Health information", "Records and nutrition values", "Food data sources", "Not allowed", "Leaving", "Disclaimer", "Changes to these terms", "Contact"],
    noAds: "We never use health data for public profiles, advertising or rankings.",
    admin: "The administrator of the service can see only each account's sign-in email address and registration date, never your records.",
    contact: "Contact",
    medical: "They do not replace medical diagnosis, treatment or professional advice.",
    operator: "The operator's name is disclosed on request through this address.",
    effective: "Effective date: ",
    noContact: { privacy: "Questions about this policy are handled by the operator of Steadum.", terms: "Questions about these terms are handled by the operator of Steadum." },
    beta: "Steadum is in beta and free to use for now.",
  },
} as const;

const PAGES = [
  { path: "/privacy", title: "privacy", sections: "privacySections" },
  { path: "/terms", title: "terms", sections: "termsSections" },
] as const;

const LOCALES: Locale[] = ["ja", "en"];

/**
 * The line the pages show under the sections: the committed date (POLICY-1),
 * spelled as a long date in the page's language. The exact spelling is pinned
 * in tests/unit/legal/policy-document.test.tsx with a fixed date.
 */
function effectiveLine(locale: Locale): string {
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${POLICY_EFFECTIVE_DATE}T00:00:00Z`));
  return `${COPY[locale].effective}${date}`;
}

/** The effective date line shows the committed date, whatever STEADUM_POLICY_DATE the server has (POLICY-1). */
async function expectCommittedDate(page: Page, locale: Locale) {
  const date = page.locator(".legal-date");
  await expect(date).toHaveText(effectiveLine(locale));
  await expect(date).toBeVisible();
  await expect(date.locator("time")).toHaveAttribute("datetime", POLICY_EFFECTIVE_DATE);
}

/** The language of a visitor without a session (the login screen's cookie). */
async function useLocaleCookie(context: BrowserContext, locale: Locale) {
  await context.addCookies([{ name: "steadum_locale", value: locale, url: process.env.E2E_BASE_URL! }]);
}

/** A signed-in user whose profile language is `locale`. */
async function signInAs(page: Page, context: BrowserContext, locale: Locale) {
  await signIn(context);
  if (locale === "ja") return;
  const response = await page.request.patch("/api/v1/profile", {
    headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() },
    data: { version: 1, locale: "en" },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

function policyNav(page: Page, locale: Locale) {
  return page.getByRole("navigation", { name: COPY[locale].links, exact: true });
}

for (const locale of LOCALES) {
  const copy = COPY[locale];

  test.describe(`policy pages ${locale}`, () => {
    for (const doc of PAGES) {
      test(`${doc.path} opens without signing in, with every section, one sentence per line`, async ({ page, context }) => {
        await useLocaleCookie(context, locale);
        const response = await page.goto(doc.path);
        expect(response?.status()).toBe(200);
        await expect(page).toHaveURL(new RegExp(`${doc.path}$`));
        await expect(page.locator("html")).toHaveAttribute("lang", locale);
        const title = page.getByRole("heading", { level: 1 });
        await expect(title).toHaveText(copy[doc.title]);
        await expect(title).toBeVisible();
        await expect(page).toHaveTitle(`${copy[doc.title]} | Steadum`);
        const headings = page.locator("main").getByRole("heading", { level: 2 });
        await expect(headings).toHaveText([...copy[doc.sections]]);
        // Every section has at least one point: a list, or a plain paragraph when it has only one.
        for (const name of copy[doc.sections]) {
          const region = page.getByRole("region", { name, exact: true });
          await expect(region.locator("li, p").first()).toBeVisible();
          if ((await region.getByRole("listitem").count()) === 1) throw new Error(`${name}: a one-point section is a paragraph, not a list`);
        }
        // No intro line between the title and the sections (copy rule 1).
        await expect(title.locator("+ *")).toHaveClass("legal-body");
        expect(await multiSentenceLines(page.locator("main")), doc.path).toEqual([]);
        // Signed out, the way back is the login screen.
        const back = page.getByRole("link", { name: copy.backToLogin, exact: true });
        await expect(back).toBeVisible();
        await expect(back).toHaveAttribute("href", "/login");
      });
    }

    test("the privacy policy states no ads and the terms the medical disclaimer (spec 15)", async ({ page, context }) => {
      await useLocaleCookie(context, locale);
      await page.goto("/privacy");
      await expect(page.getByRole("listitem").filter({ hasText: copy.noAds })).toBeVisible();
      // What the administrator sees of an account (spec 4.4), and nothing else.
      await expect(page.getByRole("listitem").filter({ hasText: copy.admin })).toBeVisible();
      await page.goto("/terms");
      await expect(page.getByRole("listitem").filter({ hasText: copy.medical })).toBeVisible();
      // BETA-1: a free beta whose features may change or end.
      await expect(page.getByRole("listitem").filter({ hasText: copy.beta })).toBeVisible();
    });

    test("with STEADUM_CONTACT_EMAIL, both pages name the address and the operator on request, and show the committed date, not STEADUM_POLICY_DATE (BETA-1, POLICY-1)", async ({ page, context }) => {
      await useLocaleCookie(context, locale);
      for (const doc of PAGES) {
        await page.goto(doc.path);
        const contact = page.getByRole("region", { name: copy.contact, exact: true });
        const mail = contact.getByRole("link", { name: E2E_CONTACT_EMAIL, exact: true });
        await expect(mail).toBeVisible();
        await expect(mail).toHaveAttribute("href", `mailto:${E2E_CONTACT_EMAIL}`);
        await expect(contact.getByRole("listitem")).toHaveCount(2);
        // An in-text link in body text with the grey underline (DESIGN.md Links), not the browser's blue.
        const look = await mail.evaluate((el) => {
          const link = getComputedStyle(el);
          return { color: link.color, body: getComputedStyle(el.closest("li")!).color, line: link.textDecorationLine };
        });
        expect(look.color).toBe(look.body);
        expect(look.line).toBe("underline");
        await expect(contact.getByRole("listitem").nth(1)).toHaveText(copy.operator);
        expect(POLICY_EFFECTIVE_DATE).not.toBe(E2E_STALE_POLICY_DATE);
        await expectCommittedDate(page, locale);
      }
    });

    test("the login screen links to both pages, and each page links to the other", async ({ page, context }) => {
      await useLocaleCookie(context, locale);
      await page.goto("/login");
      const nav = policyNav(page, locale);
      await expect(nav).toBeVisible();
      await nav.getByRole("link", { name: copy.privacy, exact: true }).click();
      await expect(page).toHaveURL(/\/privacy$/);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(copy.privacy);
      const here = policyNav(page, locale);
      await expect(here.getByRole("link", { name: copy.privacy, exact: true })).toHaveAttribute("aria-current", "page");
      await here.getByRole("link", { name: copy.terms, exact: true }).click();
      await expect(page).toHaveURL(/\/terms$/);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(copy.terms);
      await page.getByRole("link", { name: copy.backToLogin, exact: true }).click();
      await expect(page).toHaveURL(/\/login$/);
    });

    test("Settings links to both pages, which lead back to Settings when signed in", async ({ page, context }) => {
      await signInAs(page, context, locale);
      await page.goto("/settings");
      const nav = policyNav(page, locale);
      await expect(nav).toBeVisible();
      await expect(nav.getByRole("link", { name: copy.terms, exact: true })).toHaveAttribute("href", "/terms");
      await nav.getByRole("link", { name: copy.privacy, exact: true }).click();
      await expect(page).toHaveURL(/\/privacy$/);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(copy.privacy);
      await page.getByRole("link", { name: copy.backToSettings, exact: true }).click();
      await expect(page).toHaveURL(/\/settings$/);
    });

    test("the login screen shows the links in the coming-soon view too", async ({ page, context }) => {
      await useLocaleCookie(context, locale);
      // A plain button in place of Google's; the token it hands back is refused (403), which shows "coming soon".
      await page.route(GIS, (route) =>
        route.fulfill({
          contentType: "text/javascript",
          body: `window.google = { accounts: { id: {
            initialize(options) { window.__gisCallback = options.callback; },
            renderButton(host) {
              const button = document.createElement("button");
              button.type = "button";
              button.textContent = "Fake Google";
              button.onclick = () => window.__gisCallback({ credential: "header.payload.signature" });
              host.replaceChildren(button);
            },
          } } };`,
        }),
      );
      await page.goto("/login");
      await page.getByRole("button", { name: "Fake Google", exact: true }).click();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(locale === "ja" ? "Steadum はまもなく公開です" : "Steadum is coming soon");
      await expect(policyNav(page, locale).getByRole("link", { name: copy.privacy, exact: true })).toBeVisible();
    });
  });
}

test("a policy link reached by Tab shows the focus ring (DESIGN.md Focus)", async ({ page }) => {
  await page.goto("/privacy");
  const nav = policyNav(page, "ja");
  await nav.getByRole("link", { name: COPY.ja.privacy, exact: true }).focus();
  await page.keyboard.press("Tab");
  const terms = nav.getByRole("link", { name: COPY.ja.terms, exact: true });
  await expect(terms).toBeFocused();
  const ring = await terms.evaluate((node) => {
    const style = getComputedStyle(node);
    return { style: style.outlineStyle, width: style.outlineWidth };
  });
  expect(ring).toEqual({ style: "solid", width: "2px" });
});

test("both pages open while the database is down (nothing on them depends on it)", async ({ browser }) => {
  const baseURL = process.env.E2E_DB_DOWN_BASE_URL!;
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  for (const doc of PAGES) {
    const response = await page.goto(doc.path);
    expect(response?.status(), doc.path).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(COPY.ja[doc.title]);
    await expect(page.getByRole("link", { name: COPY.ja.backToLogin, exact: true })).toHaveAttribute("href", "/login");
  }
  await context.close();
});

// The db-down server runs without STEADUM_CONTACT_EMAIL and STEADUM_POLICY_DATE (tests/e2e/global-setup.ts).
for (const locale of LOCALES) {
  test(`without the contact setting, the pages keep the operator sentence and still show the committed date (BETA-1, POLICY-1, ${locale})`, async ({ browser }) => {
    const context = await browser.newContext({ baseURL: process.env.E2E_DB_DOWN_BASE_URL! });
    await context.addCookies([{ name: "steadum_locale", value: locale, url: process.env.E2E_DB_DOWN_BASE_URL! }]);
    const page = await context.newPage();
    for (const doc of PAGES) {
      await page.goto(doc.path);
      const contact = page.getByRole("region", { name: COPY[locale].contact, exact: true });
      await expect(contact.locator("p")).toHaveText(COPY[locale].noContact[doc.title]);
      await expect(contact.locator("p")).toBeVisible();
      await expect(contact.getByRole("listitem")).toHaveCount(0);
      await expect(contact.getByRole("link")).toHaveCount(0);
      await expectCommittedDate(page, locale);
    }
    await context.close();
  });
}

for (const width of [320, 344, 360, 390, 1280]) {
  for (const locale of LOCALES) {
    test(`policy pages and the login links fit ${width}px (${locale})`, async ({ page, context }) => {
      await useLocaleCookie(context, locale);
      await page.setViewportSize({ width, height: 800 });
      for (const path of ["/privacy", "/terms", "/login"]) {
        await page.goto(path);
        await expect(policyNav(page, locale)).toBeVisible();
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, path).toBeLessThanOrEqual(0);
        const links = policyNav(page, locale).getByRole("link");
        for (const link of await links.all()) {
          const box = (await link.boundingBox())!;
          expect(box.height, `${path} link height`).toBeGreaterThanOrEqual(44);
          expect(box.x + box.width, path).toBeLessThanOrEqual(width);
        }
      }
    });
  }
}
