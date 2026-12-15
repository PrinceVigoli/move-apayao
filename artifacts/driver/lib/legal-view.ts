import {
  getLegalDocument,
  isExternalLinkTarget,
  isKnownLinkTarget,
  parseInline,
  sectionHeading,
  type InlineNode,
  type LegalDocument,
  type LegalDocumentKey,
} from "@workspace/legal-content";

/**
 * Pure helpers behind the in-app Terms and Privacy screens. No React Native
 * imports, so node:test can run them. The text itself is bundled from
 * @workspace/legal-content, so the screens work offline.
 */

/** What tapping a link inside the legal text does. */
export type LegalLinkAction =
  | { kind: "document"; doc: LegalDocumentKey }
  | { kind: "website"; page: "delete-account" }
  | { kind: "external"; url: string }
  | { kind: "none" };

/** Internal targets open in the app; delete-account only exists on the website. */
export function resolveLegalLink(target: string): LegalLinkAction {
  if (!isKnownLinkTarget(target)) return { kind: "none" };
  if (target === "terms" || target === "privacy") return { kind: "document", doc: target };
  if (target === "delete-account") return { kind: "website", page: "delete-account" };
  if (isExternalLinkTarget(target)) return { kind: "external", url: target };
  return { kind: "none" };
}

/** The `doc` route parameter, or null when it is not "terms" or "privacy". */
export function parseLegalDocParam(
  param: string | string[] | undefined,
): LegalDocumentKey | null {
  const value = Array.isArray(param) ? param[0] : param;
  return value === "terms" || value === "privacy" ? value : null;
}

export function formatLegalVersion(version: string): string {
  return `Version ${version}`;
}

export interface LegalContact {
  title: string;
  operator: string;
  email: string;
  subject: string;
}

// Static process.env.EXPO_PUBLIC_* reads only: Expo inlines those at build time
// and does not inline a dynamic process.env[name].
const clean = (value: string | undefined): string => (value ?? "").trim();

/**
 * Contact details shown where a section asks for them. Same defaults as the
 * website's publicContact: EXPO_PUBLIC_SUPPORT_EMAIL and EXPO_PUBLIC_PRIVACY_EMAIL
 * override, privacy falls back to the support address.
 */
export function legalContact(kind: "support" | "privacy"): LegalContact {
  const support = clean(process.env.EXPO_PUBLIC_SUPPORT_EMAIL) || "support@moveapayao.com";
  const operator = clean(process.env.EXPO_PUBLIC_SERVICE_OPERATOR) || "Department of Science and Technology (DOST)";
  if (kind === "privacy") {
    return {
      title: "Privacy requests",
      operator,
      email: clean(process.env.EXPO_PUBLIC_PRIVACY_EMAIL) || support,
      subject: "MOVE Apayao privacy request",
    };
  }
  return {
    title: "Service support",
    operator,
    email: support,
    subject: "MOVE Apayao driver support",
  };
}

export type LegalRenderBlock =
  | { kind: "p"; runs: InlineNode[] }
  | { kind: "ul"; items: InlineNode[][] };

export interface LegalRenderSection {
  id: string;
  heading: string;
  blocks: LegalRenderBlock[];
  contact: LegalContact | null;
}

export interface LegalRenderDocument {
  key: LegalDocumentKey;
  title: string;
  version: string;
  lead: InlineNode[];
  sections: LegalRenderSection[];
}

/** Maps a document to ready-to-render nodes: numbered headings, parsed runs, contact. */
export function buildLegalView(doc: LegalDocument): LegalRenderDocument {
  return {
    key: doc.key,
    title: doc.title,
    version: doc.version,
    lead: parseInline(doc.lead),
    sections: doc.sections.map((section, index) => ({
      id: section.id,
      heading: sectionHeading(index, section),
      blocks: section.blocks.map((block) =>
        block.type === "ul"
          ? { kind: "ul" as const, items: block.items.map(parseInline) }
          : { kind: "p" as const, runs: parseInline(block.text) },
      ),
      contact: section.contact ? legalContact(section.contact) : null,
    })),
  };
}

export function buildLegalViewByKey(key: LegalDocumentKey): LegalRenderDocument {
  return buildLegalView(getLegalDocument(key));
}
