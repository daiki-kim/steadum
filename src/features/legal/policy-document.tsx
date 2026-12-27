import { useTranslations } from "next-intl";

import { BackLink } from "@/ui";

import { PolicyLinks, type PolicyDocumentKind } from "./policy-links";

import "./legal.css";

type Section = { title: string; items: Record<string, string> };

/** A section tree of the catalog: next-intl types only leaf keys, so the subtree's key is cast (listed in tests/unit/i18n/unused-keys.test.ts). */
type RawKey = Parameters<ReturnType<typeof useTranslations<"legal">>["raw"]>[0];

export type PolicyDocumentProps = {
  doc: PolicyDocumentKind;
  /** Signed in, the way back is Settings (where the link was); signed out, the login screen. */
  back: "login" | "settings";
};

/**
 * One policy page (INV-4): the back link, the title, then each section as an
 * h2 region with its one-sentence points (copy rule 2: no runs of sentences in
 * one block) as a list, or as a paragraph when there is only one, and the
 * links to both pages. The
 * sections come in the order of the message catalog (`legal.<doc>.sections`),
 * so the text can be reworded or reordered there alone.
 */
export function PolicyDocument({ doc, back }: PolicyDocumentProps) {
  const t = useTranslations("legal");
  const sections = t.raw(`${doc}.sections` as RawKey) as Record<string, Section>;
  return (
    <main className="legal-page">
      <article className="legal" aria-labelledby="legal-title">
        {back === "settings" ? <BackLink href="/settings">{t("backToSettings")}</BackLink> : <BackLink href="/login">{t("backToLogin")}</BackLink>}
        <h1 id="legal-title" className="ui-page-title">
          {t(`${doc}.title`)}
        </h1>
        <div className="legal-body">
          {Object.entries(sections).map(([key, section]) => (
            <section key={key} className="legal-section" aria-labelledby={`legal-${key}`}>
              <h2 id={`legal-${key}`} className="legal-section__title">
                {section.title}
              </h2>
              {Object.keys(section.items).length === 1 ? (
                <p className="legal-section__text">{Object.values(section.items)[0]}</p>
              ) : (
                <ul className="legal-section__items">
                  {Object.entries(section.items).map(([item, text]) => (
                    <li key={item}>{text}</li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
        <PolicyLinks current={doc} />
      </article>
    </main>
  );
}
