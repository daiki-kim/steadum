// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PolicyDocument } from "@/features/legal";

import { renderWithIntl } from "../../support/render";

/**
 * BETA-1: the contact section names the address from STEADUM_CONTACT_EMAIL
 * when one is set (and that the operator's name is given on request through
 * it), and keeps the INV-4 wording otherwise. The effective date line shows
 * the committed date (POLICY-1), replaced here by a fixed one so the format is
 * pinned whatever the current date is. The terms say the service is a free beta.
 */
vi.mock("@/features/legal/policy-version", () => ({ POLICY_EFFECTIVE_DATE: "2026-12-01", POLICY_TEXT_SHA256: "not-checked-here" }));

const ADDRESS = "contact@steadum.invalid";

function contact() {
  const titles = { ja: "お問い合わせ", en: "Contact" };
  return screen.getAllByRole("region").find((region) => [titles.ja, titles.en].includes(within(region).getByRole("heading").textContent ?? ""))!;
}

describe("the contact section (BETA-1)", () => {
  it.each([
    ["privacy", "ja", "このポリシーについてのお問い合わせは、Steadum の運営者が受け付けます。"],
    ["terms", "ja", "この規約についてのお問い合わせは、Steadum の運営者が受け付けます。"],
    ["privacy", "en", "Questions about this policy are handled by the operator of Steadum."],
    ["terms", "en", "Questions about these terms are handled by the operator of Steadum."],
  ] as const)("keeps today's single sentence on %s (%s) without an address", (doc, locale, text) => {
    renderWithIntl(<PolicyDocument doc={doc} back="login" />, { locale });
    const section = contact();
    expect(within(section).queryByRole("link")).toBeNull();
    expect(within(section).queryByRole("listitem")).toBeNull();
    expect(section.querySelector("p")).toHaveTextContent(text);
  });

  it.each([
    [
      "privacy",
      "ja",
      `このポリシーについてのお問い合わせ、個人情報の開示などの請求、苦情は、${ADDRESS} で受け付けます。`,
      "運営者の氏名は、お問い合わせいただければお知らせします。",
    ],
    ["terms", "ja", `この規約についてのお問い合わせは、${ADDRESS} で受け付けます。`, "運営者の氏名は、お問い合わせいただければお知らせします。"],
    [
      "privacy",
      "en",
      `Send questions about this policy, requests about your personal information (such as disclosure) and complaints to ${ADDRESS}.`,
      "The operator's name is disclosed on request through this address.",
    ],
    ["terms", "en", `Send questions about these terms to ${ADDRESS}.`, "The operator's name is disclosed on request through this address."],
  ] as const)("on %s (%s) names the address as a mail link and the operator's name on request", (doc, locale, ask, operator) => {
    renderWithIntl(<PolicyDocument doc={doc} back="login" contactEmail={ADDRESS} />, { locale });
    const items = within(contact()).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([ask, operator]);
    const link = within(items[0]!).getByRole("link", { name: ADDRESS });
    expect(link).toHaveAttribute("href", `mailto:${ADDRESS}`);
  });

  it("changes no other section", () => {
    const { container: without } = renderWithIntl(<PolicyDocument doc="privacy" back="login" />);
    const before = [...without.querySelectorAll(".legal-section")].slice(0, -1).map((s) => s.textContent);
    without.remove();
    const { container: withAddress } = renderWithIntl(<PolicyDocument doc="privacy" back="login" contactEmail={ADDRESS} />);
    const after = [...withAddress.querySelectorAll(".legal-section")].slice(0, -1).map((s) => s.textContent);
    expect(after).toEqual(before);
  });
});

describe("the effective date (BETA-1, POLICY-1)", () => {
  it.each([
    ["ja", "施行日: 2026年12月1日"],
    ["en", "Effective date: December 1, 2026"],
  ] as const)("shows the committed date after the sections (%s)", (locale, text) => {
    const { container } = renderWithIntl(<PolicyDocument doc="terms" back="login" />, { locale, timeZone: "Pacific/Kiritimati" });
    const line = container.querySelector(".legal-date");
    expect(line).toHaveTextContent(text);
    // After the sections, before the links: never between the title and the sections (copy rule 1).
    expect(line?.previousElementSibling).toHaveClass("legal-body");
  });

  it("is a time element with the machine-readable date", () => {
    const { container } = renderWithIntl(<PolicyDocument doc="privacy" back="login" />, { timeZone: "Pacific/Pago_Pago" });
    expect(container.querySelector(".legal-date time")).toHaveAttribute("dateTime", "2026-12-01");
    expect(container.querySelector(".legal-date")).toHaveTextContent("2026年12月1日");
  });

  it("is there with a contact address too", () => {
    const { container } = renderWithIntl(<PolicyDocument doc="privacy" back="login" contactEmail={ADDRESS} />, { locale: "en" });
    expect(container.querySelector(".legal-date")).toHaveTextContent("Effective date: December 1, 2026");
  });
});

describe("the terms say the service is a free beta (BETA-1)", () => {
  it.each([
    ["ja", "Steadum はベータ版で、現在は無料で提供しています。", "機能は、予告なく変更、中断、終了することがあります。"],
    ["en", "Steadum is in beta and free to use for now.", "Features may change, pause or end without notice."],
  ] as const)("%s", (locale, beta, change) => {
    renderWithIntl(<PolicyDocument doc="terms" back="login" />, { locale });
    const service = screen.getAllByRole("region")[0]!;
    const items = within(service).getAllByRole("listitem").map((item) => item.textContent);
    expect(items).toContain(beta);
    expect(items).toContain(change);
  });

  it.each(["準拠法", "管轄", "governing law", "jurisdiction"])("has no %s clause (PO 2026-12-27)", (word) => {
    for (const locale of ["ja", "en"] as const) {
      const { container } = renderWithIntl(<PolicyDocument doc="terms" back="login" />, { locale });
      expect(container.textContent?.toLowerCase()).not.toContain(word);
      container.remove();
    }
  });
});
