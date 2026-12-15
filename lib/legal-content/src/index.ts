import { privacy } from "./privacy";
import { terms } from "./terms";
import type { LegalDocument, LegalDocumentKey, LegalSection } from "./types";

export { PRIVACY_VERSION, TERMS_VERSION } from "./versions";
export { privacy, terms };
export {
  EXTERNAL_LINK_ALLOWLIST,
  LEGAL_LINK_TARGETS,
  isExternalLinkTarget,
  isKnownLinkTarget,
  parseInline,
} from "./inline";
export type {
  InlineNode,
  LegalBlock,
  LegalDocument,
  LegalDocumentKey,
  LegalLinkTarget,
  LegalSection,
} from "./types";

export const legalDocuments: Record<LegalDocumentKey, LegalDocument> = {
  terms,
  privacy,
};

export function getLegalDocument(key: LegalDocumentKey): LegalDocument {
  return legalDocuments[key];
}

/** The numbered heading renderers show, e.g. "3. Accounts and eligibility". */
export function sectionHeading(index: number, section: LegalSection): string {
  return `${index + 1}. ${section.title}`;
}
