import { useFormatter, useTranslations } from "next-intl";

import { BackLink } from "@/ui";

import { BrandRow } from "./brand-row";
import { PolicyLinks, type PolicyDocumentKind } from "./policy-links";

import "./legal.css";

type Section = { title: string; items: Record<string, string> };

/** A section tree of the catalog: next-intl types only leaf keys, so the subtree's key is cast (listed in tests/unit/i18n/unused-keys.test.ts). */
type RawKey = Parameters<ReturnType<typeof useTranslations<"legal">>["raw"]>[0];

export type PolicyDocumentProps = {
  doc: PolicyDocumentKind;
  /** Signed in, the way back is Settings (where the link was); signed out, the login screen. */
  back: "login" | "settings";
  /** From `STEADUM_CONTACT_EMAIL` (BETA-1): the contact section names it; without it the section keeps its sentence. */
  contactEmail?: string;
  /** From `STEADUM_POLICY_DATE` (BETA-1, YYYY-MM-DD): shown as the effective date after the sections. */
  effectiveDate?: string;
};

/**
 * One policy page (INV-4): the logo row (FIX-30), the back link, the title, then each section as an
 * h2 region with its one-sentence points (copy rule 2: no runs of sentences in
 * one block) as a list, or as a paragraph when there is only one, and the
 * links to both pages. The
 * sections come in the order of the message catalog (`legal.<doc>.sections`),
 * so the text can be reworded or reordered there alone. With a contact
 * address (BETA-1), the contact section's points come from `legal.contactEmail`.
 */
export function PolicyDocument({ doc, back, contactEmail, effectiveDate }: PolicyDocumentProps) {
  const t = useTranslations("legal");
  const format = useFormatter();
  const sections = t.raw(`${doc}.sections` as RawKey) as Record<string, Section>;
  const points = (key: string, section: Section): React.ReactNode[] =>
    key === "contact" && contactEmail
      ? [
          t.rich(`contactEmail.${doc}`, {
            address: contactEmail,
            link: (chunks) => <a href={`mailto:${contactEmail}`}>{chunks}</a>,
          }),
          t("contactEmail.operator"),
        ]
      : Object.values(section.items);
  return (
    <main className="legal-page">
      <article className="legal" aria-labelledby="legal-title">
        <BrandRow />
        {back === "settings" ? <BackLink href="/settings">{t("backToSettings")}</BackLink> : <BackLink href="/login">{t("backToLogin")}</BackLink>}
        <h1 id="legal-title" className="ui-page-title">
          {t(`${doc}.title`)}
        </h1>
        <div className="legal-body">
          {Object.entries(sections).map(([key, section]) => {
            const items = points(key, section);
            return (
              <section key={key} className="legal-section" aria-labelledby={`legal-${key}`}>
                <h2 id={`legal-${key}`} className="legal-section__title">
                  {section.title}
                </h2>
                {items.length === 1 ? (
                  <p className="legal-section__text">{items[0]}</p>
                ) : (
                  <ul className="legal-section__items">
                    {items.map((text, index) => (
                      <li key={index}>{text}</li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
        {effectiveDate ? (
          <p className="legal-date">
            {t.rich("effectiveDate", {
              date: format.dateTime(new Date(`${effectiveDate}T00:00:00Z`), { dateStyle: "long", timeZone: "UTC" }),
              time: (chunks) => <time dateTime={effectiveDate}>{chunks}</time>,
            })}
          </p>
        ) : null}
        <PolicyLinks current={doc} />
      </article>
    </main>
  );
}
